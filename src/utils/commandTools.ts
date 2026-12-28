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
  return `${prefix}${sender} просит передать: ${lowered}.`;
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

export function isExplicitGuideRequest(query: string): boolean {
  const q = query
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!q) return false;
  return (
    /(?:^|\s)(?:дай|открой|покажи|найди|подскажи)?\s*(?:мне\s+)?(?:справк[а-я]*|справочник[а-я]*|инструкци[а-я]*|подсказк[а-я]*|гайд[а-я]*)(?:\s|$)/.test(q) ||
    /^(?:как|где)\s+(?:включить|настроить|выключить|подключить|передать|загрузить|обновить|использовать|пользоваться|работать с|добавить)\s+/.test(q)
  );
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
    .replace(
      /^(?:алекс\s+|пожалуйста\s+)*(?:дай|открой|покажи|найди|подскажи|расскажи)?\s*(?:мне\s+)?(?:справк[а-я]*|справочник[а-я]*|инструкци[а-я]*|подсказк[а-я]*|гайд[а-я]*)\s*(?:по|про|о|об|на тему)?\s*/i,
      ''
    )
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
    if (
      titleNorm === q ||
      (q.includes(' ') && q.length >= 10 && titleNorm.includes(q))
    ) {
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

const RU_NUMBER_WORDS: Record<string, number> = {
  один: 1,
  одна: 1,
  одну: 1,
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  одиннадцать: 11,
  двенадцать: 12,
  тринадцать: 13,
  четырнадцать: 14,
  пятнадцать: 15,
  двадцать: 20,
  тридцать: 30,
  сорок: 40,
  пятьдесят: 50,
  шестьдесят: 60,
  девяносто: 90,
};

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.floor(n)) % 100;
  const last = abs % 10;
  if (abs >= 11 && abs <= 19) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

