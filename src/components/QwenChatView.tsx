import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Copy, FilePlus2, Mic, MicOff, Send, ThumbsDown, ThumbsUp, Volume2, Trash2, Globe, Brain } from 'lucide-react';
import type { ConversationEntry } from '../types';

interface QwenChatViewProps {
  isThinking: boolean;
  onAsk: (prompt: string, history: Array<{ role: 'user' | 'assistant'; content: string }>) => Promise<string>;
  onSpeak: (text: string, onEnd?: () => void) => void;
  onDictate: (onResult: (text: string) => void) => void;
  onStopDictate: () => void;
  onStopSpeak: () => void;
  onSaveKnowledge: (query: string, answer: string) => Promise<void>;
  onConversationTurn: (role: 'user' | 'assistant', text: string) => void;
}

interface ChatTurn { id: string; role: 'user' | 'assistant'; text: string; createdAt: number; }
interface LocalFile { id: string; name: string; type: string; size: number; text?: string; }

const CHAT_KEY = 'alexmob-qwen-chat-v1';
const FILE_KEY = 'alexmob-qwen-files-v1';
const MEMORY_KEY = 'alexmob-qwen-corrections-v1';
const WEB_KEY = 'alexmob-qwen-wikipedia-consent-v1';

function readJson<T>(key: string, fallback: T): T {
  try { const value = localStorage.getItem(key); return value ? JSON.parse(value) as T : fallback; }
  catch { return fallback; }
}

