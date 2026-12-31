import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BookOpen, FilePlus2, MessageSquarePlus, Mic, Send, Trash2 } from 'lucide-react';
import { generateLocalReply } from '../utils/nativeLlm';

type AiMessage = { id: string; role: 'user' | 'assistant'; text: string; createdAt: number };
type AiThread = { id: string; title: string; messages: AiMessage[]; updatedAt: number };
const STORAGE_KEY = 'alexmob-ai-chat-threads-v1';

function loadThreads(): AiThread[] {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function AiChatView({ assistantName, onSpeakText }: { assistantName: string; onSpeakText: (text: string) => void }) {
  const [threads, setThreads] = useState<AiThread[]>(loadThreads);
  const [activeId, setActiveId] = useState<string | null>(() => loadThreads()[0]?.id ?? null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [fileText, setFileText] = useState('');
  const [wikiQuery, setWikiQuery] = useState('');
  const [wikiContext, setWikiContext] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const activeThread = threads.find((thread) => thread.id === activeId) ?? null;

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(threads)); } catch { setNotice('Не удалось сохранить историю: возможно, закончилось место.'); }
  }, [threads]);

  const createThread = () => {
    const thread: AiThread = { id: crypto.randomUUID(), title: 'Новый чат', messages: [], updatedAt: Date.now() };
    setThreads((prev) => [thread, ...prev]);
    setActiveId(thread.id);
    setDraft('');
    setFileText('');
  };

  const send = async () => {
    const text = [draft.trim(), fileText.trim() ? 'Содержимое прикреплённого файла:\n' + fileText.trim() : '', wikiContext.trim() ? 'Справка из русской Википедии (проверяй её и учитывай как источник):\n' + wikiContext.trim() : ''].filter(Boolean).join('\n\n');
    if (!text || busy) return;
    let thread = activeThread;
    if (!thread) {
      thread = { id: crypto.randomUUID(), title: text.slice(0, 42) || 'Новый чат', messages: [], updatedAt: Date.now() };
      setActiveId(thread.id);
    }
    const userMessage: AiMessage = { id: crypto.randomUUID(), role: 'user', text, createdAt: Date.now() };
    const updated = [...thread.messages, userMessage];
    const title = thread.messages.length ? thread.title : draft.trim().slice(0, 42) || 'Чат с файлом';
    setThreads((prev) => [{ ...thread!, title, messages: updated, updatedAt: Date.now() }, ...prev.filter((item) => item.id !== thread!.id)]);
    setDraft('');
    setFileText('');
    setBusy(true);
    setNotice('');
    const result = await generateLocalReply({
      prompt: text,
      assistantName,
      ragContext: [],
      history: updated.slice(-12).map((message) => ({ role: message.role, content: message.text })),
      thinkingSeconds: 35,
      cpuThreads: 3,
      maxTokens: 240,
    });
    const answer = result.status === 'success' ? result.text : result.status === 'not_available' ? 'Локальная модель Qwen пока недоступна. Проверьте, что модель установлена и загружена.' : result.message || 'Не удалось получить ответ от модели.';
    const assistantMessage: AiMessage = { id: crypto.randomUUID(), role: 'assistant', text: answer, createdAt: Date.now() };
    setThreads((prev) => prev.map((item) => item.id === thread!.id ? { ...item, messages: [...item.messages, assistantMessage], updatedAt: Date.now() } : item));
    setBusy(false);
  };

  const pickFile = async (file?: File) => {
    if (!file) return;
    if (file.size > 1_000_000) { setNotice('Для первой версии чат принимает текстовые файлы до 1 МБ.'); return; }
    if (!/\.(txt|md|json|csv|log)$/i.test(file.name) && !file.type.startsWith('text/')) {
      setNotice('Пока доступны текстовые файлы: TXT, MD, JSON, CSV, LOG.');
      return;
    }
    try { setFileText(await file.text()); setNotice('Файл прочитан. Его текст будет передан локальной модели вместе с сообщением.'); }
    catch { setNotice('Не удалось прочитать файл.'); }
  };

  const lookupWikipedia = async () => {
    const query = (wikiQuery.trim() || draft.trim()).trim();
    if (!query) { setNotice('Введите термин или вопрос для поиска в Википедии.'); return; }
    setNotice('Ищу в русской Википедии…');
    try {
      const searchUrl = 'https://ru.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(query) + '&srlimit=1&format=json&origin=*';
      const searchResponse = await fetch(searchUrl);
      if (!searchResponse.ok) throw new Error('search');
      const searchData = await searchResponse.json();
      const title = searchData.query?.search?.[0]?.title;
      if (!title) { setNotice('В русской Википедии ничего не найдено.'); return; }
      const summaryResponse = await fetch('https://ru.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(title.replaceAll(' ', '_')));
      if (!summaryResponse.ok) throw new Error('summary');
      const summaryData = await summaryResponse.json();
      const extract = String(summaryData.extract || '').trim();
      if (!extract) { setNotice('Статья найдена, но краткое описание недоступно.'); return; }
      setWikiContext('Статья: ' + title + '\n' + extract);
      setNotice('Справка загружена из русской Википедии и будет передана модели с сообщением.');
    } catch {
      setNotice('Не удалось подключиться к Википедии. Проверьте интернет и доступ WebView.');
    }
  };

  const startVoice = () => {
    const SpeechRecognition = (window as unknown as { SpeechRecognition?: new () => any; webkitSpeechRecognition?: new () => any }).SpeechRecognition
      || (window as unknown as { webkitSpeechRecognition?: new () => any }).webkitSpeechRecognition;
    if (!SpeechRecognition) { setNotice('Системное распознавание речи в этом WebView недоступно.'); return; }
    const recognition = new SpeechRecognition();
    recognition.lang = 'ru-RU';
    recognition.interimResults = false;
    recognition.onresult = (event: any) => setDraft((prev) => [prev, event.results?.[0]?.[0]?.transcript ?? ''].filter(Boolean).join(' '));
    recognition.onerror = () => setNotice('Не удалось распознать речь.');
    recognition.start();
    setNotice('Слушаю. После распознавания нажмите отправку.');
  };

  return <div className="flex min-h-[calc(100dvh-72px)] flex-col bg-white text-[#0B2242] lg:min-h-[70vh] lg:rounded-3xl lg:border lg:border-[#DCEBFF]">
    <div className="flex items-center gap-2 border-b border-[#DCEBFF] p-3">
      {activeThread ? <button className="rounded-xl p-2" onClick={() => setActiveId(null)} aria-label="К списку чатов"><ArrowLeft /></button> : null}
      <div className="min-w-0 flex-1 font-semibold">{activeThread?.title ?? 'ИИ-чат'}</div>
      <button className="rounded-xl p-2 text-blue-600" onClick={createThread} aria-label="Новый чат"><MessageSquarePlus /></button>
    </div>
    {!activeThread ? <div className="flex-1 overflow-y-auto p-3">
      <button className="mb-3 flex w-full items-center gap-3 rounded-2xl border border-dashed border-blue-300 p-4 text-blue-700" onClick={createThread}><MessageSquarePlus /> Начать новый чат</button>
      {threads.map((thread) => <div key={thread.id} className="mb-2 flex items-center gap-2 rounded-xl border border-slate-200 p-3">
        <button className="min-w-0 flex-1 text-left" onClick={() => setActiveId(thread.id)}><div className="truncate font-medium">{thread.title}</div><div className="truncate text-xs text-slate-500">{thread.messages.at(-1)?.text ?? 'Пустой диалог'}</div></button>
        <button className="p-2 text-slate-500" aria-label="Удалить чат" onClick={() => setThreads((prev) => prev.filter((item) => item.id !== thread.id))}><Trash2 size={18} /></button>
      </div>)}
    </div> : <div className="flex-1 space-y-3 overflow-y-auto p-3">
      {activeThread.messages.map((message) => <div key={message.id} className={message.role === 'user' ? 'ml-auto max-w-[88%] rounded-2xl bg-blue-600 p-3 text-white' : 'mr-auto max-w-[92%] whitespace-pre-wrap rounded-2xl bg-slate-100 p-3'}>{message.text}{message.role === 'assistant' && <div className="mt-2 flex gap-3 text-xs"><button className="text-blue-600" onClick={() => onSpeakText(message.text)}>Озвучить</button><button className="text-blue-600" onClick={() => setDraft('Исправление к ответу: «' + message.text.slice(0, 500) + '»\nПравильный ответ: ')}>Исправить ответ</button></div>}</div>)}
      {busy && <div className="rounded-xl bg-slate-100 p-3 text-sm">Qwen формирует ответ…</div>}
    </div>}
    {activeThread && <div className="border-t border-[#DCEBFF] p-3">
      {fileText && <div className="mb-2 rounded-lg bg-slate-100 p-2 text-xs">Текст файла добавлен ({fileText.length} символов) <button onClick={() => setFileText('')}>Убрать</button></div>}
      {wikiContext && <div className="mb-2 rounded-lg bg-slate-100 p-2 text-xs">Справка Википедии добавлена <button onClick={() => setWikiContext('')}>Убрать</button></div>}
      {notice && <div className="mb-2 text-xs text-slate-500">{notice}</div>}
      <div className="mb-2 flex gap-2"><input className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2 text-xs" placeholder="Термин для русской Википедии (или поиск по сообщению)" value={wikiQuery} onChange={(event) => setWikiQuery(event.target.value)} /><button className="rounded-xl border border-slate-300 px-3 text-xs" onClick={() => void lookupWikipedia()}>Найти</button></div>
      <div className="flex items-end gap-2">
        <button className="rounded-xl p-2" onClick={() => inputRef.current?.click()} aria-label="Прикрепить файл"><FilePlus2 /></button>
        <input ref={inputRef} hidden type="file" accept=".txt,.md,.json,.csv,.log,text/*" onChange={(event) => void pickFile(event.target.files?.[0])} />
        <button className="rounded-xl p-2" onClick={startVoice} aria-label="Надиктовать"><Mic /></button>
        <button className="rounded-xl p-2" onClick={() => void lookupWikipedia()} aria-label="Поиск в Википедии"><BookOpen /></button>
        <textarea className="max-h-32 min-h-11 flex-1 resize-y rounded-2xl border border-slate-300 p-3 text-sm" placeholder="Напишите сообщение…" value={draft} onChange={(event) => setDraft(event.target.value)} />
        <button className="rounded-xl bg-blue-600 p-3 text-white disabled:opacity-40" disabled={busy || (!draft.trim() && !fileText)} onClick={() => void send()} aria-label="Отправить"><Send size={18} /></button>
      </div>
    </div>}
  </div>;
}
