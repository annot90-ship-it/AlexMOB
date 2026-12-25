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

function isAnswerRelated(answer: string): boolean {
  const response = answer.trim();
  const systemGarbage = /<\\|(?:im_start|im_end|endoftext|fim_suffix|fim_prefix|fim_middle)\\|>/i;
  return response.length > 0
    && response.length <= 900
    && /[а-яё]/i.test(response)
    && !systemGarbage.test(response);
}

function getNativeLlmBridge(): NativeLlmBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { AlexNativeLLM?: NativeLlmBridge }).AlexNativeLLM;
  return bridge && typeof bridge.generate === 'function' ? bridge : null;
}

export type LocalReplyResult =
  | { status: 'success'; text: string }
  | { status: 'not_available' | 'timeout' | 'filtered' | 'error'; message?: string };

export function generateLocalReply(input: LocalReplyInput): Promise<LocalReplyResult> {
  const bridge = getNativeLlmBridge();
  if (!bridge) return Promise.resolve({ status: 'not_available' });
  try {
    if (typeof bridge.isModelAvailable === 'function' && !bridge.isModelAvailable()) {
      return Promise.resolve({ status: 'not_available' });
    }
  } catch {
    return Promise.resolve({ status: 'error' });
  }

  const requestId = `alex-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const systemPrompt = [
    `Ты — русскоязычный офлайн-помощник «${input.assistantName.trim() || 'Алекс'}». Отвечай кратко и строго по текущему вопросу, не меняй тему.`,
    'Для коротких продолжений учитывай последние две реплики диалога. Факты RAG используй только если они прямо относятся к вопросу.',
    'Не выдумывай факты, настройки, разрешения или состояние телефона. Неизвестное обозначай как предположение; если данных недостаточно, задай один короткий уточняющий вопрос.',
    'При описании ошибки назови вероятную причину и конкретные шаги проверки. Предупреждай перед удалением данных или сбросом настроек.',
    'Не утверждай, что выполнил действие на телефоне: команды выполняются отдельными обработчиками. Не добавляй несвязанные приложения, риски или инструкции по загрузке.',
    ...(input.ragContext.length
      ? [`Релевантные факты из памяти/библиотеки (используй только по теме):\\n${input.ragContext.map((item) => `Вопрос: ${item.query}\\nОтвет: ${item.answer}\\nИсточник: ${item.scope === 'private' ? 'личная память' : 'общая библиотека'}`).join('\\n\\n')}`]
      : []),
  ].join('\\n\\n');

  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: LocalReplyResult) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('alex-llm-result', onResult);
      window.clearTimeout(timeout);
      resolve(value);
    };
    const onResult = (event: Event) => {
      const detail = (event as CustomEvent<{ requestId: string; text?: string; error?: string | null }>).detail;
      if (!detail || detail.requestId !== requestId) return;
      const answer = detail.text?.trim() || '';
      if (detail.error) finish({ status: 'error', message: detail.error });
      else if (!answer) finish({ status: 'error', message: 'Qwen не вернула текст ответа.' });
      else if (!isAnswerRelated(answer)) finish({ status: 'filtered' });
      else finish({ status: 'success', text: answer });
    };
    const timeout = window.setTimeout(() => finish({ status: 'timeout' }), 35000);
    window.addEventListener('alex-llm-result', onResult);
    try {
      const started = bridge.generate(
        input.prompt,
        systemPrompt,
        JSON.stringify(input.history.slice(-2)),
        requestId
      );
      if (!started) finish({ status: 'error', message: 'Нативный движок не принял запрос.' });
    } catch {
      finish({ status: 'error' });
    }
  });
}
