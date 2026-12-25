import type { KnowledgeScope } from '../types';

interface NativeLlmBridge {
  isModelAvailable?: () => boolean;
  generate: (prompt: string, systemPrompt: string, historyJson: string, requestId: string) => boolean;
  unloadModel?: () => void;
}

export function unloadLocalModel(): boolean {
  if (typeof window === 'undefined') return false;
  const bridge = (window as unknown as { AlexNativeLLM?: NativeLlmBridge }).AlexNativeLLM;
  if (!bridge || typeof bridge.unloadModel !== 'function') return false;
  try {
    bridge.unloadModel();
    return true;
  } catch {
    return false;
  }
}

interface LocalReplyInput {
  prompt: string;
  assistantName: string;
  ragContext: Array<{ query: string; answer: string; scope: KnowledgeScope }>;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
}

function isAnswerRelated(prompt: string, answer: string): boolean {
  const question = prompt.toLowerCase().replace(/ё/g, 'е');
  const response = answer.toLowerCase().replace(/ё/g, 'е');
  if (answer.length > 900 || !/[а-я]/i.test(answer)) return false;

  const unrelatedTopics = [
    { answer: /опасност|угроз|риск/, question: /опасност|угроз|риск/ },
    { answer: /скача|загруз|установ/, question: /скача|загруз|установ|файл|приложен/ },
    { answer: /тикток|tiktok|ютуб|youtube|телеграм|telegram|ватсап|whatsapp/, question: /тикток|tiktok|ютуб|youtube|телеграм|telegram|ватсап|whatsapp/ },
  ];
  return unrelatedTopics.every((topic) => !topic.answer.test(response) || topic.question.test(question));
}

function getNativeLlmBridge(): NativeLlmBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeLLM?: NativeLlmBridge }).AlexNativeLLM;
  if (!bridge || typeof bridge.generate !== 'function') return null;
  try {
    if (typeof bridge.isModelAvailable === 'function' && !bridge.isModelAvailable()) return null;
  } catch {
    return null;
  }
  return bridge;
}

export function generateLocalReply(input: LocalReplyInput): Promise<string | null> {
  const bridge = getNativeLlmBridge();
  if (!bridge) return Promise.resolve(null);

  const requestId = `alex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const systemPrompt = [
    `Ты — русскоязычный офлайн-помощник «${input.assistantName.trim() || 'Алекс'}».`,
    'Отвечай по-русски, кратко, понятно и строго по текущему вопросу.',
    'Не меняй тему и не продолжай старый разговор, если пользователь явно не ссылается на него.',
    'Если текущая реплика короткая или содержит слова «это», «там», «туда», «почему» или «а дальше», сначала учитывай последние реплики диалога и подходящий контекст памяти; не заставляй пользователя повторять уже сказанное.',
    'Не упоминай приложения, опасности, загрузки и посторонние темы, если пользователь о них не спрашивал.',
    'Если запрос непонятен или точных сведений нет, честно скажи об этом и задай один короткий уточняющий вопрос. Не выдумывай.',
    'Если пользователь описывает ошибку или сбой, сначала кратко назови вероятную причину, затем дай конкретные пошаговые действия для проверки и исправления.',
    'Отделяй подтверждённые факты от предположений: неизвестную причину обозначай как возможную, а не как установленную.',
    'Не выдумывай названия настроек, разрешения или состояние телефона; предупреждай перед действиями, которые могут удалить данные или сбросить настройки.',
    'Не утверждай, что выполнил действие на устройстве. Команды устройства выполняются отдельно детерминированными обработчиками.',
    'Используй факты из контекста памяти только если они прямо относятся к текущему вопросу. Не выдумывай факты.',
    input.ragContext.length
      ? `Факты из личной памяти или общей библиотеки знаний:\n${input.ragContext.map((item) => `Вопрос: ${item.query}\nОтвет: ${item.answer}\nИсточник: ${item.scope === 'private' ? 'личная память' : 'общая библиотека'}`).join('\n\n')}`
      : 'Подходящих фактов в локальной библиотеке не найдено.',
  ].join('\n\n');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('alex-llm-result', onResult);
      window.clearTimeout(timeout);
      resolve(value);
    };
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId: string; text?: string; error?: string | null }>).detail;
      if (!detail || detail.requestId !== requestId) return;
      const answer = detail.text?.trim() || null;
      finish(detail.error || !answer || !isAnswerRelated(input.prompt, answer) ? null : answer);
    };
    const timeout = window.setTimeout(() => finish(null), 35000);
    window.addEventListener('alex-llm-result', onResult);
    try {
      const started = bridge.generate(
        input.prompt,
        systemPrompt,
        JSON.stringify(input.history.slice(-2)),
        requestId
      );
      if (!started) finish(null);
    } catch {
      finish(null);
    }
  });
}
