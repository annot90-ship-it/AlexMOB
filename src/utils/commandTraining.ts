import { saveCustomNativeCommands } from './wake';

export type CommandFolderId = 'tiktok' | 'youtube' | 'system' | 'help';

export type ExecutableCommandAction =
  | 'tiktok_open'
  | 'tiktok_close'
  | 'tiktok_next'
  | 'tiktok_prev'
  | 'tiktok_pause'
  | 'youtube_open'
  | 'youtube_close'
  | 'youtube_next'
  | 'youtube_prev'
  | 'youtube_pause'
  | 'sys_home'
  | 'sys_back'
  | 'sys_recents'
  | 'sys_lock'
  | 'sys_unlock'
  | 'sys_unload_model'
  | 'sys_standby';

export interface CommandFolder {
  id: CommandFolderId;
  title: string;
  subtitle: string;
}

export interface CommandDefinition {
  id: string;
  folderId: CommandFolderId;
  title: string;
  description: string;
  builtInPhrases: string[];
  executableAction?: ExecutableCommandAction;
}

export interface CustomCommandPhrase {
  id: string;
  commandId: string;
  phrase: string;
  createdAt: number;
}

const STORAGE_KEY = 'alexmob_custom_commands_v1';

export const COMMAND_FOLDERS: CommandFolder[] = [
  {
    id: 'tiktok',
    title: 'TikTok',
    subtitle: 'Запуск, листание видео, пауза и выход из ленты',
  },
  {
    id: 'youtube',
    title: 'YouTube',
    subtitle: 'Запуск, пауза/пуск, переход к следующему видео и выход',
  },
  {
    id: 'system',
    title: 'Система и другие приложения',
    subtitle: 'Навигация, открытие программ, память и ждущий режим',
  },
  {
    id: 'help',
    title: 'Справка и базовые функции',
    subtitle: 'Справочник по запросу, таймеры, расчёты, Wi-Fi и память',
  },
];

