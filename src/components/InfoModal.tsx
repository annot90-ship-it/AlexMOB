import { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ExternalLink,
  MessageSquare,
  Search,
  ShieldCheck,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { OfflineGuide } from '../types';
import { buildSafeSearchUrl } from '../utils/commandTools';
import { COMMAND_DEFINITIONS, COMMAND_FOLDERS } from '../utils/commandTraining';
import { ALEX_APP_VERSION } from '../utils/wifiProtocol';

interface InfoModalProps {
  guides: OfflineGuide[];
  trustedDomains: string[];
  onClose: () => void;
  onSpeakText: (text: string, onEnd?: () => void) => void;
  onStopSpeak: () => void;
}

interface CommandReferenceSection {
  id: string;
  title: string;
  items: {
    id: string;
    title: string;
    description: string;
    examples: string[];
  }[];
}

function buildCommandReferenceSections(): CommandReferenceSection[] {
  const folderSections: CommandReferenceSection[] = COMMAND_FOLDERS.map((folder) => {
    const defs = COMMAND_DEFINITIONS.filter((d) => d.folderId === folder.id);
    return {
      id: `cmd-folder-${folder.id}`,
      title: folder.title,
      items: defs.map((d) => ({
        id: d.id,
        title: d.title,
        description: d.description,
        examples: d.builtInPhrases.slice(0, 4),
      })),
    };
  });

  // Добавляем отдельные понятные разделы для естественных сценариев (таймеры, сообщения, звонки и SOS)
  const extraSections: CommandReferenceSection[] = [
    {
      id: 'cmd-natural-timers',
      title: 'Таймеры и напоминания (подробно)',
      items: [
        {
          id: 'nat-timer-desc',
          title: 'Таймер с описанием',
          description:
            'Можно назвать время цифрами или словами и сразу сказать, о чём напомнить. Слова «описание», «подпись», «название» отбрасываются автоматически.',
          examples: [
            'поставь таймер на 15 минут описание хлеб',
            'таймер 15 минут тесто подошло',
            'засеки полчаса выключить духовку',
            'напомни через 30 секунд чайник',
          ],
        },
        {
          id: 'nat-timer-esc',
          title: 'Таймер с пересылкой помощнику',
          description:
            'Если не ответить на напоминание в заданное время, помощник перешлёт срочный таймер другому устройству по Wi-Fi.',
          examples: [
            'напомни через 10 минут таблетки, если не откликнусь, отправь Максиму',
          ],
        },
        {
          id: 'nat-timer-stop',
          title: 'Остановить звучащий таймер',
          description:
            'Когда таймер повторяет напоминание (интервал и длительность задаются в Настройках → «Пересылка по Wi-Fi: таймер и SOS»).',
          examples: ['стоп', 'услышал', 'хватит'],
        },
      ],
    },
    {
      id: 'cmd-natural-chat',
      title: 'Сообщения, звонки и SOS по Wi-Fi',
      items: [
        {
          id: 'nat-msg-relay',
          title: 'Передать сообщение другому помощнику для его владельца',
          description:
            'Понимает падежи имён («Максиму», «Анне») и автоматически очищает связки вроде «чтобы он своему владельцу сказал» — принимающий помощник явно сообщает владельцу, от кого сообщение.',
          examples: [
            'напиши Максиму: я жду тебя дома в 18:00',
            'передай помощнику Максиму, чтобы он своему владельцу сказал, что я его жду в 18:00 дома',
            'открой чат и скажи Максиму, что мне надо купить хлеб',
          ],
        },
        {
          id: 'nat-calls',
          title: 'Аудио- и видеозвонки',
          description: 'Звонит подключённому помощнику по домашнему Wi-Fi.',
          examples: [
            'позвони Максиму',
            'видеозвонок Максиму',
            'ответь',
            'положи трубку',
          ],
        },
        {
          id: 'nat-sos',
          title: 'Тревожная команда SOS',
          description:
            'Мгновенно отправляет тревогу выбранным контактам и не выключает микрофон 60 секунд.',
          examples: [
            'команда SOS, мне плохо',
            'помогите',
            'нужна помощь',
          ],
        },
      ],
    },
  ];

  // Ставим естественные разделы сразу рядом с приложениями
  return [...extraSections, ...folderSections];
}

const normalize = (value: string) =>
  value.toLowerCase().replace(/ё/g, 'е').trim();

export function InfoModal({
  guides,
  trustedDomains,
  onClose,
  onSpeakText,
  onStopSpeak,
}: InfoModalProps) {
  const [query, setQuery] = useState('');
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  const commandSections = useMemo(() => buildCommandReferenceSections(), []);
  const q = normalize(query);

  const toggleOpen = (id: string) => {
    setOpenIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleClose = () => {
    setSpeakingId(null);
    onStopSpeak();
    onClose();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSpeakingId(null);
        onStopSpeak();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      onStopSpeak();
    };
  }, [onClose, onStopSpeak]);

  const filteredCommandSections = useMemo(() => {
    if (!q) return commandSections;
    return commandSections
      .map((section) => {
        const titleMatches = normalize(section.title).includes(q);
        const items = titleMatches
          ? section.items
          : section.items.filter(
              (item) =>
                normalize(item.title).includes(q) ||
                normalize(item.description).includes(q) ||
                item.examples.some((ex) => normalize(ex).includes(q))
            );
        return items.length > 0 ? { ...section, items } : null;
      })
      .filter((s): s is CommandReferenceSection => s !== null);
  }, [commandSections, q]);

  const filteredGuides = useMemo(() => {
    if (!q) return guides;
    return guides.filter(
      (g) =>
        normalize(g.title).includes(q) ||
        normalize(g.summary).includes(q) ||
        normalize(g.category).includes(q) ||
        g.steps.some((s) => normalize(s).includes(q)) ||
        g.keywords.some((kw) => normalize(kw).includes(q))
    );
  }, [guides, q]);

  const safeUrl = buildSafeSearchUrl(
    query.trim() || 'Как настроить крупный шрифт на Android',
    trustedDomains
  );

  const handleToggleSpeech = (id: string, text: string) => {
    if (speakingId === id) {
      setSpeakingId(null);
      onStopSpeak();
      return;
    }
    onStopSpeak();
    setSpeakingId(id);
    onSpeakText(text, () => {
      setSpeakingId((current) => (current === id ? null : current));
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Справка и все команды"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[2rem] border border-[#DCEBFF] bg-[#F4F8FF] shadow-2xl">
        <header className="hero-wave-bg flex items-center justify-between border-b border-[#DCEBFF] px-6 py-4">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-xl font-bold text-[#0B2242]">
              Справка и команды
            </h2>
            <span className="font-mono text-xs font-medium text-[#4A6B94]">
              v{ALEX_APP_VERSION}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Закрыть"
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white text-[#0E7BFF] hover:bg-[#EAF3FF]"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-[#6B85A6]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск команды или подсказки: таймер, Максим, TikTok…"
              className="min-h-[46px] w-full rounded-2xl border border-[#C9E0FF] bg-white pr-4 pl-11 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
            />
          </div>

          {/* Раздел 1: Все голосовые команды по каждому приложению и функции (все свёрнуты по умолчанию) */}
          <div className="space-y-2.5">
            <h3 className="flex items-center gap-2 px-1 text-xs font-bold uppercase tracking-wide text-[#4A6B94]">
              <MessageSquare className="h-3.5 w-3.5 text-[#0E7BFF]" />
              Все команды по приложениям и функциям
            </h3>

            {filteredCommandSections.map((section) => {
              const isOpen = q.length > 0 || Boolean(openIds[section.id]);
              return (
                <section
                  key={section.id}
                  className="rounded-[1.5rem] border border-[#DCEBFF] bg-white shadow-[0_4px_18px_rgba(14,96,204,0.04)]"
                >
                  <button
                    type="button"
                    onClick={() => toggleOpen(section.id)}
                    aria-expanded={isOpen}
                    className="flex min-h-[56px] w-full items-center justify-between gap-3 px-5 py-3 text-left"
                  >
                    <span className="text-[15px] font-bold text-[#0B2242]">
                      {section.title}
                    </span>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#EAF3FF] text-[#0E7BFF]">
                      <ChevronDown
                        className={`h-4.5 w-4.5 transition-transform duration-200 ${
                          isOpen ? 'rotate-180' : ''
                        }`}
                      />
                    </span>
                  </button>

                  {isOpen && (
                    <div className="space-y-3 border-t border-[#EAF2FF] px-5 pb-4 pt-3">
                      {section.items.map((item) => {
                        const speechKey = `cmd-${item.id}`;
                        const isSpeaking = speakingId === speechKey;
                        const speakPayload = `${item.title}. ${item.description} Например: ${item.examples.join(', ')}.`;
                        return (
                          <div
                            key={item.id}
                            className="rounded-2xl border border-[#E5F0FF] bg-[#F8FBFF] p-3.5"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <h4 className="text-sm font-bold text-[#0B2242]">
                                  {item.title}
                                </h4>
                                <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
                                  {item.description}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleToggleSpeech(speechKey, speakPayload)}
                                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                                  isSpeaking
                                    ? 'bg-[#0E7BFF] text-white'
                                    : 'bg-[#E2F0FF] text-[#0E7BFF] hover:bg-[#D0E6FF]'
                                }`}
                                aria-label={isSpeaking ? 'Остановить озвучку' : 'Озвучить команду'}
                              >
                                {isSpeaking ? (
                                  <Square className="h-3.5 w-3.5 fill-current" />
                                ) : (
                                  <Volume2 className="h-4 w-4" />
                                )}
                              </button>
                            </div>
                            <ul className="mt-2 space-y-1 text-xs text-[#0B2242]">
                              {item.examples.map((ex) => (
                                <li
                                  key={ex}
                                  className="rounded-lg bg-white px-2.5 py-1.5 font-medium text-[#1D4ED8] border border-[#E5F0FF]"
                                >
                                  «{ex}»
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>

          {/* Раздел 2: Подробные инструкции (все свёрнуты по умолчанию) */}
          <div className="space-y-2.5 pt-2">
            <h3 className="flex items-center gap-2 px-1 text-xs font-bold uppercase tracking-wide text-[#4A6B94]">
              <ShieldCheck className="h-3.5 w-3.5 text-[#0E7BFF]" />
              Инструкции и подсказки
            </h3>

            {filteredGuides.map((guide) => {
              const guideKey = `guide-${guide.id}`;
              const isOpen = q.length > 0 || Boolean(openIds[guideKey]);
              const isSpeaking = speakingId === guideKey;
              const fullText = `${guide.title}. ${guide.steps
                .map((s, i) => `Шаг ${i + 1}: ${s}`)
                .join(' ')}`;

              return (
                <article
                  key={guide.id}
                  className="rounded-[1.5rem] border border-[#DCEBFF] bg-white shadow-[0_4px_18px_rgba(14,96,204,0.04)]"
                >
                  <div className="flex items-center justify-between gap-2 px-5 py-3">
                    <button
                      type="button"
                      onClick={() => toggleOpen(guideKey)}
                      aria-expanded={isOpen}
                      className="flex min-h-[44px] min-w-0 flex-1 items-center text-left"
                    >
                      <span className="truncate text-[15px] font-bold text-[#0B2242]">
                        {guide.title}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleSpeech(guideKey, fullText)}
                        className={`flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
                          isSpeaking
                            ? 'bg-[#0E7BFF] text-white'
                            : 'bg-[#E2F0FF] text-[#0E7BFF] hover:bg-[#D0E6FF]'
                        }`}
                        aria-label={isSpeaking ? 'Остановить озвучку' : 'Озвучить подсказку'}
                      >
                        {isSpeaking ? (
                          <Square className="h-3.5 w-3.5 fill-current" />
                        ) : (
                          <Volume2 className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleOpen(guideKey)}
                        aria-expanded={isOpen}
                        aria-label={isOpen ? `Свернуть «${guide.title}»` : `Развернуть «${guide.title}»`}
                        className="flex h-9 w-9 items-center justify-center rounded-full bg-[#EAF3FF] text-[#0E7BFF]"
                      >
                        <ChevronDown
                          className={`h-4.5 w-4.5 transition-transform duration-200 ${
                            isOpen ? 'rotate-180' : ''
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="border-t border-[#EAF2FF] px-5 pb-4 pt-3">
                      <p className="text-xs leading-relaxed text-[#4A6B94]">
                        {guide.summary}
                      </p>
                      <ol className="mt-2.5 space-y-1.5 text-sm text-[#0B2242]">
                        {guide.steps.map((step, idx) => (
                          <li key={step} className="flex gap-2">
                            <span className="font-mono text-xs font-semibold text-[#0E7BFF]">
                              {idx + 1}.
                            </span>
                            <span>{step}</span>
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </article>
              );
            })}

            {filteredCommandSections.length === 0 && filteredGuides.length === 0 && (
              <p className="rounded-2xl border border-[#DCEBFF] bg-white p-4 text-center text-sm text-[#4A6B94]">
                По этому запросу ничего не нашлось. Попробуйте другое слово.
              </p>
            )}
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-2xl bg-[#EAF3FF] p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#0E7BFF]" />
              <p className="text-xs leading-relaxed text-[#0B2242]">
                Безопасный поиск только по надёжным сайтам ({trustedDomains.join(', ')}).
              </p>
            </div>
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#0E7BFF] px-4 text-xs font-semibold text-white hover:bg-[#0066E6]"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Найти в Google
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
