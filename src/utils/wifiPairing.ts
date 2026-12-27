import type { DeviceProfile } from '../types';

export interface PendingPairRequest {
  requestId: string;
  peerId: string;
  ip: string;
  port: number;
  createdAt: number;
}

export const PAIR_REQUEST_RETRY_MS = 8000;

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
