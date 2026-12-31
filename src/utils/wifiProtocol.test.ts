import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALEX_APP_VERSION,
  ALEX_FILE_STREAM_MAGIC,
  ALEX_WIFI_DEFAULT_PORT,
  ALEX_WIFI_FALLBACK_PORT,
  buildBrowserCheckUrl,
  buildFileStreamHeader,
  decodeBase64ToBytes,
  encodeBytesToBase64,
  isWifiDirectIp,
  parseFileStreamHeader,
  parseWifiPacket,
  sortRecentCommandsDesc,
  wrapWifiPacket,
} from './wifiProtocol';

describe('wifiProtocol', () => {
  it('sets version 0.20.37, non-ephemeral ports, and unlimited ALEXFILE framing', () => {
    assert.equal(ALEX_APP_VERSION, '0.20.37');
    assert.equal(ALEX_WIFI_DEFAULT_PORT, 8089);
    assert.equal(ALEX_WIFI_FALLBACK_PORT, 21210);
    assert.equal(isWifiDirectIp('192.168.49.1'), true);
    assert.equal(isWifiDirectIp('192.168.0.100'), false);
    assert.equal(buildBrowserCheckUrl('192.168.0.102'), 'http://192.168.0.102:8089');
    const twentyGb = 20 * 1024 * 1024 * 1024;
    const header = buildFileStreamHeader({
      transferId: 'file-20gb',
      fileName: 'archive.zip',
      mimeType: 'application/zip',
      size: twentyGb,
      senderId: 'dev-a',
      senderName: 'Алекс',
      timestamp: 123456,
    });
    const lines = header.split('\n');
    assert.equal(lines[0], ALEX_FILE_STREAM_MAGIC);
    const parsed = parseFileStreamHeader(lines[1]);
    assert.ok(parsed);
    assert.equal(parsed?.transferId, 'file-20gb');
    assert.equal(parsed?.size, twentyGb);
    assert.equal(parsed?.fileName, 'archive.zip');
  });

  it('round-trips file_transfer, library_share, and call_signal packets', () => {
    const filePkt = wrapWifiPacket('file_transfer', 'dev-a', 'Алекс', {
      fileName: 'note.txt',
      mimeType: 'text/plain',
      base64: encodeBytesToBase64(new Uint8Array([1, 2, 3, 255])),
    });
    const parsedFile = parseWifiPacket(JSON.stringify(filePkt));
    assert.ok(parsedFile?.compatible);
    assert.equal(parsedFile?.envelope.type, 'file_transfer');
    assert.deepEqual(
      Array.from(decodeBase64ToBytes(String(parsedFile?.envelope.payload.base64))),
      [1, 2, 3, 255]
    );

    const libPkt = wrapWifiPacket('library_share', 'dev-a', 'Алекс', {
      bundleId: 'b-1',
      itemCount: 3,
    });
    const parsedLib = parseWifiPacket(JSON.stringify(libPkt));
    assert.ok(parsedLib?.compatible);
    assert.equal(parsedLib?.envelope.type, 'library_share');
    assert.equal(parsedLib?.envelope.payload.itemCount, 3);

    const sigPkt = wrapWifiPacket('call_signal', 'dev-a', 'Алекс', {
      callId: 'c-1',
      signalType: 'offer',
    });
    const parsedSig = parseWifiPacket(JSON.stringify(sigPkt));
    assert.equal(parsedSig?.envelope.type, 'call_signal');
  });

  it('round-trips file transfer cancellation packets', () => {
    const cancel = wrapWifiPacket('file_transfer_cancel', 'dev-a', 'Алекс', {
      transferId: 'file-123',
      reason: 'deleted_from_chat',
    });
    const parsed = parseWifiPacket(JSON.stringify(cancel));
    assert.equal(parsed?.envelope.type, 'file_transfer_cancel');
    assert.equal(parsed?.envelope.payload.transferId, 'file-123');
  });

  it('round-trips timer_escalation, timer_ack, sos_alert, and sos_followup packets', () => {
    const esc = wrapWifiPacket('timer_escalation', 'dev-a', 'Иван', {
      escalationId: 't-1',
      label: 'В духовке хлеб',
      ringDurationSec: 300,
      repeatIntervalSec: 30,
    });
    const parsedEsc = parseWifiPacket(JSON.stringify(esc));
    assert.equal(parsedEsc?.envelope.type, 'timer_escalation');
    assert.equal(parsedEsc?.envelope.payload.ringDurationSec, 300);

    const ack = wrapWifiPacket('timer_ack', 'dev-b', 'Дмитрий', {
      escalationId: 't-1',
      acknowledgedBy: 'Дмитрий',
    });
    assert.equal(parseWifiPacket(JSON.stringify(ack))?.envelope.type, 'timer_ack');

    const sos = wrapWifiPacket('sos_alert', 'dev-a', 'Бабушка', {
      sosId: 's-1',
      initialText: 'Мне плохо',
    });
    assert.equal(parseWifiPacket(JSON.stringify(sos))?.envelope.type, 'sos_alert');

    const follow = wrapWifiPacket('sos_followup', 'dev-a', 'Бабушка', {
      sosId: 's-1',
      fullText: 'Давление поднялось, сижу на кухне',
    });
    const parsedFollow = parseWifiPacket(JSON.stringify(follow));
    assert.equal(parsedFollow?.envelope.type, 'sos_followup');
    assert.equal(parsedFollow?.envelope.payload.fullText, 'Давление поднялось, сижу на кухне');
  });

  it('round-trips pair_request and pair_response packets', () => {
    const req = wrapWifiPacket('pair_request', 'dev-a', 'Алекс 1', {
      requestId: 'pair-test-123',
      ownerName: 'Иван',
      ip: '192.168.49.2',
      port: 8089,
      connectionKind: 'wifi_direct',
    });
    const parsedReq = parseWifiPacket(JSON.stringify(req));
    assert.ok(parsedReq?.compatible);
    assert.equal(parsedReq?.envelope.type, 'pair_request');
    assert.equal(parsedReq?.envelope.payload.connectionKind, 'wifi_direct');
    assert.equal(parsedReq?.envelope.payload.requestId, 'pair-test-123');

    const res = wrapWifiPacket('pair_response', 'dev-b', 'Алекс 2', {
      accepted: true,
      requestId: 'pair-test-123',
      ownerName: 'Дмитрий',
    });
    const parsedRes = parseWifiPacket(JSON.stringify(res));
    assert.equal(parsedRes?.envelope.type, 'pair_response');
    assert.equal(parsedRes?.envelope.payload.accepted, true);
    assert.equal(parsedRes?.envelope.payload.requestId, 'pair-test-123');
  });

  it('sorts recent commands strictly newest first', () => {
    const sorted = sortRecentCommandsDesc([
      { id: 'old', timestamp: 100 },
      { id: 'new', timestamp: 500 },
      { id: 'mid', timestamp: 300 },
    ]);
    assert.deepEqual(
      sorted.map((x) => x.id),
      ['new', 'mid', 'old']
    );
  });

  it('round-trips delete_message packets', () => {
    const pkt = wrapWifiPacket('delete_message', 'dev-a', 'Максим', {
      messageIds: ['m-1', 'm-2'],
    });
    const parsed = parseWifiPacket(JSON.stringify(pkt));
    assert.ok(parsed?.compatible);
    assert.equal(parsed?.envelope.type, 'delete_message');
    assert.deepEqual(parsed?.envelope.payload.messageIds, ['m-1', 'm-2']);
  });
});