export function formatRussianDuration(totalSec: number): string {
  const safe = Math.max(1, Math.round(totalSec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours} ${pluralRu(hours, 'час', 'часа', 'часов')}`);
  if (mins > 0) parts.push(`${mins} ${pluralRu(mins, 'минуту', 'минуты', 'минут')}`);
  if (secs > 0 && hours === 0) {
    parts.push(`${secs} ${pluralRu(secs, 'секунду', 'секунды', 'секунд')}`);
  }
  return parts.join(' ') || `${safe} сек`;
}

function normalizeRussianDurations(input: string): string {
  const pre = '(^|[^а-яёa-z0-9])';
  const post = '(?=$|[^а-яёa-z0-9])';
  let out = input
    .replace(new RegExp(`${pre}пол\\s*часа${post}`, 'gi'), (_m, lead: string) => `${lead}30 минут`)
    .replace(new RegExp(`${pre}полтора\\s+часа${post}`, 'gi'), (_m, lead: string) => `${lead}90 минут`)
    .replace(new RegExp(`${pre}четверть\\s+часа${post}`, 'gi'), (_m, lead: string) => `${lead}15 минут`)
    .replace(new RegExp(`${pre}пол\\s*минуты${post}`, 'gi'), (_m, lead: string) => `${lead}30 секунд`)
    .replace(new RegExp(`${pre}пару\\s+минут${post}`, 'gi'), (_m, lead: string) => `${lead}2 минуты`)
    .replace(new RegExp(`${pre}пару\\s+секунд${post}`, 'gi'), (_m, lead: string) => `${lead}2 секунды`)
    .replace(new RegExp(`${pre}через\\s+минуту${post}`, 'gi'), (_m, lead: string) => `${lead}через 1 минуту`)
    .replace(new RegExp(`${pre}на\\s+минуту${post}`, 'gi'), (_m, lead: string) => `${lead}на 1 минуту`)
    .replace(new RegExp(`${pre}минутку${post}`, 'gi'), (_m, lead: string) => `${lead}1 минуту`)
    .replace(new RegExp(`${pre}через\\s+час${post}`, 'gi'), (_m, lead: string) => `${lead}через 1 час`)
    .replace(new RegExp(`${pre}на\\s+час${post}`, 'gi'), (_m, lead: string) => `${lead}на 1 час`);

  // Заменяем простые словесные числительные перед единицами времени
  const wordAlternation = Object.keys(RU_NUMBER_WORDS).join('|');
  out = out.replace(
    new RegExp(
      `${pre}(${wordAlternation})(?:\\s+(один|одна|одну|два|две|три|четыре|пять|шесть|семь|восемь|девять))?\\s+(?=(?:секунд[а-я]*|сек\\.?|с(?=\\s|$|[,.!?])|минут[а-я]*|мин\\.?|м(?=\\s|$|[,.!?])|час[а-я]*|ч\\.?(?=\\s|$|[,.!?])))`,
      'gi'
    ),
    (_m, lead: string, first: string, second?: string) => {
      const n1 = RU_NUMBER_WORDS[first.toLowerCase()] ?? 0;
      const n2 = second ? (RU_NUMBER_WORDS[second.toLowerCase()] ?? 0) : 0;
      return `${lead}${n1 + n2} `;
    }
  );
  return out;
}

export function parseTimerCommand(text: string): {
  durationSec: number;
  label: string;
  fallbackTargetName?: string;
} | null {
  const prepared = normalizeRussianDurations(
    text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim()
  );

  // Понимаем «поставь таймер на 15 минут ...», «напомни через полчаса ...»,
  // «засеки 30 секунд ...», «таймер 15 минут хлеб», «через 10 минут выключить плиту».
  const match =
    prepared.match(
      /(?:поставь\s+|заведи\s+|сделай\s+|включи\s+|создай\s+)?(?:таймер|напоминани[а-я]*|напомни|будильник|засеки)(?:\s+(?:мне|пожалуйста|таймер))*\s*(?:на|через)?\s*(\d+)\s*(секунд[а-я]*|сек\.?|с(?=\s|$|[,.!?])|минут[а-я]*|мин\.?|м(?=\s|$|[,.!?])|час[а-я]*|ч\.?(?=\s|$|[,.!?]))?(.*)$/i
    ) ??
    prepared.match(
      /^(?:пожалуйста\s+)?(?:поставь\s+(?:на\s+)?|через\s+)(\d+)\s*(секунд[а-я]*|сек\.?|с(?=\s|$|[,.!?])|минут[а-я]*|мин\.?|м(?=\s|$|[,.!?])|час[а-я]*|ч\.?(?=\s|$|[,.!?]))\s+(.+)$/i
    );
  if (!match) return null;

  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const unit = (match[2] ?? 'мин').toLowerCase();
  let multiplier = 60;
  if (unit.startsWith('с')) multiplier = 1;
  else if (unit.startsWith('ч')) multiplier = 3600;

  const durationSec = Math.min(amount * multiplier, 24 * 3600);
  let tail = (match[3] ?? '').trim();

  let fallbackTargetName: string | undefined;
  const escalationRegex =
    /(?:[,.;]\s*|\s+)если\s+(?:я\s+)?(?:не\s+откликн[а-я]*|не\s+отвеч[а-я]*|не\s+подтверд[а-я]*|промолч[а-я]*|не\s+услыш[а-я]*).*?(?:отправ[а-я]*|напиш[а-я]*|сообщ[а-я]*|переда[а-я]*|перенаправ[а-я]*|перешл[а-я]*|переключ[а-я]*|предупред[а-я]*)(?:\s+(?:сообщение|уведомление|тревогу|будильник|напоминание|таймер))?(?:\s+(?:на|в|для|к))?(?:\s+(?:другое\s+приложение|другой\s+телефон|другого\s+помощника|другому\s+помощнику|подключенн[а-я]*\s+помощник[а-я]*|помощника|помощнику|устройство|приложение|контакт|телефон))?(?:\s+(?:в\s+сети|по\s+wi-?fi|с\s+назв[а-я]*|под\s+назв[а-я]*|по\s+имени|имени|названием))?\s+([а-яa-z0-9][а-яa-z0-9\s-]{1,40})[.!?]*$/i;
  const escMatch = tail.match(escalationRegex);
  if (escMatch) {
    const rawName = escMatch[1]
      .replace(/\s+(?:пожалуйста|спасибо)$/i, '')
      .trim();
    if (rawName.length >= 2) {
      fallbackTargetName = rawName.charAt(0).toUpperCase() + rawName.slice(1);
    }
    tail = tail.slice(0, escMatch.index).trim();
  }

  // Повторно срезаем вводные слова вроде «описание:», «с подписью», «название», «про», «что»
  for (let i = 0; i < 3; i++) {
    const next = tail
      .replace(/^[,\s:;.\-—]+/, '')
      .replace(
        /^(?:и\s+)?(?:с\s+)?(?:описани[а-я]*|подпис[а-я]*|названи[а-я]*|заметк[а-я]*|пометк[а-я]*|комментари[а-я]*|текст(?:ом)?|на\s+тему|про|об|о\s+том\s+что|чтобы|чтоб|что|скажи(?:\s+мне)?(?:\s+что)?|напомни(?:\s+мне)?(?:\s+что)?|сказать)\s*[:\-—,]?\s*/i,
        ''
      )
      .replace(/[,.;\s]+$/, '')
      .trim();
    if (next === tail) break;
    tail = next;
  }

  return {
    durationSec,
    label: tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : 'Время вышло',
    ...(fallbackTargetName ? { fallbackTargetName } : {}),
  };
}

function transliterateLatinToCyrillic(input: string): string {
  let s = input.toLowerCase().replace(/ё/g, 'е');
  if (!/[a-z]/.test(s)) return s;
  const pairs: Array<[string, string]> = [
    ['shch', 'щ'],
    ['sch', 'щ'],
    ['dzh', 'дж'],
    ['zh', 'ж'],
    ['ch', 'ч'],
    ['sh', 'ш'],
    ['kh', 'х'],
    ['ts', 'ц'],
    ['ph', 'ф'],
    ['th', 'т'],
    ['ck', 'к'],
    ['qu', 'кв'],
    ['ya', 'я'],
    ['yu', 'ю'],
    ['ye', 'е'],
    ['yo', 'е'],
    ['ce', 'се'],
    ['ci', 'си'],
    ['cy', 'си'],
    ['ge', 'дже'],
    ['gi', 'джи'],
    ['ee', 'и'],
    ['oo', 'у'],
    ['ai', 'ай'],
    ['ay', 'ай'],
    ['ei', 'ей'],
    ['ey', 'ей'],
  ];
  for (const [lat, cyr] of pairs) {
    s = s.split(lat).join(cyr);
  }
  const single: Record<string, string> = {
    a: 'а',
    b: 'б',
    c: 'к',
    d: 'д',
    e: 'е',
    f: 'ф',
    g: 'г',
    h: 'х',
    i: 'и',
    j: 'дж',
    k: 'к',
    l: 'л',
    m: 'м',
    n: 'н',
    o: 'о',
    p: 'п',
    q: 'к',
    r: 'р',
    s: 'с',
    t: 'т',
    u: 'у',
    v: 'в',
    w: 'в',
    x: 'кс',
    y: 'и',
    z: 'з',
  };
  return s
    .split('')
    .map((ch) => single[ch] ?? ch)
    .join('');
}

function addRussianCaseVariantsForBase(base: string, out: Set<string>): void {
  if (base.length < 2) return;
  out.add(base);
  const words = base.split(' ');
  const lastWord = words[words.length - 1];
  const prefix = words.length > 1 ? `${words.slice(0, -1).join(' ')} ` : '';
  if (lastWord.length < 3) return;
  const last = lastWord[lastWord.length - 1];
  let stem = lastWord;
  let endings: string[] = [];
  if (lastWord.endsWith('ий') && lastWord.length >= 4) {
    // Виталий -> Виталия/Виталию/Виталием + разговорная форма Виталик/Виталику/Виталика
    const root = lastWord.slice(0, -2);
    for (const end of ['ий', 'ия', 'ию', 'ие', 'ием', 'ии', 'ик', 'ика', 'ику', 'ике', 'иком']) {
      out.add(`${prefix}${root}${end}`);
    }
    return;
  }
  if (last === 'а') {
    stem = lastWord.slice(0, -1);
    endings = ['а', 'у', 'е', 'ой', 'ою', 'ы', 'и'];
  } else if (last === 'я') {
    stem = lastWord.slice(0, -1);
    endings = ['я', 'ю', 'е', 'ей', 'и'];
  } else if (last === 'й' || last === 'ь') {
    stem = lastWord.slice(0, -1);
    endings = ['й', 'ь', 'я', 'ю', 'е', 'ем', 'ей', 'и'];
  } else if (/[бвгджзклмнпрстфхцчшщ]/.test(last)) {
    endings = ['а', 'у', 'е', 'ом', 'ем', 'ы', 'и'];
  }
  for (const end of endings) {
    out.add(`${prefix}${stem}${end}`);
  }
}

function buildRussianNameVariants(rawName: string): string[] {
  const clean = rawName
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length < 2) return [];
  const variants = new Set<string>();
  addRussianCaseVariantsForBase(clean, variants);
  if (/[a-z]/.test(clean)) {
    const cyr = transliterateLatinToCyrillic(clean);
    if (cyr !== clean) {
      addRussianCaseVariantsForBase(cyr, variants);
      // Для английских имён с немой «e» на конце (Alice -> Алис/Алиса)
      if (clean.endsWith('e') && clean.length >= 4 && cyr.endsWith('е')) {
        addRussianCaseVariantsForBase(cyr.slice(0, -1), variants);
        addRussianCaseVariantsForBase(`${cyr.slice(0, -1)}а`, variants);
      }
    }
  }
  return Array.from(variants);
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function areFirstSoundsCompatible(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a[0] === b[0]) return true;
  const groups = [
    ['д', 'ж'],
    ['с', 'з', 'ц'],
    ['а', 'э', 'е'],
    ['и', 'й', 'е'],
    ['ф', 'в'],
    ['к', 'г'],
  ];
  return groups.some((g) => g.includes(a[0]) && g.includes(b[0]));
}

function matchDeviceNameInText(
  textLower: string,
  device: DeviceProfile,
  allowFuzzy = false
): string | null {
  const rawNames = [device.ownerName, device.assistantName, device.ownerGreeting]
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .sort((a, b) => b.length - a.length);

  // 1) Точное совпадение с учётом падежей, транслитерации (Jarvis <-> Джарвис) и Виталий <-> Виталик
  for (const name of rawNames) {
    const variants = buildRussianNameVariants(name).sort((a, b) => b.length - a.length);
    for (const variant of variants) {
      const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(^|[^a-zа-яё0-9])(${escaped})($|[^a-zа-яё0-9])`, 'i');
      const match = textLower.match(re);
      if (match) return match[2];
    }
  }

  // 2) Осторожный нечёткий поиск (для опечаток распознавания речи вроде «Джервису» / «Джарвизу»)
  if (allowFuzzy) {
    const tokens = textLower
      .split(/[^a-zа-яё0-9-]+/i)
      .map((t) => t.trim())
      .filter((t) => t.length >= 4)
      .slice(0, 5);
    const STOP_WORDS = new Set([
      'чтобы',
      'чтоб',
      'купить',
      'нужно',
      'надо',
      'привет',
      'пожалуйста',
      'помощнику',
      'помощника',
      'ассистенту',
      'владельцу',
      'хозяину',
      'сообщение',
      'сообщения',
      'отправить',
      'отправь',
      'напиши',
      'передай',
      'сказать',
      'через',
      'срочно',
      'быстро',
      'сейчас',
      'телефон',
      'второй',
    ]);
    for (const token of tokens) {
      if (STOP_WORDS.has(token)) continue;
      const tokenCyr = transliterateLatinToCyrillic(token);
      for (const name of rawNames) {
        const variants = buildRussianNameVariants(name).filter((v) => !v.includes(' ') && v.length >= 4);
        for (const variant of variants) {
          const maxDist = Math.max(variant.length, tokenCyr.length) >= 6 ? 2 : 1;
          if (Math.abs(variant.length - tokenCyr.length) > maxDist) continue;
          if (!areFirstSoundsCompatible(variant, tokenCyr)) continue;
          const dist = levenshteinDistance(variant, tokenCyr);
          if (dist > 0 && dist <= maxDist) {
            return token;
          }
        }
      }
    }
  }
  return null;
}

