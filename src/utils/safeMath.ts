/**
 * Безопасный разбор арифметических выражений без eval() и Function().
 * Поддерживает +, -, *, /, скобки, десятичные точки/запятые и русские слова.
 */

export function normalizeRussianMath(input: string): string {
  const lower = input.toLowerCase();
  if (/\b\d{1,2}:\d{2}\b/.test(lower)) return '';
  return lower
    .replace(/,/g, '.')
    .replace(/плюс|прибавь/g, '+')
    .replace(/минус|отними|вычти/g, '-')
    .replace(/умножить на|умножь на|умножить|умножь|(?<=[\d\s])х(?=\s*\d)|×/g, '*')
    .replace(/разделить на|поделить на|раздели на|разделить|поделить|÷/g, '/')
    .replace(/сколько будет|посчитай|вычисли|равно/g, ' ')
    .replace(/[^0-9.+\-*/() ]/g, ' ')
    .replace(/\s+/g, '')
    .trim();
}

export function evaluateSafeExpression(rawExpression: string): number | null {
  const expr = normalizeRussianMath(rawExpression);
  if (!expr) return null;

  let index = 0;

  function parseExpression(): number {
    let left = parseTerm();
    while (index < expr.length && (expr[index] === '+' || expr[index] === '-')) {
      const op = expr[index++];
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parseFactor();
    while (index < expr.length && (expr[index] === '*' || expr[index] === '/')) {
      const op = expr[index++];
      const right = parseFactor();
      if (op === '/' && right === 0) {
        throw new Error('Деление на ноль');
      }
      left = op === '*' ? left * right : left / right;
    }
    return left;
  }

  function parseFactor(): number {
    if (expr[index] === '+') {
      index++;
      return parseFactor();
    }
    if (expr[index] === '-') {
      index++;
      return -parseFactor();
    }
    if (expr[index] === '(') {
      index++;
      const value = parseExpression();
      if (expr[index] !== ')') {
        throw new Error('Незакрытая скобка');
      }
      index++;
      return value;
    }

    const start = index;
    while (index < expr.length && ((expr[index] >= '0' && expr[index] <= '9') || expr[index] === '.')) {
      index++;
    }
    if (start === index) {
      throw new Error('Ожидалось число');
    }
    const num = Number(expr.slice(start, index));
    if (!Number.isFinite(num)) {
      throw new Error('Некорректное число');
    }
    return num;
  }

  try {
    const result = parseExpression();
    if (index !== expr.length || !Number.isFinite(result)) {
      return null;
    }
    return Math.round(result * 10000) / 10000;
  } catch {
    return null;
  }
}
