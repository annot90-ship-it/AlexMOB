import { AssistantEngine, ToolRegistry, type AssistantTool } from '../assistant';
import type { DeviceProfile, OfflineGuide, PolitenessLevel } from '../types';
import { evaluateSafeExpression } from './safeMath';

export function formatPoliteMessage(
  fromDevice: DeviceProfile,
  toDevice: DeviceProfile,
  rawText: string,
  politeness: PolitenessLevel
): string {
  const clean = rawText
    .trim()
    .replace(/^[,\s]+/, '')
    .replace(/\.+$/, '');
  if (!clean) return '';

  const lowered = clean.charAt(0).toLowerCase() + clean.slice(1);
  const greeting = toDevice.ownerGreeting.trim();
  const sender = fromDevice.ownerName.trim() || fromDevice.assistantName;
  const prefix = greeting ? `${greeting}, ` : '';

  if (politeness === 'short') {
    return greeting ? `${greeting}: ${lowered}.` : clean;
  }

  if (politeness === 'formal') {
    const startsWithChtoby = lowered.startsWith('чтобы ');
    return startsWithChtoby
      ? `${prefix}${sender} вежливо просит, ${lowered}.`
      : `${prefix}${sender} просит передать: «${clean}».`;
  }

  const startsWithChtoby = lowered.startsWith('чтобы ');
  if (startsWithChtoby) {
    return `${prefix}${sender} просил, ${lowered}.`;
  }
  return `${prefix}${clean}`;
}

export function buildSafeSearchUrl(question: string, trustedDomains: string[]): string {
  const clean = question.trim();
  const domainClause =
    trustedDomains.length > 0
      ? ` (${trustedDomains.map((d) => `site:${d}`).join(' OR ')})`
      : '';
  const query = `${clean}. Ответь коротко, понятно и по шагам.${domainClause}`;
  return `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=ru`;
}

