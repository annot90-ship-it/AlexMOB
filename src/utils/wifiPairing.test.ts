import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { DeviceProfile, PersistedState } from '../types';
import {
  LEGACY_DEFAULT_DEVICE_ID,
  PAIR_REQUEST_RETRY_MS,
  applyPairResponseToPeers,
  buildCopyTextForMessages,
  canDeleteMessagesForEveryone,
  canSendPairRequest,
  ensureUniqueDeviceIds,
  findMatchingPendingRequest,
  findPeerForIncomingPacket,
  formatCallSpeakerName,
  formatChatPeerTitle,
  partitionChatPeers,
  removeMessagesByIds,
  resolveRemotePeerId,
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

  it('migrates legacy device-alex ID to a unique persistent ID without losing own messages', () => {
    const legacyState = {
      devices: [makePeer({ id: LEGACY_DEFAULT_DEVICE_ID, isNativePeer: false, allowed: true })],
      peers: [makePeer({ id: 'peer-2', ip: '192.168.0.100', port: 8089, allowed: true })],
      messages: [
        {
          id: 'm-1',
          fromDeviceId: LEGACY_DEFAULT_DEVICE_ID,
          toDeviceId: 'peer-2',
          kind: 'text',
          rawText: 'Привет',
          spokenText: 'Привет',
          politeness: 'polite',
          timestamp: 1,
          delivered: true,
          announced: true,
        },
      ],
      timers: [],
      notes: [],
      history: [],
      settings: { activeDeviceId: LEGACY_DEFAULT_DEVICE_ID },
    } as unknown as PersistedState;

    const migrated = ensureUniqueDeviceIds(legacyState, 'device-unique-abc');
    assert.equal(migrated.devices[0].id, 'device-unique-abc');
    assert.equal(migrated.settings.activeDeviceId, 'device-unique-abc');
    assert.equal(migrated.messages[0].fromDeviceId, 'device-unique-abc');
    assert.equal(migrated.messages[0].toDeviceId, 'peer-2');

    // Повторный запуск не должен менять уже уникальный ID.
    const secondRun = ensureUniqueDeviceIds(migrated, 'device-other-xyz');
    assert.equal(secondRun.devices[0].id, 'device-unique-abc');
    assert.equal(secondRun.settings.activeDeviceId, 'device-unique-abc');
  });

  it('keeps remote phone with colliding deviceId when IP differs, while ignoring own phone', () => {
    assert.equal(
      resolveRemotePeerId({
        peerId: 'device-alex',
        peerIp: '192.168.0.101',
        peerPort: 8089,
        ownDeviceId: 'device-alex',
        ownIp: '192.168.0.101',
        ownPort: 8089,
      }),
      null
    );
    assert.equal(
      resolveRemotePeerId({
        peerId: 'device-alex',
        peerIp: '192.168.0.100',
        peerPort: 8089,
        ownDeviceId: 'device-alex',
        ownIp: '192.168.0.101',
        ownPort: 8089,
      }),
      'peer-192.168.0.100-8089'
    );
    assert.equal(
      resolveRemotePeerId({
        peerId: 'device-phone-b',
        peerIp: '192.168.0.100',
        peerPort: 8089,
        ownDeviceId: 'device-phone-a',
        ownIp: '192.168.0.101',
        ownPort: 8089,
      }),
      'device-phone-b'
    );
  });

  it('formats chat peer titles as Помощник (Владелец) and avoids duplicating matching names', () => {
    assert.equal(
      formatChatPeerTitle({ assistantName: 'Жарвис', ownerName: 'Виталик' }),
      'Жарвис (Виталик)'
    );
    assert.equal(
      formatChatPeerTitle({ assistantName: 'Алекс', ownerName: '' }),
      'Алекс'
    );
    assert.equal(
      formatChatPeerTitle({ assistantName: 'Алекс', ownerName: 'алекс' }),
      'Алекс'
    );
  });

  it('prefers owner name for call announcements with assistant fallback', () => {
    assert.equal(
      formatCallSpeakerName({ assistantName: 'Жарвис', ownerName: 'Виталик' }),
      'Виталик'
    );
    assert.equal(
      formatCallSpeakerName({ assistantName: 'Жарвис', ownerName: '   ' }),
      'Жарвис'
    );
    assert.equal(
      formatCallSpeakerName({ assistantName: '', ownerName: '' }),
      'Собеседник'
    );
  });

  it('finds incoming packet peer by exact ID or fallback IP when ID changed', () => {
    const peerA = makePeer({ id: 'real-b', ip: '192.168.0.105' });
    const peerB = makePeer({ id: 'peer-192.168.0.104-8089', ip: '192.168.0.104' });

    assert.equal(findPeerForIncomingPacket([peerA, peerB], 'real-b', '192.168.0.99'), peerA);
    assert.equal(
      findPeerForIncomingPacket([peerA, peerB], 'upgraded-device-id', '192.168.0.104'),
      peerB
    );
    assert.equal(findPeerForIncomingPacket([peerA, peerB], 'unknown', '192.168.0.250'), undefined);
  });

  it('allows delete-for-everyone only when every selected message belongs to own device', () => {
    assert.equal(canDeleteMessagesForEveryone([], 'me'), false);
    assert.equal(
      canDeleteMessagesForEveryone(
        [{ fromDeviceId: 'me' }, { fromDeviceId: 'me' }],
        'me'
      ),
      true
    );
    assert.equal(
      canDeleteMessagesForEveryone(
        [{ fromDeviceId: 'me' }, { fromDeviceId: 'peer-1' }],
        'me'
      ),
      false
    );
    assert.equal(
      canDeleteMessagesForEveryone([{ fromDeviceId: 'peer-1' }], 'me'),
      false
    );
  });

  it('builds copy text cleanly and removes selected messages by ID', () => {
    assert.equal(
      buildCopyTextForMessages([
        { rawText: 'Привет', spokenText: 'Максим, Привет' },
        { rawText: '   ', spokenText: 'Голосовое сообщение' },
        { rawText: 'Как дела?', spokenText: 'Как дела?' },
      ]),
      'Привет\n\nГолосовое сообщение\n\nКак дела?'
    );
    const remaining = removeMessagesByIds(
      [{ id: '1' }, { id: '2' }, { id: '3' }],
      ['2']
    );
    assert.deepEqual(
      remaining.map((m) => m.id),
      ['1', '3']
    );
  });
});
