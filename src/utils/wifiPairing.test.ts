import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceProfile } from '../types';
import {
  PAIR_REQUEST_RETRY_MS,
  applyPairResponseToPeers,
  canSendPairRequest,
  findMatchingPendingRequest,
  partitionChatPeers,
  type PendingPairRequest,
} from './wifiPairing';

const baseVoice: DeviceProfile['voice'] = {
  lang: 'ru-RU',
  rate: 1,
  pitch: 1,
  voiceName: '',
  engine: 'browser',
  offlineVoiceId: 'irina',
};

function makePeer(overrides: Partial<DeviceProfile>): DeviceProfile {
  return {
    id: 'dev-1',
    assistantName: 'Алекс',
    ownerName: '',
    ownerGreeting: '',
    online: true,
    allowed: false,
    avatarKind: 'robot',
    voice: baseVoice,
    isNativePeer: true,
    ip: '192.168.0.104',
    port: 8089,
    connectionKind: 'lan',
    ...overrides,
  };
}

describe('wifiPairing', () => {
  it('separates discovered helpers from paired contacts and keeps disabled contacts in Собеседники', () => {
    const discovered = makePeer({ id: 'disc-1', allowed: false, pairStatus: undefined });
    const pending = makePeer({ id: 'pend-1', allowed: false, pairStatus: 'pending_out' });
    const pairedOnline = makePeer({ id: 'pair-1', allowed: true, pairStatus: 'paired' });
    const pairedDisabled = makePeer({ id: 'pair-2', allowed: false, pairStatus: 'paired' });
    const demo = makePeer({ id: 'peer-demo-1', isNativePeer: false, allowed: true });

    const { discoveredPeers, pairedPeers } = partitionChatPeers([
      discovered,
      pending,
      pairedOnline,
      pairedDisabled,
      demo,
    ]);

    assert.deepEqual(
      discoveredPeers.map((p) => p.id),
      ['disc-1', 'pend-1']
    );
    assert.deepEqual(
      pairedPeers.map((p) => p.id),
      ['pair-1', 'pair-2', 'peer-demo-1']
    );
  });

  it('matches pair_response by requestId even when peer was saved under synthetic peer-IP-port ID', () => {
    const pendingMap = new Map<string, PendingPairRequest>();
    const req: PendingPairRequest = {
      requestId: 'pair-abc-123',
      peerId: 'peer-192.168.0.104-8089',
      ip: '192.168.0.104',
      port: 8089,
      createdAt: 1000,
    };
    pendingMap.set(req.requestId, req);

    const matched = findMatchingPendingRequest(pendingMap, {
      senderId: 'real-device-b',
      requestId: 'pair-abc-123',
      senderIp: '192.168.0.104',
    });
    assert.deepEqual(matched, req);

    // Незнакомый requestId не должен подтверждать чужой запрос.
    assert.equal(
      findMatchingPendingRequest(pendingMap, {
        senderId: 'real-device-b',
        requestId: 'wrong-id',
        senderIp: '192.168.0.104',
      }),
      null
    );

    const initialPeers = [
      makePeer({
        id: 'peer-192.168.0.104-8089',
        assistantName: 'Алекс',
        allowed: false,
        pairStatus: 'pending_out',
      }),
    ];
    const upgraded = applyPairResponseToPeers(initialPeers, req, {
      senderId: 'real-device-b',
      assistantName: 'Алекс 2',
      ownerName: 'Дмитрий',
      accepted: true,
      ip: '192.168.0.104',
      port: 8089,
      fallbackVoice: baseVoice,
    });

    assert.equal(upgraded.length, 1);
    assert.equal(upgraded[0].id, 'real-device-b');
    assert.equal(upgraded[0].assistantName, 'Алекс 2');
    assert.equal(upgraded[0].allowed, true);
    assert.equal(upgraded[0].pairStatus, 'paired');
    assert.equal(upgraded[0].online, true);
  });

  it('clears pending_out on rejection and allows retry after timeout', () => {
    const req: PendingPairRequest = {
      requestId: 'pair-retry-1',
      peerId: 'dev-b',
      ip: '192.168.0.104',
      port: 8089,
      createdAt: 10_000,
    };
    const pendingPeer = makePeer({ id: 'dev-b', allowed: false, pairStatus: 'pending_out' });

    assert.equal(canSendPairRequest(pendingPeer, req, 10_000 + 2_000), false);
    assert.equal(canSendPairRequest(pendingPeer, req, 10_000 + PAIR_REQUEST_RETRY_MS), true);

    const rejected = applyPairResponseToPeers([pendingPeer], req, {
      senderId: 'dev-b',
      assistantName: 'Алекс',
      ownerName: '',
      accepted: false,
      fallbackVoice: baseVoice,
    });
    assert.equal(rejected[0].allowed, false);
    assert.equal(rejected[0].pairStatus, undefined);
  });
});
