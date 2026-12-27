import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from '../data/defaults';
import { prepareStateForStorage } from './storage';

describe('storage serialization safety', () => {
  it('clears temporary blob URLs while preserving attachment metadata and localPath', () => {
    const base = createInitialState();
    base.messages.push({
      id: 'm-file-1',
      fromDeviceId: 'peer-1',
      toDeviceId: base.devices[0].id,
      kind: 'file',
      rawText: 'Файл: report.pdf',
      spokenText: 'Файл: report.pdf',
      politeness: 'short',
      timestamp: 12345,
      delivered: true,
      announced: true,
      attachment: {
        name: 'report.pdf',
        mimeType: 'application/pdf',
        url: 'blob:http://localhost:3000/abc',
        sizeBytes: 4200,
        localPath: '/data/user/0/com.alexmob.assistant/files/received-files/report.pdf',
        transferState: 'done',
      },
    });
    const prepared = prepareStateForStorage(base, false);
    const att = prepared.messages[prepared.messages.length - 1].attachment;
    assert.ok(att);
    assert.equal(att?.url, '');
    assert.equal(att?.name, 'report.pdf');
    assert.equal(att?.localPath, '/data/user/0/com.alexmob.assistant/files/received-files/report.pdf');
  });

  it('strips heavy inline data URLs only in quota-fallback mode', () => {
    const base = createInitialState();
    base.messages.push({
      id: 'm-voice-1',
      fromDeviceId: 'peer-1',
      toDeviceId: base.devices[0].id,
      kind: 'voice_note',
      rawText: 'Голосовое сообщение',
      spokenText: 'Голосовое сообщение',
      politeness: 'short',
      timestamp: 12345,
      delivered: true,
      announced: true,
      attachment: {
        name: 'voice.webm',
        mimeType: 'audio/webm',
        url: 'data:audio/webm;base64,AAAA',
        sizeBytes: 1024,
        durationSec: 4,
      },
    });
    const normal = prepareStateForStorage(base, false);
    assert.equal(
      normal.messages[normal.messages.length - 1].attachment?.url,
      'data:audio/webm;base64,AAAA'
    );
    const fallback = prepareStateForStorage(base, true);
    const att = fallback.messages[fallback.messages.length - 1].attachment;
    assert.equal(att?.url, '');
    assert.equal(att?.durationSec, 4);
  });
});
