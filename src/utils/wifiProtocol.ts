/**
 * Версионированный и обратно-совместимый протокол общения по домашнему Wi-Fi.
 * Новые версии приложения безопасно принимают старые сообщения без поля `protocolVersion` (v0),
 * а также игнорируют незнакомые поля от будущих версий приложения.
 */

export const ALEX_APP_VERSION = '0.20.26';
export const ALEX_WIFI_PROTOCOL_VERSION = 1;
export const ALEX_MIN_SUPPORTED_PROTOCOL = 0;
export const ALEX_WIFI_DEFAULT_PORT = 8089;
export const ALEX_WIFI_FALLBACK_PORT = 21210;
export const ALEX_FILE_STREAM_MAGIC = 'ALEXFILE';

export interface FileStreamMeta {
  transferId: string;
  fileName: string;
  mimeType: string;
  size: number;
  senderId: string;
  senderName: string;
  timestamp: number;
}

export type WifiPacketType =
  | 'hello'
  | 'chat_message'
  | 'file_transfer'
  | 'file_transfer_cancel'
  | 'library_share'
  | 'call_invite'
  | 'call_answer'
  | 'call_end'
  | 'call_signal'
  | 'timer_escalation'
  | 'timer_ack'
  | 'sos_alert'
  | 'sos_followup'
  | 'pair_request'
  | 'pair_response'
  | 'delete_message'
  | 'ping';

export type WifiCapability =
  | 'text'
  | 'voice_note'
  | 'video_circle'
  | 'audio_call'
  | 'video_call'
  | 'file_transfer'
  | 'library_share'
  | 'timer_escalation'
  | 'sos_alert';

export const DEFAULT_WIFI_CAPABILITIES: WifiCapability[] = [
  'text',
  'voice_note',
  'video_circle',
  'audio_call',
  'video_call',
  'file_transfer',
  'library_share',
  'timer_escalation',
  'sos_alert',
];

export interface WifiPacketEnvelope<TPayload = Record<string, unknown>> {
  protocolVersion: number;
  minVersion: number;
  appVersion: string;
  packetId: string;
  type: WifiPacketType;
  senderId: string;
  senderName: string;
  timestamp: number;
  capabilities: WifiCapability[];
  payload: TPayload;
}

