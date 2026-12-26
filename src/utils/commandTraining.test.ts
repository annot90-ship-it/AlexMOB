import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMMAND_DEFINITIONS,
  COMMAND_FOLDERS,
  getAllCommandDefinitions,
  getAllFolders,
  matchCustomCommand,
  type CustomCommandDefinition,
  type CustomCommandFolder,
  type CustomCommandPhrase,
} from './commandTraining';

describe('commandTraining', () => {
  it('separates open chat and read chat built-in commands under help folder', () => {
    const openChat = COMMAND_DEFINITIONS.find((d) => d.id === 'basic_open_chat');
    const readChat = COMMAND_DEFINITIONS.find((d) => d.id === 'basic_read_chat');
    assert.ok(openChat, 'basic_open_chat must exist');
    assert.ok(readChat, 'basic_read_chat must exist');
    assert.equal(openChat?.executableAction, 'alex_open_chat');
    assert.equal(readChat?.executableAction, 'alex_read_last_message');
    assert.equal(openChat?.folderId, 'help');
    assert.equal(readChat?.folderId, 'help');
  });

  it('includes infinitive закрыть ютуб / тикток in built-in phrases', () => {
    const ytClose = COMMAND_DEFINITIONS.find((d) => d.id === 'youtube_close');
    const ttClose = COMMAND_DEFINITIONS.find((d) => d.id === 'tiktok_close');
    assert.ok(ytClose?.builtInPhrases.includes('закрыть ютуб'));
    assert.ok(ttClose?.builtInPhrases.includes('закрыть тикток'));
  });

  it('merges custom folders and matches custom app commands', () => {
    const customFolders: CustomCommandFolder[] = [
      {
        id: 'folder-tg',
        title: 'Telegram',
        subtitle: 'Своя папка для Telegram',
        isCustom: true,
        appName: 'Telegram',
        packageName: 'org.telegram.messenger',
        createdAt: 1,
      },
    ];
    const customDefs: CustomCommandDefinition[] = [
      {
        id: 'def-tg-open',
        folderId: 'folder-tg',
        title: 'Открыть Telegram',
        description: 'Запуск Telegram',
        builtInPhrases: ['телега'],
        executableAction: 'custom_open_app',
        appName: 'Telegram',
        packageName: 'org.telegram.messenger',
        isCustom: true,
        createdAt: 1,
      },
    ];
    const customPhrases: CustomCommandPhrase[] = [
      {
        id: 'p-1',
        commandId: 'def-tg-open',
        phrase: 'запусти телегу',
        createdAt: 10,
      },
      {
        id: 'p-2',
        commandId: 'basic_read_chat',
        phrase: 'прочти свой чат от помощника',
        createdAt: 20,
      },
    ];

    assert.equal(getAllFolders(customFolders).length, COMMAND_FOLDERS.length + 1);
    assert.equal(getAllCommandDefinitions(customDefs).length, COMMAND_DEFINITIONS.length + 1);

    const matchedCustomApp = matchCustomCommand('Алекс запусти телегу', customPhrases, customDefs);
    assert.equal(matchedCustomApp?.executableAction, 'custom_open_app');
    assert.equal(matchedCustomApp?.packageName, 'org.telegram.messenger');

    const matchedReadChat = matchCustomCommand('прочти свой чат от помощника', customPhrases, customDefs);
    assert.equal(matchedReadChat?.executableAction, 'alex_read_last_message');
  });
});