export function findOfflineGuide(
  query: string,
  guides: OfflineGuide[]
): OfflineGuide | null {
  const q = query
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return null;

  let best: OfflineGuide | null = null;
  let bestScore = 0;

  for (const guide of guides) {
    let score = 0;
    const titleNorm = guide.title
      .toLowerCase()
      .replace(/ё/g, 'е')
      .replace(/[!?.…,;:«»"()]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    for (const kw of guide.keywords) {
      const kwNorm = kw.toLowerCase().replace(/ё/g, 'е').trim();
      if (kwNorm && q.includes(kwNorm)) {
        score += kwNorm.includes(' ') ? 6 : kwNorm.length >= 6 ? 3 : 2;
      }
    }
    if (titleNorm.includes(q) && q.length > 4) {
      score += 5;
    } else if (q.length > 6 && titleNorm.length > 6 && q.includes(titleNorm)) {
      score += 6;
    }
    if (score > bestScore) {
      bestScore = score;
      best = guide;
    }
  }
  return bestScore > 0 ? best : null;
}

export function parseTimerCommand(text: string): { durationSec: number; label: string } | null {
  const lower = text.toLowerCase();
  const match = lower.match(
    /(?:таймер|напомни|поставь таймер)\s*(?:на|через)?\s*(\d+)\s*(секунд[а-яё]*|сек\.?|с(?=\s|$|[,.!?])|минут[а-яё]*|мин\.?|м(?=\s|$|[,.!?])|час[а-яё]*|ч\.?(?=\s|$|[,.!?]))?(.*)$/i
  );
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const unit = (match[2] ?? 'мин').toLowerCase();
  let multiplier = 60;
  if (unit.startsWith('с')) multiplier = 1;
  else if (unit.startsWith('ч')) multiplier = 3600;

  const durationSec = Math.min(amount * multiplier, 24 * 3600);
  const tail = (match[3] ?? '')
    .trim()
    .replace(/^(чтобы|чтоб|сказать|про|о том что)\s+/i, '')
    .trim();

  return {
    durationSec,
    label: tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : 'Время вышло',
  };
}

export function findTargetDevice(
  text: string,
  devices: DeviceProfile[],
  activeDeviceId: string
): DeviceProfile | null {
  const lower = text.toLowerCase();
  for (const device of devices) {
    if (device.id === activeDeviceId || !device.allowed) continue;
    const checks = [
      device.assistantName.toLowerCase(),
      device.ownerName.toLowerCase(),
      device.ownerGreeting.toLowerCase(),
    ].filter((s) => s.length >= 2);
    if (
      checks.some((name) => {
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(^|[^a-zа-яё0-9])${escaped}($|[^a-zа-яё0-9])`, 'i');
        return re.test(lower);
      })
    ) {
      return device;
    }
  }
  return null;
}

export function matchSmallTalkReply(
  text: string,
  assistantName: string,
  ownerGreeting: string
): string | null {
  const clean = text
    .toLowerCase()
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return null;

  const name = assistantName.trim() || 'Алекс';
  const greet = ownerGreeting.trim();
  const withGreet = (base: string) => (greet ? `${base}, ${greet}` : base);

  if (
    /^(привет|приветик|здравствуй|здравствуйте|здрасте|добрый день|доброе утро|добрый вечер|хай|салют|алло|эй)(\s.*)?$/.test(
      clean
    ) &&
    clean.split(' ').length <= 4
  ) {
    if (clean.includes('доброе утро')) {
      return `${withGreet('Доброе утро')}! Чем помочь?`;
    }
    if (clean.includes('добрый вечер')) {
      return `${withGreet('Добрый вечер')}! Чем могу помочь?`;
    }
    if (clean.includes('добрый день')) {
      return `${withGreet('Добрый день')}! Слушаю вас.`;
    }
    return `${withGreet('Привет')}! Я на связи. Чем помочь?`;
  }

  if (
    /^(как дела|как ты|как сам|как настроение)(\s+алекс)?$/.test(clean) ||
    clean === 'привет как дела'
  ) {
    return `${withGreet('Всё хорошо, работаю спокойно')}! Чем могу быть полезен?`;
  }

  if (
    clean.includes('ты меня слышишь') ||
    clean.includes('слышишь меня') ||
    clean.includes('меня слышно') ||
    /^(ты тут|ты здесь|ты на связи|алекс ты тут|алекс ты здесь)$/.test(clean)
  ) {
    return `${withGreet('Да, я вас слышу и я на связи')}! Чем помочь?`;
  }

  if (
    clean.includes('спасибо') ||
    clean.includes('благодарю') ||
    clean.includes('отлично, спасибо')
  ) {
    return `${withGreet('Пожалуйста')}! Если что понадобится — зовите.`;
  }

  if (
    /^(кто ты|как тебя зовут|ты кто)(\s+такой)?$/.test(clean)
  ) {
    return `Я ваш помощник ${name}. Помогаю с таймерами, простыми расчётами, подсказками и сообщениями по домашнему Wi-Fi.`;
  }

  if (
    clean.includes('что ты умеешь') ||
    clean.includes('что умеешь') ||
    clean.includes('чем поможешь') ||
    /^(помощь|помоги|нужна помощь|справка)$/.test(clean)
  ) {
    return 'Я умею открывать приложения (например, скажите «открой TikTok» или «тикток открой»), листать экран («пролистни», «дальше», «назад»), ставить таймеры, считать примеры, читать входящие сообщения и просто разговаривать. Фоновый отклик по имени и клики внутри меню других приложений пока в разработке.';
  }

  if (
    clean.includes('такой функции нет') ||
    clean.includes('нет такой функции') ||
    clean.includes('не получается') ||
    clean.includes('не выходит') ||
    clean.includes('не работает') ||
    clean.includes('почему не откры') ||
    clean.includes('почему ты не можешь') ||
    clean.includes('что мне делать')
  ) {
    return 'Понимаю, сейчас я честно скажу, что могу: открыть приложение по команде вроде «открой TikTok», поставить таймер или посчитать. А вот нажимать кнопки внутри настроек чужих программ и отзываться из фона на имя я пока не умею — это нужно доработать. Если хотите, скажите название приложения, и я попробую его открыть.';
  }

  if (clean.includes('спокойной ночи') || clean.includes('доброй ночи')) {
    return `${withGreet('Спокойной ночи')}! Если нужно, включите ночной режим в настройках — буду говорить тише.`;
  }

  if (/^(пока|до свидания|всего доброго|до встречи|удачи)(\s.*)?$/.test(clean)) {
    return `${withGreet('До встречи')}! Буду рядом, если понадоблюсь.`;
  }

  if (/^(ок|окей|хорошо|ладно|понятно|понял|ясно|супер|класс|молодец)$/.test(clean)) {
    return 'Договорились! Если что-то ещё нужно — скажите.';
  }

  return null;
}

export function createAssistantRuntime(guides: OfflineGuide[]): {
  registry: ToolRegistry;
  engine: AssistantEngine;
} {
  const registry = new ToolRegistry();

  const calculatorTool: AssistantTool = {
    id: 'calculator',
    description: 'Локальный безопасный калькулятор выражений',
    execute: (input: string) => {
      const value = evaluateSafeExpression(input);
      if (value === null) {
        return 'Не удалось разобрать пример. Попробуйте, например: 25 плюс 17.';
      }
      return `Получится ${value}.`;
    },
  };

  const helperTool: AssistantTool = {
    id: 'helper',
    description: 'Поиск простых пошаговых инструкций в локальной базе',
    execute: (input: string) => {
      const guide = findOfflineGuide(input, guides);
      if (!guide) {
        return '';
      }
      return `${guide.title}. ${guide.steps.map((s, i) => `${i + 1}) ${s}`).join(' ')}`;
    },
  };

  registry.register(calculatorTool);
  registry.register(helperTool);

  const engine = new AssistantEngine(registry);
  return { registry, engine };
}


export function parsePageSwipeCommand(
  text: string
): { direction: 'up' | 'down'; count: number } | null {
  const clean = text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    /^(дальше|дальше давай|следующая|следующую|следующее|листай|листай вниз|листай дальше|пролистни|пролистай|пролистать|прокрути|прокрути вниз|подтяни|подтяни вниз|вниз|еще)$/.test(
      clean
    )
  ) {
    return { direction: 'up', count: 1 };
  }
  if (
    /^(вернись|верни назад|назад|предыдущая|предыдущую|предыдущее|вверх|выше|листай вверх|листай назад|пролистни вверх|пролистай вверх|пролистай назад|прокрути вверх|подтяни вверх)$/.test(
      clean
    )
  ) {
    return { direction: 'down', count: 1 };
  }
  const match = clean.match(/(?:на )?(\d{1,2}) (?:страниц\w* |видео |ролик\w* )?(выше|ниже|вверх|вниз|вперед|назад)/);
  if (!match) return null;
  const count = Math.max(1, Math.min(20, Number(match[1])));
  const dirWord = match[2];
  return {
    direction: dirWord === 'выше' || dirWord === 'вверх' || dirWord === 'назад' ? 'down' : 'up',
    count,
  };
}

const APP_ALIASES: Array<{ keys: string[]; tokens: string[] }> = [
  { keys: ['тикток', 'тик ток', 'тик-ток', 'tiktok', 'тиктоке', 'тик токе'], tokens: ['tiktok', 'musically', 'trill'] },
  { keys: ['ютуб', 'ютюб', 'youtube', 'ютубе'], tokens: ['youtube'] },
  { keys: ['телеграм', 'телеграмм', 'телега', 'тг', 'telegram'], tokens: ['telegram'] },
  { keys: ['ватсап', 'вотсап', 'вотцап', 'вацап', 'whatsapp'], tokens: ['whatsapp'] },
  { keys: ['вайбер', 'viber'], tokens: ['viber'] },
  { keys: ['вконтакте', 'вк', 'vk', 'vkontakte'], tokens: ['vkontakte', 'com.vk'] },
  { keys: ['инстаграм', 'инста', 'instagram'], tokens: ['instagram'] },
  { keys: ['хром', 'chrome', 'гугл хром', 'браузер'], tokens: ['chrome', 'browser'] },
  { keys: ['камера', 'камеру', 'camera'], tokens: ['camera'] },
  { keys: ['галерея', 'галерею', 'фотографии', 'фото', 'gallery', 'photos'], tokens: ['gallery', 'photos'] },
  { keys: ['калькулятор', 'calculator'], tokens: ['calculator'] },
  { keys: ['карты', 'яндекс карты', 'гугл карты', 'навигатор', 'maps'], tokens: ['maps', 'navi', '2gis'] },
  { keys: ['музыка', 'музыку', 'music', 'спотифай', 'spotify'], tokens: ['music', 'spotify', 'zvuk'] },
  { keys: ['часы', 'будильник', 'clock'], tokens: ['clock', 'deskclock', 'alarm'] },
  { keys: ['настройки', 'настройки телефона', 'settings'], tokens: ['settings'] },
  { keys: ['телефон', 'звонилка', 'контакты', 'phone', 'contacts'], tokens: ['dialer', 'contacts', 'telecom'] },
  { keys: ['сообщения', 'смс', 'messages', 'sms'], tokens: ['messaging', 'mms', 'messages'] },
  { keys: ['плей маркет', 'маркет', 'гугл плей', 'google play', 'play market'], tokens: ['vending', 'play store'] },
  { keys: ['яндекс', 'yandex'], tokens: ['yandex'] },
  { keys: ['госуслуги', 'gosuslugi'], tokens: ['gosuslugi'] },
  { keys: ['сбер', 'сбербанк', 'сбербанк онлайн', 'sber'], tokens: ['sberbank'] },
  { keys: ['озон', 'ozon'], tokens: ['ozon'] },
  { keys: ['вайлдберриз', 'вб', 'wildberries'], tokens: ['wildberries'] },
  { keys: ['авито', 'avito'], tokens: ['avito'] },
  { keys: ['впн', 'vpn'], tokens: ['vpn'] },
];

const INTERNAL_TOGGLE_WORDS = [
  'громкую',
  'громкая',
  'динамик',
  'микрофон',
  'ночной',
  'чтение',
  'звук',
  'видеозвонок',
  'камеру',
  'заднюю',
  'переднюю',
  'тихий',
  'справку',
  'подсказку',
  'чат',
];

const RU_LAT_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function normalizeAppQuery(value: string): string {
  return value
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compactText(value: string): string {
  return value.toLowerCase().replace(/[^a-zа-я0-9]+/g, '');
}

function transliterateRuToLat(value: string): string {
  return value
    .toLowerCase()
    .split('')
    .map((ch) => (ch in RU_LAT_MAP ? RU_LAT_MAP[ch] : ch))
    .join('');
}

export interface ParsedOpenAppCommand {
  appQuery: string;
  wantsScrollAfter: boolean;
}

export function detectUnsupportedInAppAction(text: string): string | null {
  const clean = normalizeAppQuery(text);
  if (!clean) return null;

  const isInAppDeepTask =
    clean.includes('офлайн видео') ||
    clean.includes('оффлайн видео') ||
    clean.includes('очисти историю') ||
    clean.includes('очистить историю') ||
    clean.includes('загрузи видео') ||
    clean.includes('скачай видео') ||
    clean.includes('настройки тикток') ||
    clean.includes('настройки тик ток') ||
    clean.includes('настройки ютуб') ||
    clean.includes('настройки телеграм') ||
    clean.includes('настройки ватсап') ||
    clean.includes('настройки вотсап');

  if (!isInAppDeepTask) return null;

  return 'Я пока не умею сам заходить в меню внутри других приложений и нажимать там пункты вроде «офлайн-видео» или «очистить историю». Пока я могу только открыть само приложение — например, скажите «открой TikTok». После этого нужный пункт в настройках придётся нажать вручную.';
}

export function parseOpenAppCommand(text: string): ParsedOpenAppCommand | null {
  const clean = normalizeAppQuery(text);

  let rest = '';
  let wantsScrollAfter = false;

  const verbFirst = clean.match(
    /^(?:пожалуйста\s+)?(?:открой|открыть|запусти|запустить|включи|включить|зайди\s+в|войди\s+в)(?:\s+мне|\s+пожалуйста)?\s+(.+)$/i
  );
  const appFirst = clean.match(
    /^(.+?)\s+(?:открой|открыть|запусти|запустить|включи|включить)(?:\s+пожалуйста|\s+мне)?$/i
  );

  if (verbFirst) {
    rest = verbFirst[1].trim();
  } else if (appFirst) {
    rest = appFirst[1].trim();
  } else {
    return null;
  }

  const scrollTailMatch = rest.match(/\s+и\s+(?:начни\s+)?(?:листай|листать|пролистни|пролистай|пролистать|прокрути|прокручивать|подтяни|дальше|вниз).*$/i);
  if (scrollTailMatch) {
    wantsScrollAfter = true;
    rest = rest.slice(0, scrollTailMatch.index).trim();
  }

  rest = rest
    .replace(/^(?:приложение|программу|прогу|апп)\s+/i, '')
    .replace(/\s+(?:приложение|программу|пожалуйста|мне|сейчас)$/i, '')
    .trim();

  if (!rest || rest.length < 2) return null;
  if (
    INTERNAL_TOGGLE_WORDS.some((word) => rest === word || rest.startsWith(`${word} `))
  ) {
    return null;
  }

  // Если фраза слишком длинная и не похожа на название приложения — не перехватываем
  if (rest.split(' ').length > 4) return null;

  return { appQuery: rest, wantsScrollAfter };
}

export function findInstalledAppByQuery<
  T extends { packageName: string; label: string; isVpnHint?: boolean }
>(query: string, apps: T[]): T | null {
  const qNorm = normalizeAppQuery(query);
  if (!qNorm || apps.length === 0) return null;

  const qCompact = compactText(qNorm);
  const qLatCompact = compactText(transliterateRuToLat(qNorm));
  const wantsLite = qNorm.includes('лайт') || qNorm.includes('lite');

  const aliasTokens = new Set<string>();
  for (const alias of APP_ALIASES) {
    if (
      alias.keys.some(
        (key) => key === qNorm || compactText(key) === qCompact || qNorm.includes(key)
      )
    ) {
      alias.tokens.forEach((t) => aliasTokens.add(t));
    }
  }

  let bestApp: T | null = null;
  let bestScore = 0;

  for (const app of apps) {
    const labelNorm = normalizeAppQuery(app.label);
    const labelCompact = compactText(labelNorm);
    const pkgLower = app.packageName.toLowerCase();
    const pkgCompact = compactText(pkgLower);
    const isLite = labelNorm.includes('lite') || pkgLower.includes('lite');

    let score = 0;

    if (labelNorm === qNorm || labelCompact === qCompact) {
      score = 100;
    } else if (qLatCompact.length >= 3 && labelCompact === qLatCompact) {
      score = 95;
    } else if (qCompact.length >= 3 && labelCompact.includes(qCompact)) {
      score = 80;
    } else if (qLatCompact.length >= 3 && (labelCompact.includes(qLatCompact) || pkgCompact.includes(qLatCompact))) {
      score = 75;
    } else if (
      aliasTokens.size > 0 &&
      Array.from(aliasTokens).some(
        (token) => labelNorm.includes(token) || pkgLower.includes(token)
      )
    ) {
      score = 70;
    } else if (qCompact === 'vpn' || qNorm === 'впн') {
      if (app.isVpnHint) score = 60;
    }

    if (score > 0) {
      if (wantsLite && isLite) score += 10;
      if (!wantsLite && isLite) score -= 12;
      // Предпочитаем более короткое точное имя (например, «TikTok» вместо «TikTok Studio»).
      score -= Math.min(8, Math.max(0, labelNorm.length - qNorm.length) * 0.2);

      if (score > bestScore) {
        bestScore = score;
        bestApp = app;
      }
    }
  }

  return bestApp;
}

export function parseGlobalNavCommand(
  text: string
): 'back' | 'home' | 'recents' | null {
  const clean = normalizeAppQuery(text);
  if (
    clean === 'домой' ||
    clean === 'на главную' ||
    clean === 'рабочий стол' ||
    clean === 'главный экран'
  ) {
    return 'home';
  }
  if (
    clean === 'выйди' ||
    clean === 'выйти' ||
    clean === 'закрой' ||
    clean === 'шаг назад'
  ) {
    return 'back';
  }
  if (clean === 'недавние' || clean === 'список приложений') {
    return 'recents';
  }
  return null;
}

export function parseScreenClickCommand(text: string): string | null {
  const clean = normalizeAppQuery(text);
  const match = clean.match(
    /^(?:нажми|кликни|тапни|выбери)(?:\s+(?:на|пункт|кнопку))?\s+(.+)$/i
  );
  if (!match) return null;
  const target = match[1].trim();
  if (!target || target.length < 2) return null;
  return target;
}

export function parsePowerCommand(
  text: string
): 'unload_model' | 'standby' | null {
  const clean = normalizeAppQuery(text);
  if (
    clean.includes('останови модель') ||
    clean.includes('выгрузи модель') ||
    clean.includes('останови ии') ||
    clean.includes('выключи модель') ||
    clean.includes('очисти модель')
  ) {
    return 'unload_model';
  }
  if (
    clean.includes('прекрати работу') ||
    clean.includes('ждущий режим') ||
    clean.includes('спящий режим') ||
    clean.includes('выключи прослушку') ||
    clean.includes('отключи прослушку') ||
    clean.includes('останови прослушку') ||
    clean === 'пауза' ||
    clean === 'засыпай' ||
    clean === 'выключись'
  ) {
    return 'standby';
  }
  return null;
}