export function wrapWifiPacket<TPayload = Record<string, unknown>>(
  type: WifiPacketType,
  senderId: string,
  senderName: string,
  payload: TPayload
): WifiPacketEnvelope<TPayload> {
  return {
    protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
    minVersion: 1,
    appVersion: ALEX_APP_VERSION,
    packetId: `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    senderId,
    senderName,
    timestamp: Date.now(),
    capabilities: DEFAULT_WIFI_CAPABILITIES,
    payload,
  };
}

export interface ParsedWifiPacket {
  compatible: boolean;
  isLegacy: boolean;
  envelope: WifiPacketEnvelope<Record<string, unknown>>;
}

/**
 * Разбирает входящий пакет из Wi-Fi.
 * - Если это новый версионированный конверт — читает известные поля и игнорирует будущие расширения.
 * - Если это старый «плоский» JSON без `protocolVersion` (v0) — автоматически оборачивает его в v1.
 */
export function parseWifiPacket(raw: string | Record<string, unknown>): ParsedWifiPacket | null {
  try {
    const obj = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<
      string,
      unknown
    >;
    if (!obj || typeof obj !== 'object') return null;

    // Версионированный пакет (v1+)
    if (typeof obj.protocolVersion === 'number' && typeof obj.type === 'string') {
      const minRequired = typeof obj.minVersion === 'number' ? obj.minVersion : 1;
      const compatible =
        ALEX_WIFI_PROTOCOL_VERSION >= minRequired ||
        obj.protocolVersion >= ALEX_MIN_SUPPORTED_PROTOCOL;

      const payload =
        obj.payload && typeof obj.payload === 'object'
          ? (obj.payload as Record<string, unknown>)
          : {};

      const capabilities: WifiCapability[] = Array.isArray(obj.capabilities)
        ? (obj.capabilities.filter((c): c is WifiCapability => typeof c === 'string'))
        : ['text'];

      return {
        compatible,
        isLegacy: false,
        envelope: {
          protocolVersion: obj.protocolVersion,
          minVersion: minRequired,
          appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : 'unknown',
          packetId:
            typeof obj.packetId === 'string'
              ? obj.packetId
              : `pkt-in-${Date.now()}`,
          type: obj.type as WifiPacketType,
          senderId: typeof obj.senderId === 'string' ? obj.senderId : 'unknown',
          senderName:
            typeof obj.senderName === 'string' ? obj.senderName : 'Устройство',
          timestamp:
            typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
          capabilities,
          payload,
        },
      };
    }

    // Старый неверсионированный формат (v0) — полная обратная совместимость
    const legacyText =
      typeof obj.rawText === 'string'
        ? obj.rawText
        : typeof obj.text === 'string'
          ? obj.text
          : '';

    return {
      compatible: true,
      isLegacy: true,
      envelope: {
        protocolVersion: 0,
        minVersion: 0,
        appVersion: typeof obj.appVersion === 'string' ? obj.appVersion : '0.1–0.5',
        packetId: typeof obj.id === 'string' ? obj.id : `legacy-${Date.now()}`,
        type: 'chat_message',
        senderId:
          typeof obj.fromDeviceId === 'string' ? obj.fromDeviceId : 'legacy-peer',
        senderName:
          typeof obj.senderName === 'string' ? obj.senderName : 'Устройство',
        timestamp:
          typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
        capabilities: ['text'],
        payload: {
          rawText: legacyText,
          spokenText:
            typeof obj.spokenText === 'string' ? obj.spokenText : legacyText,
        },
      },
    };
  } catch {
    return null;
  }
}

export function intersectCapabilities(
  remoteCaps: WifiCapability[]
): WifiCapability[] {
  return DEFAULT_WIFI_CAPABILITIES.filter((cap) => remoteCaps.includes(cap));
}

export function sortRecentCommandsDesc<T extends { timestamp: number }>(items: T[]): T[] {
  return items.slice().sort((a, b) => b.timestamp - a.timestamp);
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return encodeBytesToBase64(new Uint8Array(buf));
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const bytes = decodeBase64ToBytes(base64);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: mimeType || 'application/octet-stream' });
}

export function buildFileStreamHeader(meta: FileStreamMeta): string {
  const payload: FileStreamMeta = {
    transferId: meta.transferId,
    fileName: meta.fileName.replace(/[\r\n]/g, ' ').trim() || 'file',
    mimeType: meta.mimeType || 'application/octet-stream',
    size: Number.isFinite(meta.size) && meta.size >= 0 ? Math.floor(meta.size) : -1,
    senderId: meta.senderId,
    senderName: meta.senderName || 'Алекс',
    timestamp: meta.timestamp || Date.now(),
  };
  return `${ALEX_FILE_STREAM_MAGIC}\n${JSON.stringify(payload)}\n`;
}

export function parseFileStreamHeader(line: string): FileStreamMeta | null {
  try {
    const obj = JSON.parse(line) as Partial<FileStreamMeta>;
    if (!obj || typeof obj !== 'object' || !obj.transferId) return null;
    return {
      transferId: String(obj.transferId),
      fileName: String(obj.fileName || 'file'),
      mimeType: String(obj.mimeType || 'application/octet-stream'),
      size: typeof obj.size === 'number' && Number.isFinite(obj.size) ? Math.floor(obj.size) : -1,
      senderId: String(obj.senderId || 'unknown'),
      senderName: String(obj.senderName || 'Устройство'),
      timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
    };
  } catch {
    return null;
  }
}
export function isWifiDirectIp(ip: string): boolean {
  const clean = ip.trim();
  return clean.startsWith('192.168.49.');
}

export function buildBrowserCheckUrl(ip: string, port: number = ALEX_WIFI_DEFAULT_PORT): string {
  const clean = ip.trim();
  if (!clean) return '';
  const safePort = Number.isFinite(port) && port > 0 ? Math.round(port) : ALEX_WIFI_DEFAULT_PORT;
  return `http://${clean}:${safePort}`;
}