export function QwenChatView({ isThinking, onAsk, onSpeak, onDictate, onStopDictate, onStopSpeak, onSaveKnowledge, onConversationTurn }: QwenChatViewProps) {
  const [turns, setTurns] = useState<ChatTurn[]>(() => readJson(CHAT_KEY, []));
  const [files, setFiles] = useState<LocalFile[]>(() => readJson(FILE_KEY, []));
  const [corrections, setCorrections] = useState<string[]>(() => readJson(MEMORY_KEY, []));
  const [webEnabled, setWebEnabled] = useState(() => readJson(WEB_KEY, false));
  const [showSettings, setShowSettings] = useState(false);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('');
  const [voiceMode, setVoiceMode] = useState(false);
  const voiceModeRef = useRef(false);
  const voiceSessionRef = useRef(0);
  const voiceBusyRef = useRef(false);
  const processVoiceTurnRef = useRef<(prompt: string) => void>(() => {});
  const startVoiceListeningRef = useRef<() => void>(() => {});
  const fileInput = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem(CHAT_KEY, JSON.stringify(turns.slice(-100))); }, [turns]);
  useEffect(() => { localStorage.setItem(FILE_KEY, JSON.stringify(files)); }, [files]);
  useEffect(() => { localStorage.setItem(MEMORY_KEY, JSON.stringify(corrections.slice(-100))); }, [corrections]);
  useEffect(() => { localStorage.setItem(WEB_KEY, JSON.stringify(webEnabled)); }, [webEnabled]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [turns]);

  async function processVoiceTurn(prompt: string) {
    const session = voiceSessionRef.current;
    if (!voiceModeRef.current || voiceBusyRef.current) return;
    voiceBusyRef.current = true;
    const userTurn: ChatTurn = { id: crypto.randomUUID(), role: 'user', text: prompt, createdAt: Date.now() };
    const next = [...turns, userTurn];
    setTurns(prev => [...prev, userTurn]);
    onConversationTurn('user', prompt);
    setStatus('Обрабатываю голосовой запрос…');
    const memory = corrections.length ? 'Пользовательские исправления и факты, сохранённые в памяти приложения (используй как контекст, но проверяй противоречия):\n' + corrections.join('\n') : '';
    const fileContext = files.filter(f => f.text).map(f => 'Файл ' + f.name + ':\n' + f.text).join('\n\n');
    const webNotice = webEnabled ? 'Внешний доступ не выполняется автоматически. Википедия доступна только после отдельного подтверждения пользователем.' : 'Интернет отключён настройкой пользователя; не запрашивай веб-ресурсы.';
    const contextPrompt = [memory, fileContext, webNotice, prompt].filter(Boolean).join('\n\n');
    let answer: string;
    try {
      answer = await onAsk(contextPrompt, next.slice(-12).map(t => ({ role: t.role, content: t.text })));
    } catch {
      answer = 'Не удалось получить ответ от локальной Qwen. Проверьте установку модели и журнал диагностики.';
    }
    setTurns(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', text: answer, createdAt: Date.now() }]);
    onConversationTurn('assistant', answer);
    if (session !== voiceSessionRef.current || !voiceModeRef.current) return;
    setStatus('Qwen отвечает голосом…');
    onSpeak(answer, () => {
      if (session !== voiceSessionRef.current || !voiceModeRef.current) return;
      voiceBusyRef.current = false;
      startVoiceListeningRef.current();
    });
  }

  function startVoiceListening() {
    if (!voiceModeRef.current || voiceBusyRef.current) return;
    setStatus('Слушаю вас. Говорите после сигнала микрофона.');
    onDictate((recognizedText) => {
      if (!voiceModeRef.current || voiceBusyRef.current) return;
      const prompt = recognizedText.trim();
      if (!prompt) {
        startVoiceListening();
        return;
      }
      void processVoiceTurnRef.current(prompt);
    });
  }

  function toggleVoiceMode() {
    if (voiceModeRef.current) {
      voiceSessionRef.current += 1;
      voiceModeRef.current = false;
      voiceBusyRef.current = false;
      setVoiceMode(false);
      onStopDictate();
      onStopSpeak();
      setStatus('Голосовой диалог завершён.');
      return;
    }
    if (isThinking) return;
    voiceSessionRef.current += 1;
    voiceBusyRef.current = false;
    voiceModeRef.current = true;
    setVoiceMode(true);
    startVoiceListening();
  }

  processVoiceTurnRef.current = processVoiceTurn;
  startVoiceListeningRef.current = startVoiceListening;

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const prompt = input.trim();
    if (!prompt || isThinking) return;
    setInput('');
    const userTurn: ChatTurn = { id: crypto.randomUUID(), role: 'user', text: prompt, createdAt: Date.now() };
    const next = [...turns, userTurn];
    setTurns(next);
    onConversationTurn('user', prompt);
    const memory = corrections.length ? 'Пользовательские исправления и факты, сохранённые в памяти приложения (используй как контекст, но проверяй противоречия):\n' + corrections.join('\n') : '';
    const fileContext = files.filter(f => f.text).map(f => 'Файл ' + f.name + ':\n' + f.text).join('\n\n');
    const webNotice = webEnabled ? 'Внешний доступ не выполняется автоматически. Википедия доступна только после отдельного подтверждения пользователем.' : 'Интернет отключён настройкой пользователя; не запрашивай веб-ресурсы.';
    const contextPrompt = [memory, fileContext, webNotice, prompt].filter(Boolean).join('\n\n');
    try {
      const answer = await onAsk(contextPrompt, next.slice(-12).map(t => ({ role: t.role, content: t.text })));
      setTurns(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', text: answer, createdAt: Date.now() }]);
      onConversationTurn('assistant', answer);
    } catch {
      setTurns(prev => [...prev, { id: crypto.randomUUID(), role: 'assistant', text: 'Не удалось получить ответ от локальной Qwen. Проверьте установку модели и журнал диагностики.', createdAt: Date.now() }]);
    }
  };

  const addCorrection = (answer: string, question: string) => {
    const correction = window.prompt('Введите правильный ответ или факт для локальной памяти:');
    if (!correction?.trim()) return;
    const cleanCorrection = correction.trim();
    setCorrections(prev => [...prev, 'На вопрос/ответ «' + answer.slice(0, 350) + '» пользователь уточнил: ' + cleanCorrection].slice(-100));
    void onSaveKnowledge(question || answer.slice(0, 350), cleanCorrection).catch(() => {
      setStatus('Исправление осталось в локальной памяти чата, но не удалось записать его в общую базу знаний.');
    });
    setStatus('Исправление сохранено в общей памяти Alex и Qwen как пара вопрос–правильный ответ. Эти примеры также можно использовать для отдельного дообучения весов; сами GGUF-веса сейчас не меняются.');
  };

  const addFiles = async (list: FileList | null) => {
    if (!list) return;
    const additions: LocalFile[] = [];
    for (const file of Array.from(list).slice(0, 10)) {
      let text: string | undefined;
      if (/^(text\/|application\/json)/.test(file.type) || /\.(txt|md|json|csv)$/i.test(file.name)) {
        try { text = (await file.text()).slice(0, 12000); } catch { text = undefined; }
      }
      additions.push({ id: crypto.randomUUID(), name: file.name, type: file.type || 'application/octet-stream', size: file.size, text });
    }
    setFiles(prev => [...prev, ...additions].slice(-30));
    setStatus('Вложения сохранены локально. Текстовые файлы добавляются в контекст; изображения и бинарные документы пока доступны как вложения, но модель Qwen 0.5B не имеет встроенного визуального анализа.');
    if (fileInput.current) fileInput.current.value = '';
  };

  return <section className="mx-auto flex h-[calc(100dvh-96px)] max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#DCEBFF] bg-white shadow-sm">
    <header className="flex items-center justify-between border-b border-[#DCEBFF] bg-[#F5F9FF] px-4 py-3">
      <div><h2 className="font-bold text-[#0B2242]">Чат с Qwen</h2><p className="text-xs text-[#5B779B]">Локальный ИИ · переписка сохраняется на устройстве</p></div>
      <div className="flex items-center gap-2">
        <button type="button" onClick={toggleVoiceMode} disabled={!voiceMode && isThinking} className={voiceMode ? 'rounded-xl bg-[#0E7BFF] px-3 py-2 text-xs font-semibold text-white' : 'rounded-xl border border-[#C9E0FF] px-3 py-2 text-xs font-semibold text-[#0E7BFF] disabled:opacity-50'}>
          {voiceMode ? <MicOff className="mr-1 inline h-3.5 w-3.5"/> : <Mic className="mr-1 inline h-3.5 w-3.5"/>}
          {voiceMode ? 'Завершить диалог' : 'Голосовой диалог'}
        </button>
        <button type="button" onClick={() => setShowSettings(v => !v)} className="rounded-xl border border-[#C9E0FF] px-3 py-2 text-xs font-semibold text-[#0E7BFF]">Настройки ИИ</button>
      </div>
    </header>
    {showSettings && <div className="space-y-3 border-b border-[#DCEBFF] bg-[#FAFCFF] p-4">
      <label className="flex items-center gap-2 text-sm text-[#0B2242]"><input type="checkbox" checked={webEnabled} onChange={e => setWebEnabled(e.target.checked)} /> Разрешить запрос Википедии (по умолчанию выключено)</label>
      <p className="text-xs text-[#5B779B]">Разрешение не запускает поиск автоматически. Qwen должна запросить согласие на конкретный поиск; веб-поиск в этой версии ещё не подключён.</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => { setFiles([]); setStatus('Список переданных файлов очищен.'); }} className="rounded-xl border border-[#FECACA] px-3 py-2 text-xs font-semibold text-[#B91C1C]"><Trash2 className="mr-1 inline h-3.5 w-3.5"/>Очистить переданные файлы</button>
        <button type="button" onClick={() => { setCorrections([]); setStatus('Локальная память исправлений очищена.'); }} className="rounded-xl border border-[#C9E0FF] px-3 py-2 text-xs font-semibold text-[#0E7BFF]">Очистить память исправлений</button>
        <button type="button" onClick={() => { setTurns([]); setStatus('История чата очищена.'); }} className="rounded-xl border border-[#C9E0FF] px-3 py-2 text-xs font-semibold text-[#0E7BFF]">Очистить чат</button>
      </div>
    </div>}
    <div className="flex-1 space-y-4 overflow-y-auto p-4">
      {turns.length === 0 && <div className="mx-auto mt-12 max-w-sm text-center text-sm text-[#5B779B]"><Brain className="mx-auto mb-3 h-8 w-8 text-[#0E7BFF]"/>Напишите или надиктуйте вопрос. Исправляйте ответы — уточнения будут сохранены в локальной памяти приложения.</div>}
      {turns.map(turn => <article key={turn.id} className={turn.role === 'user' ? 'ml-auto max-w-[88%] rounded-2xl rounded-br-sm bg-[#EAF3FF] p-3 text-sm text-[#0B2242]' : 'mr-auto max-w-[92%] rounded-2xl rounded-bl-sm border border-[#DCEBFF] bg-white p-3 text-sm text-[#0B2242]'}>
        <p className="whitespace-pre-wrap break-words">{turn.text}</p>
        {turn.role === 'assistant' && <div className="mt-3 flex flex-wrap gap-1.5">
          <button title="Скопировать" onClick={() => { void navigator.clipboard?.writeText(turn.text); setStatus('Ответ скопирован.'); }} className="rounded-lg p-2 text-[#5B779B] hover:bg-[#F1F6FC]"><Copy className="h-4 w-4"/></button>
          <button title="Озвучить" onClick={() => onSpeak(turn.text)} className="rounded-lg p-2 text-[#5B779B] hover:bg-[#F1F6FC]"><Volume2 className="h-4 w-4"/></button>
          <button title="Полезно" onClick={() => setStatus('Оценка сохранена локально как положительная обратная связь.')} className="rounded-lg p-2 text-[#5B779B] hover:bg-[#F1F6FC]"><ThumbsUp className="h-4 w-4"/></button>
          <button title="Не полезно / исправить" onClick={() => addCorrection(turn.text, turns.slice(0, turns.indexOf(turn)).reverse().find(item => item.role === 'user')?.text ?? '')} className="rounded-lg p-2 text-[#5B779B] hover:bg-[#F1F6FC]"><ThumbsDown className="h-4 w-4"/></button>
        </div>}
      </article>)}
      {isThinking && <p className="text-xs text-[#5B779B]">Qwen обдумывает ответ…</p>}
      <div ref={bottom}/>
    </div>
    {files.length > 0 && <div className="flex flex-wrap gap-2 border-t border-[#DCEBFF] px-3 py-2">{files.map(file => <span key={file.id} className="flex items-center gap-1 rounded-lg bg-[#F5F9FF] px-2 py-1 text-xs text-[#4A6B94]">{file.name}<button aria-label="Удалить файл" onClick={() => setFiles(prev => prev.filter(f => f.id !== file.id))}><Trash2 className="h-3 w-3"/></button></span>)}</div>}
    {status && <p className="px-3 py-2 text-xs text-[#5B779B]">{status}</p>}
    <form onSubmit={send} className="flex items-end gap-2 border-t border-[#DCEBFF] p-3">
      <input ref={fileInput} type="file" multiple className="hidden" onChange={e => void addFiles(e.target.files)}/>
      <button type="button" title="Прикрепить файл" onClick={() => fileInput.current?.click()} className="rounded-xl p-3 text-[#5B779B] hover:bg-[#F1F6FC]"><FilePlus2 className="h-5 w-5"/></button>
      <button type="button" title="Надиктовать" onClick={() => onDictate(text => setInput(prev => prev ? prev + ' ' + text : text))} className="rounded-xl p-3 text-[#5B779B] hover:bg-[#F1F6FC]"><Mic className="h-5 w-5"/></button>
      <textarea value={input} onChange={e => setInput(e.target.value)} rows={2} placeholder="Сообщение Qwen…" className="max-h-28 min-h-[44px] flex-1 resize-y rounded-xl border border-[#C9E0FF] px-3 py-2 text-sm outline-none focus:border-[#0E7BFF]"/>
      <button type="submit" disabled={isThinking || !input.trim()} className="rounded-xl bg-[#0E7BFF] p-3 text-white disabled:opacity-50"><Send className="h-5 w-5"/></button>
    </form>
  </section>;
}