export function findTargetDevice(
  text: string,
  devices: DeviceProfile[],
  activeDeviceId: string,
  allowFuzzy = false
): DeviceProfile | null {
  const lower = text.toLowerCase().replace(/ё/g, 'е');
  for (const device of devices) {
    if (device.id === activeDeviceId || !device.allowed) continue;
    if (matchDeviceNameInText(lower, device, allowFuzzy)) {
      return device;
    }
  }
  return null;
}

function stripLeadingCallPrefix(input: string, selfAssistantName?: string): string {
  let out = input.trim();
  const wakeNames = new Set<string>(['алекс', 'алекса', 'аликс']);
  if (selfAssistantName && selfAssistantName.trim().length >= 2) {
    for (const v of buildRussianNameVariants(selfAssistantName)) {
      if (!v.includes(' ')) wakeNames.add(v);
    }
  }
  const wakeAlt = Array.from(wakeNames)
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const leadRe = new RegExp(`^(?:(?:${wakeAlt}|эй|слушай|пожалуйста)\\s*[,.:!?\\-—]?\\s*)+`, 'i');
  out = out.replace(leadRe, '').trim();
  out = out
    .replace(
      /^(?:(?:открой|зайди\s+в|перейди\s+в)\s+(?:свой\s+|мой\s+)?(?:чат|переписку)\s+и\s+|в\s+чате\s+|в\s+чат\s+|через\s+чат\s+|по\s+(?:wi-?fi|вай\s*фа[а-я]*|сети)\s+)/i,
      ''
    )
    .trim();
  return out;
}