export const COMMAND_DEFINITIONS: CommandDefinition[] = [
  // TikTok
  {
    id: 'tiktok_open',
    folderId: 'tiktok',
    title: 'Открыть TikTok',
    description: 'Запускает TikTok, не закрывая Алекса в фоне.',
    executableAction: 'tiktok_open',
    builtInPhrases: [
      'открой тикток',
      'открыть тикток',
      'запусти тикток',
      'включи тикток',
      'ещё раз открой тикток',
      'ну давай открой tiktok',
    ],
  },
  {
    id: 'tiktok_next',
    folderId: 'tiktok',
    title: 'Следующее видео (вниз по ленте)',
    description: 'Пролистывает экран снизу вверх в TikTok и сразу включает следующее видео.',
    executableAction: 'tiktok_next',
    builtInPhrases: [
      'дальше',
      'следующее видео',
      'перелистни страницу',
      'перелисни страницу',
      'перелесни страницу',
      'пролистни страницу',
      'пролисни тикток',
      'пролесни тикток',
      'про лесний тикток',
      'переключи видео',
      'листай дальше',
      'полистай ленту',
    ],
  },
  {
    id: 'tiktok_prev',
    folderId: 'tiktok',
    title: 'Предыдущее видео (назад)',
    description: 'Пролистывает экран сверху вниз к предыдущему ролику.',
    executableAction: 'tiktok_prev',
    builtInPhrases: [
      'назад',
      'предыдущее видео',
      'на предыдущую страницу',
      'вернись назад',
      'верни предыдущее видео',
      'перелисни назад',
      'пролистни вверх',
      'переключи видео назад',
    ],
  },
  {
    id: 'tiktok_pause',
    folderId: 'tiktok',
    title: 'Пауза / продолжить в TikTok',
    description: 'Один раз нажимает по центру экрана видео, чтобы поставить на паузу или продолжить.',
    executableAction: 'tiktok_pause',
    builtInPhrases: [
      'пауза в тиктоке',
      'поставь тикток на паузу',
      'продолжи тикток',
      'воспроизведи тикток',
      'останови видео',
    ],
  },
  {
    id: 'tiktok_close',
    folderId: 'tiktok',
    title: 'Закрыть TikTok / выйти домой',
    description: 'Сворачивает TikTok и возвращает на рабочий стол телефона.',
    executableAction: 'tiktok_close',
    builtInPhrases: [
      'закрой тикток',
      'выйди из тиктока',
      'сверни тикток',
      'убери тикток',
    ],
  },
  {
    id: 'tiktok_swipe_count',
    folderId: 'tiktok',
    title: 'Пролистнуть на N видео',
    description: 'Перелистывает сразу несколько роликов подряд (от 1 до 20). Свои фразы ниже лучше добавлять для одиночного свайпа.',
    builtInPhrases: [
      'на 3 видео вниз',
      'на 2 страницы вверх',
      '5 роликов дальше',
      '3 видео назад',
    ],
  },
  {
    id: 'tiktok_auto_swipe',
    folderId: 'tiktok',
    title: 'Автопролистывание по таймеру',
    description: 'Само листает ленту каждые 3–300 секунд (в TikTok или YouTube Shorts). Останавливается командой или при выходе из приложения, пропускает тик во время голосовой команды.',
    builtInPhrases: [
      'листай каждые 10 секунд',
      'пролистывай каждые 20 секунд',
      'каждые 30 секунд дальше',
      'листай каждую минуту',
      'останови автопролистывание',
      'хватит листать',
      'стоп листать',
    ],
  },

  // YouTube
  {
    id: 'youtube_open',
    folderId: 'youtube',
    title: 'Открыть YouTube',
    description: 'Запускает YouTube, оставляя Алекса работать в фоне.',
    executableAction: 'youtube_open',
    builtInPhrases: [
      'открой ютуб',
      'открыть ютуб',
      'запусти youtube',
      'включи ютуб',
      'зайди в ютуб',
    ],
  },
  {
    id: 'youtube_pause',
    folderId: 'youtube',
    title: 'Пауза / продолжить видео в YouTube',
    description: 'Отправляет системную медиа-команду паузы или воспроизведения (не запускает ничего, если видео уже стояло на паузе при вызове).',
    executableAction: 'youtube_pause',
    builtInPhrases: [
      'поставь ютуб на паузу',
      'пауза видео',
      'продолжи видео',
      'включи воспроизведение',
      'сними с паузы',
    ],
  },
  {
    id: 'youtube_next',
    folderId: 'youtube',
    title: 'Следующее видео / пролистнуть вниз',
    description: 'Листает ленту или Shorts в YouTube дальше.',
    executableAction: 'youtube_next',
    builtInPhrases: [
      'дальше ютуб',
      'пролистни ютуб',
      'следующее видео',
      'перелистни страницу',
      'переключи видео',
    ],
  },
  {
    id: 'youtube_prev',
    folderId: 'youtube',
    title: 'Предыдущее видео / пролистнуть вверх',
    description: 'Возвращает к предыдущему ролику или пролистывает ленту вверх.',
    executableAction: 'youtube_prev',
    builtInPhrases: [
      'предыдущее видео',
      'пролистни вверх',
      'вернись назад',
      'переключи видео назад',
    ],
  },
  {
    id: 'youtube_close',
    folderId: 'youtube',
    title: 'Закрыть YouTube / выйти домой',
    description: 'Сворачивает YouTube на рабочий стол телефона.',
    executableAction: 'youtube_close',
    builtInPhrases: [
      'закрой ютуб',
      'выйди из ютуба',
      'сверни ютуб',
      'убери youtube',
    ],
  },

  // Система и другие приложения
  {
    id: 'sys_home',
    folderId: 'system',
    title: 'Рабочий стол (главный экран телефона)',
    description: 'Переходит на рабочий стол телефона, не закрывая запущенные приложения.',
    executableAction: 'sys_home',
    builtInPhrases: [
      'домой',
      'на рабочий стол',
      'рабочий стол',
      'на главную',
      'на главную страницу телефона',
      'главный экран',
      'выйди на рабочий стол',
      'сверни всё',
    ],
  },
  {
    id: 'sys_lock',
    folderId: 'system',
    title: 'Заблокировать экран',
    description: 'Гасит и блокирует экран телефона (Android 9+, сохраняя вход по отпечатку).',
    executableAction: 'sys_lock',
    builtInPhrases: [
      'заблокируй экран',
      'заблокировать экран',
      'выключи экран',
      'погаси экран',
      'на блокировку',
      'поставь на блокировку',
    ],
  },
  {
    id: 'sys_unlock',
    folderId: 'system',
    title: 'Разблокировать экран',
    description: 'Будит экран. Без пароля снимает свайп-блокировку; с паролем/отпечатком открывает запрос разблокировки и сразу выполняет сказанную команду.',
    executableAction: 'sys_unlock',
    builtInPhrases: [
      'разблокируй экран',
      'разблокировать экран',
      'включи экран',
      'сними блокировку',
      'разблокируй телефон',
    ],
  },
  {
    id: 'sys_back',
    folderId: 'system',
    title: 'Назад / закрыть окно',
    description: 'Нажимает системную кнопку «Назад».',
    executableAction: 'sys_back',
    builtInPhrases: [
      'выйди',
      'выйти',
      'выход',
      'закрой окно',
      'шаг назад',
      'вернись в меню',
    ],
  },
  {
    id: 'sys_recents',
    folderId: 'system',
    title: 'Недавние приложения',
    description: 'Открывает список запущенных приложений.',
    executableAction: 'sys_recents',
    builtInPhrases: [
      'недавние',
      'список приложений',
      'открытые приложения',
    ],
  },
  {
    id: 'sys_open_app',
    folderId: 'system',
    title: 'Открыть любое приложение',
    description: 'Запускает программу по её названию на русском или английском.',
    builtInPhrases: [
      'открой телеграм',
      'запусти ватсап',
      'включи хром',
      'открой камеру',
      'открой настройки',
    ],
  },
  {
    id: 'sys_click',
    folderId: 'system',
    title: 'Нажать кнопку по названию',
    description: 'Ищет видимый текст на экране и нажимает на него.',
    builtInPhrases: [
      'нажми настройки',
      'кликни профиль',
      'тапни поиск',
      'выбери главная',
    ],
  },
  {
    id: 'sys_unload_model',
    folderId: 'system',
    title: 'Остановить нейросеть (память)',
    description: 'Выгружает локальную модель Qwen из оперативной памяти.',
    executableAction: 'sys_unload_model',
    builtInPhrases: [
      'останови модель',
      'выгрузи модель',
      'останови ии',
      'выключи модель',
    ],
  },
  {
    id: 'sys_standby',
    folderId: 'system',
    title: 'Ждущий режим (пауза прослушки)',
    description: 'Выключает фоновое слушание имени, выгружает модель и скрывает плавающую кнопку.',
    executableAction: 'sys_standby',
    builtInPhrases: [
      'прекрати работу',
      'ждущий режим',
      'спящий режим',
      'выключи прослушку',
      'отключи прослушку',
    ],
  },

  // Справка и базовые функции
  {
    id: 'help_guide',
    folderId: 'help',
    title: 'Справочник (строго по запросу)',
    description: 'Ищет ответ во встроенном справочнике только когда вы явно просите справку или инструкцию.',
    builtInPhrases: [
      'дай справку по плавающей кнопке',
      'справка про библиотеку знаний',
      'покажи инструкцию как включить автоотклик',
      'открой справочник по wifi',
      'подскажи как настроить микрофон',
    ],
  },
  {
    id: 'basic_timer',
    folderId: 'help',
    title: 'Таймер и напоминание',
    description: 'Ставит голосовой таймер с мягким повтором 10 → 20 → 30 секунд.',
    builtInPhrases: [
      'поставь таймер на 5 минут',
      'напомни через 10 минут выключить плиту',
      'будильник на 30 минут',
    ],
  },
  {
    id: 'basic_calc',
    folderId: 'help',
    title: 'Калькулятор',
    description: 'Быстро считает простые примеры офлайн.',
    builtInPhrases: [
      'сколько будет 25 плюс 17',
      'посчитай 150 разделить на 3',
      '12 умножить на 8',
    ],
  },
  {
    id: 'basic_wifi',
    folderId: 'help',
    title: 'Сообщения и звонки по Wi-Fi',
    description: 'Управление озвучкой входящих сообщений и звонками в домашней сети.',
    builtInPhrases: [
      'прочитай последнее сообщение',
      'читай мне каждое сообщение',
      'не читай сообщения',
    ],
  },
  {
    id: 'basic_memory',
    folderId: 'help',
    title: 'Обучение памяти ответов',
    description: 'Сохраняет правильные ответы на ваши вопросы в личную или общую библиотеку знаний.',
    builtInPhrases: [
      'запомни это',
      'запомни в общую',
      'исправь ответ: правильный текст',
    ],
  },
];

