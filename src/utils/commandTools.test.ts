import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  detectUnmatchedPeerMessageIntent,
  findTargetDevice,
  formatPoliteMessage,
  formatRussianDuration,
  parseGlobalNavCommand,
  parseOpenOwnChatCommand,
  parsePeerMessageCommand,
  parseReadChatCommand,
  parseSosCommand,
  parseTimerCommand,
} from './commandTools';
import type { DeviceProfile } from '../types';

const makeDevice = (overrides: Partial<DeviceProfile>): DeviceProfile => ({
  id: 'dev-1',
  assistantName: 'Алекс',
  ownerName: 'Сергей',
  ownerGreeting: 'Сергей',
  online: true,
  allowed: true,
  avatarKind: 'robot',
  voice: {
    presetId: 'male_young',
    pitch: 1,
    rate: 1,
    dayVolume: 0.9,
    nightFirstVolume: 0.25,
    nightActiveVolume: 0.5,
    voiceURI: '',
  },
  ...overrides,
});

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

  it('parses natural Russian timers with descriptions and word durations', () => {
    assert.deepEqual(parseTimerCommand('поставь таймер на 15 минут описание хлеб'), {
      durationSec: 900,
      label: 'Хлеб',
    });
    assert.deepEqual(parseTimerCommand('таймер 15 минут тесто подошло'), {
      durationSec: 900,
      label: 'Тесто подошло',
    });
    assert.deepEqual(parseTimerCommand('засеки полчаса выключить духовку'), {
      durationSec: 1800,
      label: 'Выключить духовку',
    });
    assert.deepEqual(parseTimerCommand('напомни через полминуты чайник'), {
      durationSec: 30,
      label: 'Чайник',
    });
    assert.equal(formatRussianDuration(900), '15 минут');
    assert.equal(formatRussianDuration(30), '30 секунд');
    assert.equal(formatRussianDuration(5400), '1 час 30 минут');
  });

  it('matches declined peer names and extracts owner-intended relay messages', () => {
    const sender = makeDevice({ id: 'dev-alex', assistantName: 'Алекс', ownerName: 'Сергей', ownerGreeting: 'Сергей' });
    const maxim = makeDevice({ id: 'dev-max', assistantName: 'Максим', ownerName: 'Иван', ownerGreeting: 'Иван' });

    assert.equal(findTargetDevice('напиши Максиму привет', [maxim], sender.id)?.id, 'dev-max');

    const relay = parsePeerMessageCommand(
      'передай помощнику Максиму, чтобы он своему владельцу сказал, что я его жду в 18:00 дома',
      [maxim],
      sender.id
    );
    assert.ok(relay);
    assert.equal(relay.target.id, 'dev-max');
    assert.equal(relay.forOwner, true);
    assert.equal(relay.messageBody, 'Я его жду в 18:00 дома');

    const openAndWrite = parsePeerMessageCommand(
      'открой чат и напиши Максиму, что мне надо купить хлеб',
      [maxim],
      sender.id
    );
    assert.ok(openAndWrite);
    assert.equal(openAndWrite.target.id, 'dev-max');
    assert.equal(openAndWrite.messageBody, 'Мне надо купить хлеб');

    assert.equal(
      formatPoliteMessage(sender, maxim, relay.messageBody, 'polite'),
      'Иван, Сергей просит передать: я его жду в 18:00 дома.'
    );
  });

  it('handles Latin/Cyrillic assistant names (Jarvis <-> Джарвис), Виталий/Виталику, and chat phrasing without falling into LLM', () => {
    const sender = makeDevice({ id: 'dev-alex', assistantName: 'Алекс', ownerName: 'Сергей', ownerGreeting: 'Сергей' });
    const jarvisVitaliy = makeDevice({
      id: 'dev-jarvis',
      assistantName: 'Jarvis',
      ownerName: 'Виталий',
      ownerGreeting: 'Виталик',
    });

    const cmd1 = parsePeerMessageCommand(
      'Отправить в чат сообщения там джарвису купить хлеб',
      [jarvisVitaliy],
      sender.id
    );
    assert.ok(cmd1);
    assert.equal(cmd1.target.id, 'dev-jarvis');
    assert.equal(cmd1.messageBody, 'Купить хлеб');

    const cmd2 = parsePeerMessageCommand(
      'Отправь сообщение Виталику купить хлеб',
      [jarvisVitaliy],
      sender.id
    );
    assert.ok(cmd2);
    assert.equal(cmd2.target.id, 'dev-jarvis');
    assert.equal(cmd2.messageBody, 'Купить хлеб');

    const cmdVitaliyOnly = parsePeerMessageCommand(
      'отправь сообщение Виталику купить хлеб',
      [makeDevice({ id: 'dev-v', assistantName: 'Jarvis', ownerName: 'Виталий', ownerGreeting: 'Виталий' })],
      sender.id
    );
    assert.ok(cmdVitaliyOnly);
    assert.equal(cmdVitaliyOnly.messageBody, 'Купить хлеб');

    const cmdFuzzy = parsePeerMessageCommand(
      'отправь сообщение джервису купить молоко',
      [jarvisVitaliy],
      sender.id
    );
    assert.ok(cmdFuzzy);
    assert.equal(cmdFuzzy.target.id, 'dev-jarvis');
    assert.equal(cmdFuzzy.messageBody, 'Купить молоко');

    const unmatched = detectUnmatchedPeerMessageIntent(
      'отправить в чат сообщение неизвестному купить хлеб',
      [jarvisVitaliy],
      sender.id
    );
    assert.ok(unmatched);
    assert.equal(unmatched.kind, 'no_target');
    assert.deepEqual(unmatched.availableTargets, ['Jarvis (Виталий)']);

    const disabled = detectUnmatchedPeerMessageIntent(
      'отправь сообщение Джарвису купить хлеб',
      [{ ...jarvisVitaliy, allowed: false }],
      sender.id
    );
    assert.ok(disabled);
    assert.equal(disabled.kind, 'disabled_target');

    // Не перехватываем обычные вопросы к помощнику/Qwen
    assert.equal(
      detectUnmatchedPeerMessageIntent('скажи который час', [jarvisVitaliy], sender.id),
      null
    );
    assert.equal(
      detectUnmatchedPeerMessageIntent('напиши рецепт блинов', [jarvisVitaliy], sender.id),
      null
    );
  });
});
