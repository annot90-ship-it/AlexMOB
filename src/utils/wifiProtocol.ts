/**
 * Версионированный и обратно-совместимый протокол общения по домашнему Wi-Fi.
 * Новые версии приложения безопасно принимают старые сообщения без поля `protocolVersion` (v0),
 * а также игнорируют незнакомые поля от будущих версий приложения.
 */

export const ALEX_APP_VERSION = '0.10.0';
export const ALEX_WIFI_PROTOCOL_VERSION = 1;
export const ALEX_MIN_SUPPORTED_PROTOCOL = 0;

export type WifiPacketType =
  | 'hello'
  | 'chat_message'
  | 'call_invite'
  | 'call_answer'
  | 'call_end'
  | 'ping';

export type WifiCapability =
  | 'text'
  | 'voice_note'
  | 'video_circle'
  | 'audio_call'
  | 'video_call';

export const DEFAULT_WIFI_CAPABILITIES: WifiCapability[] = [
  'text',
  'voice_note',
  'video_circle',
  'audio_call',
  'video_call',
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
