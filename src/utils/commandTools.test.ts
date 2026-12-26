import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseGlobalNavCommand,
  parseOpenOwnChatCommand,
  parseReadChatCommand,
  parseSosCommand,
} from './commandTools';

describe('commandTools', () => {
  it('recognizes infinitive and imperative app close commands', () => {
    assert.equal(parseGlobalNavCommand('закрыть ютуб'), 'home');
    assert.equal(parseGlobalNavCommand('закрыть тикток'), 'home');
    assert.equal(parseGlobalNavCommand('закрой ютуб'), 'home');
    assert.equal(parseGlobalNavCommand('закрой тикток'), 'home');
    assert.equal(parseGlobalNavCommand('закрыть приложение ютуб'), 'home');
  });

  it('recognizes opening own Wi-Fi chat', () => {
    assert.equal(parseOpenOwnChatCommand('открой свой чат'), true);
    assert.equal(parseOpenOwnChatCommand('свой чат'), true);
    assert.equal(parseOpenOwnChatCommand('Алекс открой мой чат'), true);
    assert.equal(parseOpenOwnChatCommand('сообщения по wifi'), true);
    assert.equal(parseOpenOwnChatCommand('открой ютуб'), false);
  });

  it('recognizes reading incoming chat messages', () => {
    assert.equal(parseReadChatCommand('прочти свой чат от помощника'), true);
    assert.equal(parseReadChatCommand('прочитай последнее сообщение'), true);
    assert.equal(parseReadChatCommand('озвучь входящее сообщение'), true);
    assert.equal(parseReadChatCommand('что мне написали'), true);
    assert.equal(parseReadChatCommand('открой свой чат'), false);
  });

  it('recognizes emergency SOS voice commands', () => {
    assert.deepEqual(parseSosCommand('Алекс, команда SOS, передай, что мне плохо'), {
      initialText: 'Мне плохо',
    });
    assert.deepEqual(parseSosCommand('команда сос мне плохо'), {
      initialText: 'Мне плохо',
    });
    assert.deepEqual(parseSosCommand('мне очень плохо'), {
      initialText: 'Мне плохо, срочно нужна помощь',
    });
    assert.equal(parseSosCommand('поставь таймер на 5 минут'), null);
  });
});
