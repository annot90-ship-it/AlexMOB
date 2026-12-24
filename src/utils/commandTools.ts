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
    /(?:таймер|напомни|поставь таймер)\s*(?:на|через)?\s*(\d+)\s*(секунд\w*|сек|с\b|минут\w*|мин|м\b|час\w*|ч\b)?(.*)$/i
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
    if (checks.some((name) => lower.includes(name))) {
      return device;
    }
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