export const EXECUTABLE_COMMANDS = COMMAND_DEFINITIONS.filter(
  (c): c is CommandDefinition & { executableAction: ExecutableCommandAction } =>
    Boolean(c.executableAction)
);

export function normalizeCommandPhrase(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function loadCustomCommands(): CustomCommandPhrase[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomCommandPhrase =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.commandId === 'string' &&
        typeof item.phrase === 'string' &&
        item.phrase.trim().length > 0
    );
  } catch {
    return [];
  }
}

export function saveCustomCommands(items: CustomCommandPhrase[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Игнорируем переполнение localStorage
  }
  syncCustomCommandsToNative(items);
}

export function syncCustomCommandsToNative(items: CustomCommandPhrase[] = loadCustomCommands()): void {
  const defMap = new Map(COMMAND_DEFINITIONS.map((d) => [d.id, d]));
  const payload = items
    .map((item) => {
      const def = defMap.get(item.commandId);
      if (!def || !def.executableAction) return null;
      const norm = normalizeCommandPhrase(item.phrase);
      if (!norm) return null;
      return {
        phrase: norm,
        action: def.executableAction,
        commandId: def.id,
      };
    })
    .filter((x): x is { phrase: string; action: ExecutableCommandAction; commandId: string } => x !== null);

  saveCustomNativeCommands(JSON.stringify(payload));
}

