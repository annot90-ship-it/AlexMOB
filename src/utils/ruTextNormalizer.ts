/**
 * Подготовка русского текста к естественному произношению (для Silero TTS и системного синтезатора).
 * Переводит время, проценты, температуру, базовые сокращения и числа 0–9999 в слова.
 */

const ONES_M = [
  '',
  'один',
  'два',
  'три',
  'четыре',
  'пять',
  'шесть',
  'семь',
  'восемь',
  'девять',
];

const ONES_F = [
  '',
  'одна',
  'две',
  'три',
  'четыре',
  'пять',
  'шесть',
  'семь',
  'восемь',
  'девять',
];

const TEENS = [
  'десять',
  'одиннадцать',
  'двенадцать',
  'тринадцать',
  'четырнадцать',
  'пятнадцать',
  'шестнадцать',
  'семнадцать',
  'восемнадцать',
  'девятнадцать',
];

const TENS = [
  '',
  '',
  'двадцать',
  'тридцать',
  'сорок',
  'пятьдесят',
  'шестьдесят',
  'семьдесят',
  'восемьдесят',
  'девяносто',
];

const HUNDREDS = [
  '',
  'сто',
  'двести',
  'триста',
  'четыреста',
  'пятьсот',
  'шестьсот',
  'семьсот',
  'восемьсот',
  'девятьсот',
];

function pluralRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(n) % 100;
  const last = abs % 10;
  if (abs > 10 && abs < 20) return many;
  if (last === 1) return one;
  if (last >= 2 && last <= 4) return few;
  return many;
}

export function numberToRussianWords(
  num: number,
  feminine = false
): string {
  if (!Number.isFinite(num)) return '';
  if (num < 0) return `минус ${numberToRussianWords(-num, feminine)}`;
  const n = Math.floor(num);
  if (n === 0) return 'ноль';
  if (n > 999999) return String(n);

  const parts: string[] = [];
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;

  if (thousands > 0) {
    parts.push(numberToRussianWords(thousands, true));
    parts.push(pluralRu(thousands, 'тысяча', 'тысячи', 'тысяч'));
  }

  const h = Math.floor(rest / 100);
  const t = Math.floor((rest % 100) / 10);
  const o = rest % 10;

  if (h > 0) parts.push(HUNDREDS[h]);
  if (t === 1) {
    parts.push(TEENS[o]);
  } else {
    if (t > 1) parts.push(TENS[t]);
    if (o > 0) parts.push((feminine ? ONES_F : ONES_M)[o]);
  }

  return parts.filter(Boolean).join(' ');
}

export function normalizeRussianForTTS(input: string): string {
  let text = input.trim();
  if (!text) return '';

  // Убираем лишние символы разметки, которые синтезаторы читают вслух
  text = text.replace(/[*_`~#]+/g, '');
  text = text.replace(/\s+/g, ' ');

  // Время вида 20:45 -> двадцать часов сорок пять минут
  text = text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g, (_m, hh, mm) => {
    const hNum = Number(hh);
    const mNum = Number(mm);
    const hWord = `${numberToRussianWords(hNum)} ${pluralRu(hNum, 'час', 'часа', 'часов')}`;
    if (mNum === 0) return `${hWord} ровно`;
    const mWord = `${numberToRussianWords(mNum, true)} ${pluralRu(mNum, 'минута', 'минуты', 'минут')}`;
    return `${hWord} ${mWord}`;
  });

  // Температура вида +5°C или -3°
  text = text.replace(/([+-]?\d{1,3})\s*°\s*[CСсc]?/g, (_m, raw) => {
    const val = Number(raw);
    const prefix = raw.startsWith('+') ? 'плюс ' : '';
    const numWord = numberToRussianWords(val);
    return `${prefix}${numWord} ${pluralRu(val, 'градус', 'градуса', 'градусов')}`;
  });

  // Проценты 65% -> шестьдесят пять процентов
  text = text.replace(/(\d{1,4})\s*%/g, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val)} ${pluralRu(val, 'процент', 'процента', 'процентов')}`;
  });

  // Частые сокращения рядом с числами
  text = text.replace(/(\d+)\s*(мин\.?)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val, true)} ${pluralRu(val, 'минута', 'минуты', 'минут')}`;
  });
  text = text.replace(/(\d+)\s*(м\.?)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val)} ${pluralRu(val, 'метр', 'метра', 'метров')}`;
  });
  text = text.replace(/(\d+)\s*(сек\.?|с\.)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val, true)} ${pluralRu(val, 'секунда', 'секунды', 'секунд')}`;
  });
  text = text.replace(/(\d+)\s*(ч\.?)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val)} ${pluralRu(val, 'час', 'часа', 'часов')}`;
  });
  text = text.replace(/(\d+)\s*(км\.?)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val)} ${pluralRu(val, 'километр', 'километра', 'километров')}`;
  });
  text = text.replace(/(\d+)\s*(руб\.?|₽)(?=\s|$|[,.!?])/gi, (_m, raw) => {
    const val = Number(raw);
    return `${numberToRussianWords(val)} ${pluralRu(val, 'рубль', 'рубля', 'рублей')}`;
  });

  // Оставшиеся отдельные целые числа до 999999
  text = text.replace(/\b\d{1,6}\b/g, (raw) => numberToRussianWords(Number(raw)));

  // Знакомые аббревиатуры
  text = text.replace(/\bWi-Fi\b/gi, 'вай фай');
  text = text.replace(/\bBluetooth\b/gi, 'блютуз');
  text = text.replace(/\bVPN\b/gi, 'вэ пэ эн');
  text = text.replace(/\bAPK\b/gi, 'а пэ ка');

  return text.trim();
}