const PEER_MESSAGE_LEAD_FILLER_RE =
  /^(?:пожалуйста|мне|срочно|быстро|сейчас|тут|там|тоже|уже|еще|ещё|в\s+чате|в\s+чат|через\s+чат|в\s+сообщения|по\s+(?:wi-?fi|вай\s*фа[а-я]*|сети)|на\s+(?:другой|второй)\s+телефон|на\s+телефон|сообщени[а-я]*|текст(?:ом|овое)?|смс|эсэмэс|записк[а-я]*|заметк[а-я]*|весточк[а-я]*|для|ко|к|в|на|моему|нашему|своему|другому|второму|тому|этому|его|ее|её|помощник[а-я]*|ассистент[а-я]*|контакт[а-я]*|устройств[а-я]*|телефон[а-я]*|владельц[а-я]*|хозяин[а-я]*|другу|товарищу|человеку)[\s,.:!\-—]+/i;

function stripPeerMessageLeadFillers(input: string): string {
  let out = input.trim();
  for (let i = 0; i < 8; i++) {
    const next = out.replace(PEER_MESSAGE_LEAD_FILLER_RE, '').trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

function cleanRelayBody(rawBody: string): { body: string; forOwner: boolean } {
  let body = rawBody.replace(/^[\s,.:;!\-—]+/, '').trim();
  let forOwner = false;
  const relayPatterns = [
    /^(?:чтобы|чтоб)\s+(?:он|она|помощник|ассистент)?\s*(?:своему\s+|своей\s+)?(?:владельцу|владелице|хозяину|хозяйке|человеку|ему|ей)\s+(?:сказал[ао]?|передал[ао]?|сообщил[ао]?|написал[ао]?|оповестил[ао]?|напомнил[ао]?)(?:\s*[,.:;\-—]?\s*(?:что|чтобы|чтоб))?[\s,.:;\-—]*/i,
    /^(?:чтобы|чтоб)\s+(?:он|она|помощник)?\s*(?:сказал[ао]?|передал[ао]?|сообщил[ао]?|написал[ао]?)(?:\s+(?:своему\s+|своей\s+)?(?:владельцу|хозяину|хозяйке|ему|ей))?(?:\s*[,.:;\-—]?\s*(?:что|чтобы|чтоб))?[\s,.:;\-—]*/i,
    /^(?:передай|скажи|сообщи|напиши)\s+(?:своему\s+|своей\s+)?(?:владельцу|хозяину|хозяйке|ему|ей)(?:\s*[,.:;\-—]?\s*(?:что|чтобы|чтоб))?[\s,.:;\-—]*/i,
    /^(?:для\s+)?(?:его|ее|её|своего|своей)?\s*(?:владельца|хозяина|хозяйки)[\s,.:;\-—]*/i,
  ];
  for (const re of relayPatterns) {
    if (re.test(body)) {
      forOwner = true;
      body = body.replace(re, '').trim();
    }
  }
  body = body
    .replace(/^(?:что|чтобы|чтоб|будто)\s+/i, '')
    .replace(/^(?:текст|сообщение)\s*[:\-—]?\s*/i, '')
    .replace(/^[\s,.:;\-—]+/, '')
    .trim();
  return { body, forOwner };
}

/**
 * Разбирает естественные голосовые просьбы передать сообщение другому помощнику для его владельца:
 * - «отправь сообщение Виталику купить хлеб»
 * - «отправить в чат сообщения Джарвису купить хлеб» (даже если имя записано латиницей Jarvis)
 * - «передай помощнику Максиму, чтобы он своему владельцу сказал, что я его жду в 18:00 дома»
 * - «открой чат и скажи Максиму, что мне надо купить хлеб»
 */
export function parsePeerMessageCommand(
  text: string,
  devices: DeviceProfile[],
  activeDeviceId: string,
  selfAssistantName?: string
): { target: DeviceProfile; messageBody: string; forOwner: boolean } | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  const normalized = stripLeadingCallPrefix(cleaned, selfAssistantName);

  const verbMatch = normalized.match(
    /^(?:передай|передать|перешли|переслать|скажи|сказать|напиши|написать|отправь|отправить|пошли|послать|скинь|скинуть|сообщи|сообщить|оповести|предупреди|попроси|набери)\s+(.+)$/i
  );
  if (!verbMatch) return null;

  const afterVerb = stripPeerMessageLeadFillers(verbMatch[1]);
  if (!afterVerb) return null;

  const target =
    findTargetDevice(afterVerb, devices, activeDeviceId, false) ??
    findTargetDevice(afterVerb, devices, activeDeviceId, true);
  if (!target) return null;

  const afterVerbLower = afterVerb.toLowerCase().replace(/ё/g, 'е');
  const matchedVariant =
    matchDeviceNameInText(afterVerbLower, target, false) ??
    matchDeviceNameInText(afterVerbLower, target, true);
  if (!matchedVariant) return null;

  const escapedVariant = matchedVariant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const nameRe = new RegExp(`^${escapedVariant}[\\s,.:!\\-—]*`, 'i');

  let body = afterVerb.replace(nameRe, '').trim();
  if (body === afterVerb) {
    const idx = afterVerbLower.indexOf(matchedVariant);
    if (idx >= 0 && idx <= 36) {
      body = afterVerb.slice(idx + matchedVariant.length).replace(/^[\s,.:!\-—]+/, '').trim();
    }
  }

  const relay = cleanRelayBody(body);
  if (!relay.body || relay.body.length < 2) return null;
  const formattedBody = relay.body.charAt(0).toUpperCase() + relay.body.slice(1);
  return { target, messageBody: formattedBody, forOwner: relay.forOwner };
}

/**
 * Определяет, что пользователь явно просил отправить сообщение в чат другому помощнику,
 * но получатель не найден / отключён / не указан текст — чтобы команда не ушла в Qwen
 * и не превратилась в выдуманный ответ или таймаут 35 секунд.
 */
export function detectUnmatchedPeerMessageIntent(
  text: string,
  devices: DeviceProfile[],
  activeDeviceId: string,
  selfAssistantName?: string
): {
  kind: 'no_target' | 'disabled_target' | 'empty_body';
  availableTargets: string[];
  disabledName?: string;
} | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  const normalized = stripLeadingCallPrefix(cleaned, selfAssistantName);
  const lower = normalized.toLowerCase().replace(/ё/g, 'е');

  const isStrongSend =
    /^(?:отправь|отправить|перешли|переслать|пошли|послать|скинь|скинуть|передай|передать)(?=$|[\s,.:;!?—-])/.test(
      lower
    ) &&
    /(?:сообщени[а-я]*|чат[а-я]*|смс|эсэмэс|вай\s*фа[а-я]*|wi-?fi|помощник[а-я]*|ассистент[а-я]*|владельц[а-я]*|хозяин[а-я]*|второй\s+телефон|на\s+телефон)/.test(
      lower
    );
  const isStrongWrite =
    /^(?:напиши|написать)(?=$|[\s,.:;!?—-])/.test(lower) &&
    /(?:в\s+чат|в\s+чате|через\s+чат|сообщени[а-я]*|смс|эсэмэс|вай\s*фа[а-я]*|wi-?fi|помощник[а-я]*|ассистент[а-я]*)/.test(
      lower
    );
  if (!isStrongSend && !isStrongWrite) return null;

  const availableTargets = devices
    .filter((d) => d.id !== activeDeviceId && d.allowed)
    .map((d) => {
      const a = d.assistantName.trim();
      const o = d.ownerName.trim();
      if (a && o && a.toLowerCase() !== o.toLowerCase()) return `${a} (${o})`;
      return a || o || 'Помощник';
    });

  // Проверяем, не совпадает ли имя с отключённым собеседником
  const afterVerb = stripPeerMessageLeadFillers(
    lower.replace(
      /^(?:передай|передать|перешли|переслать|напиши|написать|отправь|отправить|пошли|послать|скинь|скинуть)\s+/i,
      ''
    )
  );
  const disabledMatch = devices.find(
    (d) =>
      d.id !== activeDeviceId &&
      !d.allowed &&
      Boolean(matchDeviceNameInText(afterVerb, d, false) ?? matchDeviceNameInText(afterVerb, d, true))
  );
  if (disabledMatch) {
    return {
      kind: 'disabled_target',
      availableTargets,
      disabledName: disabledMatch.ownerName.trim() || disabledMatch.assistantName.trim(),
    };
  }

  // Если получатель найден, но текст сообщения оказался пустым
  const enabledMatch =
    findTargetDevice(afterVerb, devices, activeDeviceId, false) ??
    findTargetDevice(afterVerb, devices, activeDeviceId, true);
  if (enabledMatch) {
    return { kind: 'empty_body', availableTargets };
  }

  return { kind: 'no_target', availableTargets };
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
    return 'Я умею открывать приложения («открой TikTok»), закрывать их («закрой тикток», «домой»), листать экран («пролистни страницу», «дальше», «назад»), нажимать кнопки («нажми настройки»), ставить таймеры, считать, читать подсказки из окна «i» и отвечать по имени в фоне. Скажите «останови модель» для освобождения памяти или «прекрати работу» для ждущего режима.';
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
  let normalized = text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[!?.…,;:«»"()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const swipeVerbGroup =
    '(?:про\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие]|а[йть])|про\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|пере\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие]|а[йть])|пере\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|прокрут(?:и|ить|ил)|подтян(?:и|уть|ул)|свайпн(?:и|уть|ул)|листай|полиста(?:й|ть|л)|крути)';
  if (
    new RegExp(
      `^${swipeVerbGroup}\\s+(?:.*\\s+)?(?:тикток|тик ток|тик-ток|tiktok|ютуб|ютюб|youtube|телеграм|telegram)$`
    ).test(normalized)
  ) {
    normalized = normalized.replace(
      /\s+(?:тикток|тик ток|тик-ток|tiktok|ютуб|ютюб|youtube|телеграм|telegram)$/,
      ''
    );
  }
  const clean = normalized;
  if (
    new RegExp(
      `^(?:(?:давай|а ну|ну|пожалуйста)\\s+)?(?:верни(?:сь|\\s+назад|\\s+предыдущ[а-я]*)?|назад|на\\s+предыдущ[а-я]*|предыдущ[а-я]*|вверх|выше|переключ(?:и|ить|ил)\\s+(?:на\\s+)?предыдущ[а-я]*|переключ(?:и|ить|ил)\\s+(?:видео|ролик[а-я]*|страниц[а-я]*)\\s+назад|${swipeVerbGroup}\\s+(?:вверх|выше|назад|на\\s+предыдущ[а-я]*))(?:\\s+(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|экран|назад|пожалуйста|спасибо))*$`
    ).test(clean) ||
    new RegExp(
      `^${swipeVerbGroup}\\s+(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|экран)\\s+(?:вверх|выше|назад)(?:\\s+(?:пожалуйста|спасибо))?$`
    ).test(clean)
  ) {
    return { direction: 'down', count: 1 };
  }
  if (
    new RegExp(
      `^(?:(?:давай|а ну|ну ка|ну|пожалуйста)\\s+)?(?:дальше|на\\s+следующ[а-я]*|следующ[а-я]*|еще|переключ(?:и|ить|ил)\\s+(?:на\\s+)?(?:следующ[а-я]*|видео|ролик[а-я]*|страниц[а-я]*)|${swipeVerbGroup})(?:\\s+(?:страниц[а-я]*|видео|ролик[а-я]*|ленту|лента|экран|вниз|дальше|вперед|давай|следующ[а-я]*|на|здесь|тут|сейчас|щас|уже|пожалуйста|спасибо))*$`
    ).test(clean)
  ) {
    return { direction: 'up', count: 1 };
  }
  const match = clean.match(/(?:на )?(\d{1,2}) (?:страниц[а-я]* |видео |ролик[а-я]* )?(выше|ниже|вверх|вниз|вперед|назад)/);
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
  { keys: ['проводник', 'файловый менеджер', 'файлы', 'file manager', 'my files'], tokens: ['file', 'files', 'fileexplorer', 'documentsui', 'myfiles'] },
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

  const leadFiller =
    '(?:(?:пожалуйста|давай|ну|а ну|можешь|можно|попробуй|повторно|еще раз|снова|опять|быстро|сейчас|алекс|алексей|але)\\s+)*';
  const verbFirst = clean.match(
    new RegExp(
      `^${leadFiller}(?:открой|открыть|открыл|запусти|запустить|запустил|включи|включить|включил|зайди\\s+в|войди\\s+в)(?:\\s+мне|\\s+пожалуйста|\\s+еще\\s+раз|\\s+снова|\\s+опять|\\s+повторно)?\\s+(.+)$`,
      'i'
    )
  );
  const appFirst = clean.match(
    /^(.+?)\s+(?:открой|открыть|открыл|запусти|запустить|запустил|включи|включить|включил)(?:\s+пожалуйста|\s+мне|\s+еще\s+раз|\s+снова|\s+опять|\s+повторно)?$/i
  );

  if (verbFirst) {
    rest = verbFirst[1].trim();
  } else if (appFirst) {
    rest = appFirst[1].trim();
  } else {
    return null;
  }

  const scrollTailMatch = rest.match(
    /\s+и\s+(?:начни\s+)?(?:листай|полиста(?:й|ть|л)|про\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|про\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|пере\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|пере\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|прокрут(?:и|ить|ил)|подтян(?:и|уть|ул)|дальше|вниз).*$/i
  );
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

export interface ParsedAppSwitchCommand extends ParsedOpenAppCommand {
  closedAppQuery: string;
}

export function parseCloseAndOpenAppCommand(text: string): ParsedAppSwitchCommand | null {
  const clean = normalizeAppQuery(text);
  const match = clean.match(
    /^(?:закрой|сверни|выйди из|убери)\s+(.+?)\s+и\s+(открой|запусти|включи)\s+(.+)$/i
  );
  if (!match) return null;

  const openCommand = parseOpenAppCommand(`${match[2]} ${match[3]}`);
  if (!openCommand) return null;
  return { ...openCommand, closedAppQuery: match[1].trim() };
}

/**
 * Разбивает одну фразу на короткую очередь известных команд.
 * Сохраняет отдельный обработчик «закрой одно приложение и открой другое».
 */
export function parseSequentialCommands(text: string): string[] | null {
  const clean = text.trim().replace(/^(?:сначала|сперва)\s+/i, '');
  if (!clean || parseCloseAndOpenAppCommand(clean)) return null;

  const commandLead =
    '(?:откр(?:ой|ыть|ыл)|запуст(?:и|ить|ил)|закр(?:ой|ыть)|сверн(?:и|уть)|выйди|нажм(?:и|ать)|кликн(?:и|уть)|тапн(?:и|уть)|выбер(?:и|ить)' +
    '|про\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|про\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])' +
    '|пере\\s*лис(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|пере\\s*лес(?:т?(?:ни|ний|тай|тать|нуть|нул)|н[ие])|прокрут(?:и|ить|ил)|подтян(?:и|уть|ул)|листай|полиста(?:й|ть|л)' +
    '|поставь|напомни|позвони|передай|скажи|напиши|отправь|домой|назад|недавние|останови|выгрузи|прекрати|выключи|включ(?:и|ить|ил)|переключи|заверши|положи)';
  const separator = new RegExp(
    `(?:[,;]\\s*(?:(?:(?:и|а)\\s+)?(?:затем|потом|после\\s+этого|следом)\\s*)?|\\s+(?:(?:(?:и|а)\\s+)?(?:затем|потом|после\\s+этого|следом)|и)\\s+)(?=${commandLead}(?:\\s|$))`,
    'gi'
  );
  const startPattern = new RegExp(`^${commandLead}(?:\\s|$)`, 'i');
  const parts = clean.split(separator).map((part) => part.trim()).filter(Boolean);

  if (parts.length < 2 || parts.length > 4) return null;
  if (parts.some((part) => !startPattern.test(normalizeAppQuery(part)))) return null;
  return parts;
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
): 'back' | 'home' | 'recents' | 'lock' | null {
  const clean = normalizeAppQuery(text);
  if (
    /^(?:пожалуйста\s+)?(?:заблокир(?:уй|овать|уйте)|погас(?:и|ить)|потуш(?:и|ить)|выключ(?:и|ить)|отключ(?:и|ить)|поставь\s+на\s+блокировку|увед(?:и|ите)\s+в\s+блокировку)\s+(?:мне\s+)?(?:мой\s+)?(?:экран(?:\s+телефона)?|телефон|смартфон)(?:\s+пожалуйста)?$/.test(
      clean
    ) ||
    clean === 'заблокируй' ||
    clean === 'заблокировать' ||
    clean === 'блокировка экрана' ||
    clean === 'на блокировку' ||
    clean === 'в блокировку' ||
    clean === 'экран выключи' ||
    clean === 'экран заблокируй' ||
    clean === 'выключи экран' ||
    clean === 'погаси экран' ||
    clean === 'поставь на блокировку'
  ) {
    return 'lock';
  }
  if (
    clean === 'домой' ||
    clean === 'на главную' ||
    clean === 'рабочий стол' ||
    clean === 'главный экран' ||
    clean === 'сверни' ||
    clean === 'сверни все' ||
    clean === 'сверни приложение' ||
    clean === 'сверни программу' ||
    clean === 'закрой приложение' ||
    clean === 'закрыть приложение' ||
    clean === 'закрой программу' ||
    clean === 'закрыть программу' ||
    clean === 'на рабочий стол' ||
    clean === 'открой рабочий стол' ||
    clean === 'перейди на рабочий стол' ||
    clean === 'выйди на рабочий стол' ||
    clean === 'вернись на рабочий стол' ||
    clean === 'покажи рабочий стол' ||
    clean === 'рабочий стол телефона' ||
    clean === 'на главную страницу' ||
    clean === 'на главную страницу телефона' ||
    clean === 'главная страница' ||
    clean === 'главная страница телефона' ||
    clean === 'главный экран телефона' ||
    clean === 'на главный экран' ||
    clean === 'открой главный экран' ||
    clean === 'выйди на главный экран' ||
    clean === 'перейди на главный экран' ||
    clean === 'вернись на главный экран' ||
    clean === 'домой на рабочий стол' ||
    /^(?:(?:перейди|выйди|вернись|открой|покажи|зайди|сверни(?:\s+все)?\s+и\s+выйди)\s+)?(?:на\s+)?(?:рабоч[а-я]*\s+стол|главн(?:ую|ая)\s+страниц[а-я]*|главн(?:ый|ом)\s+экран)(?:\s+(?:телефона|смартфона|пожалуйста))?$/.test(
      clean
    ) ||
    /^(закрой|закрыть|выйди из|выход из|убери|сверни)\s+(?:приложение\s+|программу\s+)?(тикток|тиктока|тик ток|тик тока|tiktok|ютуб|ютуба|youtube|телеграм|телеграма|телеграмм|ватсап|ватсапа|whatsapp|вк|вконтакте|хром|браузер|программу|прогу|приложение|все|это)$/.test(
      clean
    ) ||
    /^(?:закрой|закрыть|выйди из|сверни)\s+(?:(?:приложение|программу)\s+)?(?!окно\b|видео\b|страниц[а-я]*\b|вкладк[а-я]*\b|экран\b|телефон\b)[a-zа-я0-9][a-zа-я0-9 ._-]{1,40}$/.test(
      clean
    )
  ) {
    return 'home';
  }
  if (
    clean === 'выйди' ||
    clean === 'выйти' ||
    clean === 'выход' ||
    clean === 'закрой' ||
    clean === 'закрой окно' ||
    clean === 'закрой видео' ||
    clean === 'шаг назад' ||
    clean === 'вернись в меню'
  ) {
    return 'back';
  }
  if (
    clean === 'недавние' ||
    clean === 'список приложений' ||
    clean === 'открытые приложения'
  ) {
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

export type LearnCommand =
  | { kind: 'save_last'; scope: 'public' | 'private' }
  | { kind: 'save_pair'; query: string; answer: string; scope: 'public' | 'private' }
  | { kind: 'fix_last'; answer: string; scope: 'public' | 'private' };

/**
 * Распознаёт голосовое обучение:
 * - «запомни это», «запомни этот ответ», «запомни в общую», «запомни в личную»
 * - «исправь ответ: …», «правильный ответ: …»
 * - «запомни: вопрос — ответ» / «запомни что X это Y» / «запомни, <факт>»
 */
export function parseLearnCommand(text: string): LearnCommand | null {
  const raw = text.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

  // Определяем явно указанную область памяти; по умолчанию — «private» (безопаснее).
  let scope: 'public' | 'private' = 'private';
  if (/(?:в\s+общ[а-я]*|для\s+всех|общая\s+база|общую\s+память)/.test(lower)) {
    scope = 'public';
  } else if (/(?:в\s+личн[а-я]*|только\s+мне|личная\s+база|личную\s+память)/.test(lower)) {
    scope = 'private';
  }

  const cleanScopeTail = (s: string) =>
    s
      .replace(
        /\s*(?:в\s+общ[а-я]*|в\s+личн[а-я]*|для\s+всех|только\s+мне|общая\s+база|личная\s+база|в\s+память)\s*[.!?]*$/i,
        ''
      )
      .trim();

  // 1. Сохранить последний диалог: «запомни это», «сохрани ответ», «запомни в общую»
  if (
    /^(?:запомни|сохрани)(?:\s+(?:это|этот\s+ответ|ответ|разговор|последний\s+ответ))?(?:\s+(?:в\s+общ[а-я]*|в\s+личн[а-я]*|для\s+всех|только\s+мне|в\s+память|общую\s+память|личную\s+память))*[.!?]*$/i.test(
      lower
    ) &&
    lower !== 'запомни' &&
    lower !== 'сохрани'
  ) {
    return { kind: 'save_last', scope };
  }

  // 2. Исправить последний ответ: «исправь ответ: ...» / «правильный ответ: ...»
  const fixMatch = raw.match(
    /^(?:исправь\s+ответ|правильный\s+ответ|запомни\s+правильно)\s*[:\-—,]\s*(.+)$/i
  );
  if (fixMatch) {
    const answer = cleanScopeTail(fixMatch[1]);
    if (answer.length >= 2) {
      return { kind: 'fix_last', answer, scope };
    }
  }

  // 3. Запомнить новую пару или факт: «запомни: ...» / «запомни, ...» / «запомни что ...»
  const learnMatch = raw.match(/^(?:запомни|запиши\s+в\s+память)\s*(?:что\s+|[:\-—,]+\s*|\s+)(.+)$/i);
  if (learnMatch) {
    let body = cleanScopeTail(learnMatch[1]).replace(/^[,\s:;\-—]+/, '').trim();
    if (!body || body.length < 3) return null;

    // Разделитель «вопрос — ответ» / «вопрос это ответ» / «вопрос = ответ»
    const pairDash = body.match(/^(.{3,120}?)\s+(?:—|–|-|=|это)\s+(.{2,})$/i);
    if (pairDash) {
      const q = pairDash[1].trim().replace(/[?!.]+$/, '');
      const a = pairDash[2].trim();
      if (q.length >= 3 && a.length >= 2) {
        return { kind: 'save_pair', query: q, answer: a, scope };
      }
    }

    // Одиночный факт («запомни: код от домофона 1234» → query = сам факт, answer = сам факт)
    return { kind: 'save_pair', query: body, answer: body, scope };
  }

  return null;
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

/**
 * Определяет, что фраза похожа на нераспознанную команду управления телефоном/экраном,
 * которую нельзя отправлять в маленькую локальную LLM (чтобы она не выдумывала инструкции).
 */
export function isUnmatchedPhoneControlCommand(text: string): boolean {
  const clean = normalizeAppQuery(text);
  if (!clean) return false;
  if (/^(?:что такое|кто такой|зачем|почему|как работает|расскажи про|объясни)\s+/.test(clean)) {
    return false;
  }
  const hasBrokenSwipe =
    /(?:про\s*лес|про\s*лис|пере\s*лес|пере\s*лис|прокрут|полиста|свайп)/.test(clean);
  if (hasBrokenSwipe) return true;

  const hasControlVerb =
    /(?:^|\s)(?:откр(?:ой|ыть|ыл)|запуст(?:и|ить|ил)|закр(?:ой|ыть|ыл)|сверн(?:и|уть|ул)|нажм(?:и|ать)|кликн(?:и|уть)|тапн(?:и|уть)|листа(?:й|ть)|перелист|перелис|пролист|пролис|пролес|перелес)(?:\s|$)/.test(clean);
  const hasTargetNoun =
    /(?:тикток|тик ток|тик-ток|tiktok|ютуб|ютюб|youtube|телеграм|telegram|ватсап|whatsapp|страниц|лент|видео|ролик|экран|приложен|программ|вкладк|меню)/.test(clean);
  return hasControlVerb && hasTargetNoun;
}

export function parseOpenOwnChatCommand(text: string): boolean {
  const clean = normalizeAppQuery(text)
    .replace(/^(?:алекс\s+|пожалуйста\s+|эй\s+)+/i, '')
    .trim();
  if (!clean) return false;
  return (
    clean === 'свой чат' ||
    clean === 'мой чат' ||
    clean === 'чат' ||
    clean === 'чаты' ||
    clean === 'переписка' ||
    clean === 'сообщения по вай фаю' ||
    clean === 'сообщения по вайфаю' ||
    clean === 'сообщения по wifi' ||
    clean === 'чат помощника' ||
    /^(?:откр(?:ой|ыть)|покаж(?:и|ать)|зайди\s+в|перейди\s+в|включ(?:и|ить))\s+(?:мой\s+|свой\s+|наш\s+)?(?:чат[а-я]*|переписк[а-я]*|сообщения(?:\s+и\s+звонки)?(?:\s+по\s+(?:wi-?fi|вай\s*фа[а-я]*))?|окно\s+чата)$/.test(
      clean
    )
  );
}

export function parseReadChatCommand(text: string): boolean {
  const clean = normalizeAppQuery(text)
    .replace(/^(?:алекс\s+|пожалуйста\s+|эй\s+)+/i, '')
    .trim();
  if (!clean) return false;
  return (
    /^(?:проч(?:ти|итай|итать)|озвуч(?:ь|ить)|зачита(?:й|ть)|скаж(?:и|ать))\s+(?:мой\s+|свой\s+|последн(?:ее|ие)\s+|входящ(?:ее|ие)\s+|нов(?:ое|ые)\s+)?(?:чат[а-я]*|сообщени[а-я]*|переписк[а-я]*)(?:\s+от\s+[а-яa-z0-9_-]+)?$/.test(
      clean
    ) ||
    clean === 'что мне написали' ||
    clean === 'есть входящие сообщения' ||
    clean === 'какие сообщения пришли'
  );
}

export function parseSosCommand(text: string): {
  initialText: string;
} | null {
  const clean = text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/^(?:алекс|эй\s+алекс|пожалуйста|слушай|срочно)\s*[,.:!?\-]?\s*/i, '')
    .trim();
  if (!clean) return null;

  const patterns = [
    /^(?:команда\s+|сигнал\s+|тревога\s+|кнопка\s+|режим\s+|отправ[а-я]*\s+|переда[а-я]*\s+|вызов\s+)?(?:sos|сос|s\.o\.s\.?)(?=$|[\s,.:!\-—?])[\s,.:!\-—]*(.*)$/i,
    /^(?:срочно\s+)?(?:мне\s+(?:очень\s+)?плохо|помогите|нужна\s+помощь|вызови\s+помощь|позови\s+на\s+помощь)(?=$|[\s,.:!\-—?])[\s,.:!\-—]*(.*)$/i,
  ];
  for (const re of patterns) {
    const match = clean.match(re);
    if (!match) continue;
    let tail = (match[1] ?? '').trim();
    tail = tail
      .replace(/^(?:переда[а-я]*|скаж[а-я]*|сообщ[а-я]*|отправ[а-я]*)[\s,.:!\-—]+/i, '')
      .replace(/^(?:что|чтобы)[\s,.:!\-—]+/i, '')
      .replace(/[,.;\s]+$/, '')
      .trim();
    if (!tail && /мне\s+(?:очень\s+)?плохо/.test(clean)) {
      tail = 'Мне плохо, срочно нужна помощь';
    } else if (!tail && /помогите|нужна\s+помощь|вызови\s+помощь|позови\s+на\s+помощь/.test(clean)) {
      tail = 'Срочно нужна помощь';
    }
    return {
      initialText: tail ? tail.charAt(0).toUpperCase() + tail.slice(1) : 'Тревога! Нужна помощь',
    };
  }
  return null;
}