export function addCustomCommandPhrase(commandId: string, phrase: string): CustomCommandPhrase[] {
  const cleanDisplay = phrase.trim().replace(/\s+/g, ' ');
  const norm = normalizeCommandPhrase(cleanDisplay);
  if (!norm) return loadCustomCommands();

  const existing = loadCustomCommands();
  const deduped = existing.filter((item) => normalizeCommandPhrase(item.phrase) !== norm);
  const next: CustomCommandPhrase[] = [
    {
      id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      commandId,
      phrase: cleanDisplay,
      createdAt: Date.now(),
    },
    ...deduped,
  ];
  saveCustomCommands(next);
  return next;
}

export function removeCustomCommandPhrase(phraseId: string): CustomCommandPhrase[] {
  const next = loadCustomCommands().filter((item) => item.id !== phraseId);
  saveCustomCommands(next);
  return next;
}

export function getCommandDefinitionById(commandId: string): CommandDefinition | undefined {
  return COMMAND_DEFINITIONS.find((d) => d.id === commandId);
}

function stripLeadingFillers(norm: string): string {
  return norm
    .replace(/^(?:алекс|алексей|эй|привет|ну|давай|а ну|пожалуйста|слушай)\s+/i, '')
    .trim();
}

export function matchCustomCommand(
  rawText: string,
  items: CustomCommandPhrase[] = loadCustomCommands()
): (CommandDefinition & { executableAction: ExecutableCommandAction; matchedPhrase: string }) | null {
  const full = normalizeCommandPhrase(rawText);
  if (!full) return null;
  const stripped = stripLeadingFillers(full);

  const defMap = new Map(COMMAND_DEFINITIONS.map((d) => [d.id, d]));

  for (const item of items) {
    const def = defMap.get(item.commandId);
    if (!def || !def.executableAction) continue;
    const target = normalizeCommandPhrase(item.phrase);
    if (!target) continue;
    if (full === target || stripped === target) {
      return {
        ...def,
        executableAction: def.executableAction,
        matchedPhrase: item.phrase,
      };
    }
  }
  return null;
}

export function findMatchingCommandPreview(
  rawText: string,
  customItems: CustomCommandPhrase[]
): { command: CommandDefinition; kind: 'custom' | 'built_in' } | null {
  const norm = normalizeCommandPhrase(rawText);
  if (!norm) return null;

  const customMatch = matchCustomCommand(norm, customItems);
  if (customMatch) {
    return { command: customMatch, kind: 'custom' };
  }

  const stripped = stripLeadingFillers(norm);
  for (const def of COMMAND_DEFINITIONS) {
    if (
      def.builtInPhrases.some((p) => {
        const pn = normalizeCommandPhrase(p);
        return pn === norm || pn === stripped;
      })
    ) {
      return { command: def, kind: 'built_in' };
    }
  }
  return null;
}
