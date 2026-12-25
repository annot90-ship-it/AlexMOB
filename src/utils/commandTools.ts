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
  const q = query.toLowerCase();
  let best: OfflineGuide | null = null;
  let bestScore = 0;

  for (const guide of guides) {
    let score = 0;
    for (const kw of guide.keywords) {
      if (q.includes(kw.toLowerCase())) {
        score += kw.length > 5 ? 3 : 2;
      }
    }
    if (guide.title.toLowerCase().includes(q) && q.length > 3) {
      score += 4;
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
    return 'Могу поставить таймер, посчитать пример, подсказать по настройкам телефона, прочитать входящие сообщения в чате и связать вас по Wi-Fi.';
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
  const clean = text.toLowerCase().replace(/ё/g, 'е').trim();
  if (/^(дальше|следующая|следующую|листай вниз|листаи вниз|вниз)$/.test(clean)) {
    return { direction: 'up', count: 1 };
  }
  if (/^(вернись|назад|предыдущая|предыдущую|вверх)$/.test(clean)) {
    return { direction: 'down', count: 1 };
  }
  const match = clean.match(/(?:на )?(\d{1,2}) (?:страниц\w* )?(выше|ниже)/);
  if (!match) return null;
  const count = Math.max(1, Math.min(20, Number(match[1])));
  return { direction: match[2] === 'ниже' ? 'up' : 'down', count };
}
