import type { ChatMessage, DeviceProfile, PersistedState } from '../types';

export const LEGACY_DEFAULT_DEVICE_ID = 'device-alex';

export interface PendingPairRequest {
  requestId: string;
  peerId: string;
  ip: string;
  port: number;
  createdAt: number;
}

export const PAIR_REQUEST_RETRY_MS = 8000;

export function generateUniqueDeviceId(now: number = Date.now(), suffix?: string): string {
  if (suffix && suffix.trim()) {
    return `device-${now.toString(36)}-${suffix.trim()}`;
  }
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function') {
    return `device-${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `device-${now.toString(36)}-${rand}`;
}

/**
 * Миграция со старого зашитого ID `device-alex`, из-за которого два телефона
 * принимали друг друга за «самого себя» и скрывались из списка «Найден помощник».
 */
export function ensureUniqueDeviceIds(
  state: PersistedState,
  replacementId?: string
): PersistedState {
  const hasLegacyOwnDevice =
    state.settings.activeDeviceId === LEGACY_DEFAULT_DEVICE_ID ||
    state.devices.some((d) => d.id === LEGACY_DEFAULT_DEVICE_ID);
  if (!hasLegacyOwnDevice) return state;

  const candidate = (replacementId ?? '').trim();
  const nextId =
    candidate && candidate !== LEGACY_DEFAULT_DEVICE_ID
      ? candidate
      : generateUniqueDeviceId();

  const peerUsesLegacyId = state.peers.some((p) => p.id === LEGACY_DEFAULT_DEVICE_ID);

  return {
    ...state,
    devices: state.devices.map((d) =>
      d.id === LEGACY_DEFAULT_DEVICE_ID ? { ...d, id: nextId } : d
    ),
    messages: peerUsesLegacyId
      ? state.messages
      : state.messages.map((m) =>
          m.fromDeviceId === LEGACY_DEFAULT_DEVICE_ID || m.toDeviceId === LEGACY_DEFAULT_DEVICE_ID
            ? {
                ...m,
                fromDeviceId:
                  m.fromDeviceId === LEGACY_DEFAULT_DEVICE_ID ? nextId : m.fromDeviceId,
                toDeviceId:
                  m.toDeviceId === LEGACY_DEFAULT_DEVICE_ID ? nextId : m.toDeviceId,
              }
            : m
        ),
    settings: {
      ...state.settings,
      activeDeviceId:
        state.settings.activeDeviceId === LEGACY_DEFAULT_DEVICE_ID
          ? nextId
          : state.settings.activeDeviceId,
    },
  };
}

/**
 * Возвращает `null`, если событие действительно пришло с этого же телефона.
 * Если совпал `deviceId`, но IP явно другой (например, второй телефон ещё на старой сборке),
 * не отбрасываем его, а даём временный ID `peer-IP-порт`, чтобы он отобразился в чате.
 */
export function resolveRemotePeerId(params: {
  peerId: string;
  peerIp?: string;
  peerPort?: number;
  ownDeviceId: string;
  ownIp?: string;
  ownPort?: number;
}): string | null {
  const cleanPeerId = params.peerId.trim();
  const cleanPeerIp = (params.peerIp ?? '').trim();
  const cleanOwnIp = (params.ownIp ?? '').trim();
  const hasOwnIp = Boolean(cleanOwnIp);
  const hasPeerIp = Boolean(cleanPeerIp);
  const isSameIp = hasOwnIp && hasPeerIp && cleanPeerIp === cleanOwnIp;
  const isDifferentIp = hasOwnIp && hasPeerIp && cleanPeerIp !== cleanOwnIp;
  const isSamePort =
    !params.ownPort || !params.peerPort || params.peerPort === params.ownPort;

  if (isSameIp && isSamePort) {
    return null;
  }

  if (cleanPeerId === params.ownDeviceId) {
    if (isDifferentIp) {
      const safePort = params.peerPort && params.peerPort > 0 ? params.peerPort : 8089;
      return `peer-${cleanPeerIp}-${safePort}`;
    }
    return null;
  }

  if (cleanPeerId) return cleanPeerId;
  if (hasPeerIp) {
    const safePort = params.peerPort && params.peerPort > 0 ? params.peerPort : 8089;
    return `peer-${cleanPeerIp}-${safePort}`;
  }
  return null;
}

/**
 * Заголовок в шапке и списке чатов: «Помощник (Владелец)».
 */
export function formatChatPeerTitle(
  peer: Pick<DeviceProfile, 'assistantName' | 'ownerName'>
): string {
  const assistant = peer.assistantName.trim() || 'Алекс';
  const owner = peer.ownerName.trim();
  if (!owner || owner.toLowerCase() === assistant.toLowerCase()) {
    return assistant;
  }
  return `${assistant} (${owner})`;
}

/**
 * Имя для озвучки звонков и уведомлений: приоритет у имени владельца.
 */
export function formatCallSpeakerName(
  peer: Pick<DeviceProfile, 'assistantName' | 'ownerName'>
): string {
  return peer.ownerName.trim() || peer.assistantName.trim() || 'Собеседник';
}

/**
 * Находит собеседника для входящего пакета по ID, а если ID обновился/был временным — по IP.
 */
export function findPeerForIncomingPacket(
  peers: DeviceProfile[],
  senderId: string,
  fromIp?: string
): DeviceProfile | undefined {
  const cleanId = senderId.trim();
  if (cleanId) {
    const byId = peers.find((peer) => peer.id === cleanId);
    if (byId) return byId;
  }
  const cleanIp = (fromIp ?? '').trim();
  if (cleanIp) {
    return peers.find((peer) => peer.ip === cleanIp);
  }
  return undefined;
}

/**
 * Удалять «у всех» можно только собственные исходящие сообщения.
 */
export function canDeleteMessagesForEveryone(
  messages: Array<Pick<ChatMessage, 'fromDeviceId'>>,
  ownDeviceId: string
): boolean {
  return messages.length > 0 && messages.every((m) => m.fromDeviceId === ownDeviceId);
}

/**
 * Собирает чистый текст выделенных сообщений для копирования в буфер обмена.
 */
export function buildCopyTextForMessages(
  messages: Array<Pick<ChatMessage, 'rawText' | 'spokenText'>>
): string {
  return messages
    .map((m) => (m.rawText || '').trim() || (m.spokenText || '').trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Удаляет сообщения по списку ID, сохраняя порядок остальных.
 */
export function removeMessagesByIds<T extends { id: string }>(
  messages: T[],
  ids: string[]
): T[] {
  if (ids.length === 0) return messages;
  const idSet = new Set(ids);
  return messages.filter((m) => !idSet.has(m.id));
}

export function isPairedOrContactPeer(peer: DeviceProfile): boolean {
  return !peer.isNativePeer || peer.allowed || peer.pairStatus === 'paired';
}

export function partitionChatPeers(peers: DeviceProfile[]): {
  discoveredPeers: DeviceProfile[];
  pairedPeers: DeviceProfile[];
} {
  const discoveredPeers: DeviceProfile[] = [];
  const pairedPeers: DeviceProfile[] = [];
  for (const peer of peers) {
    if (isPairedOrContactPeer(peer)) {
      pairedPeers.push(peer);
    } else {
      discoveredPeers.push(peer);
    }
  }
  return { discoveredPeers, pairedPeers };
}

export function canSendPairRequest(
  peer: DeviceProfile,
  pending: PendingPairRequest | undefined,
  now: number = Date.now()
): boolean {
  if (!peer.isNativePeer || !peer.ip || !peer.port) return false;
  if (peer.allowed || peer.pairStatus === 'paired') return false;
  if (peer.pairStatus === 'pending_out' && pending) {
    return now - pending.createdAt >= PAIR_REQUEST_RETRY_MS;
  }
  return true;
}

export function findMatchingPendingRequest(
  pendingByRequestId: Map<string, PendingPairRequest>,
  params: {
    senderId: string;
    requestId?: string;
    senderIp?: string;
  }
): PendingPairRequest | null {
  const cleanRequestId = (params.requestId ?? '').trim();
  if (cleanRequestId) {
    return pendingByRequestId.get(cleanRequestId) ?? null;
  }

  for (const item of pendingByRequestId.values()) {
    if (item.peerId === params.senderId) return item;
  }
  return null;
}

export function applyPairResponseToPeers(
  peers: DeviceProfile[],
  match: PendingPairRequest,
  response: {
    senderId: string;
    assistantName: string;
    ownerName: string;
    accepted: boolean;
    ip?: string;
    port?: number;
    connectionKind?: 'lan' | 'wifi_direct';
    fallbackVoice: DeviceProfile['voice'];
  }
): DeviceProfile[] {
  const targetIp = response.ip || match.ip;
  const targetPort = response.port && response.port > 0 ? response.port : match.port;
  const connectionKind: 'lan' | 'wifi_direct' =
    response.connectionKind ?? (targetIp.startsWith('192.168.49.') ? 'wifi_direct' : 'lan');

  const existingRealIdx = peers.findIndex((p) => p.id === response.senderId);
  const existingPendingIdx = peers.findIndex((p) => p.id === match.peerId);
  const existingIpIdx = peers.findIndex((p) => p.ip === targetIp && p.port === targetPort);
  const primaryIdx =
    existingRealIdx >= 0
      ? existingRealIdx
      : existingPendingIdx >= 0
        ? existingPendingIdx
        : existingIpIdx;

  if (primaryIdx >= 0) {
    const base = peers[primaryIdx];
    const updatedPeer: DeviceProfile = {
      ...base,
      id: response.senderId || base.id,
      assistantName: response.assistantName || base.assistantName,
      ownerName: response.ownerName || base.ownerName,
      ip: targetIp || base.ip,
      port: targetPort || base.port,
      isNativePeer: true,
      connectionKind,
      allowed: response.accepted,
      online: response.accepted ? true : base.online,
      pairStatus: response.accepted ? 'paired' : undefined,
    };

    const next: DeviceProfile[] = [];
    let inserted = false;
    for (let i = 0; i < peers.length; i++) {
      const p = peers[i];
      if (i === primaryIdx) {
        next.push(updatedPeer);
        inserted = true;
        continue;
      }
      // Убираем старую временную запись peer-IP-порт, если сливаем её с реальным deviceId.
      if (
        p.id === match.peerId &&
        match.peerId !== updatedPeer.id &&
        p.id.startsWith('peer-')
      ) {
        continue;
      }
      if (p.id === updatedPeer.id && inserted) {
        continue;
      }
      next.push(p);
    }
    return next;
  }

  if (!response.accepted) {
    return peers;
  }

  const created: DeviceProfile = {
    id: response.senderId,
    assistantName: response.assistantName || 'Алекс',
    ownerName: response.ownerName || '',
    ownerGreeting: '',
    online: true,
    allowed: true,
    avatarKind: 'robot',
    voice: response.fallbackVoice,
    ip: targetIp,
    port: targetPort,
    isNativePeer: true,
    connectionKind,
    pairStatus: 'paired',
  };
  return [...peers, created];
}
