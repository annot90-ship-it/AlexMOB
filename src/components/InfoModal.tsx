import { useEffect, useState } from 'react';
import { ExternalLink, Search, ShieldCheck, Square, Volume2, X } from 'lucide-react';
import type { OfflineGuide } from '../types';
import { buildSafeSearchUrl } from '../utils/commandTools';
import { ALEX_APP_VERSION } from '../utils/wifiProtocol';

interface InfoModalProps {
  guides: OfflineGuide[];
  trustedDomains: string[];
  onClose: () => void;
  onSpeakText: (text: string, onEnd?: () => void) => void;
  onStopSpeak: () => void;
}

export function InfoModal({
  guides,
  trustedDomains,
  onClose,
  onSpeakText,
  onStopSpeak,
}: InfoModalProps) {
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('Все');
  const [speakingGuideId, setSpeakingGuideId] = useState<string | null>(null);

  const categories = ['Все', ...Array.from(new Set(guides.map((g) => g.category)))];

  const handleClose = () => {
    setSpeakingGuideId(null);
    onStopSpeak();
    onClose();
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSpeakingGuideId(null);
        onStopSpeak();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      // Гарантированно останавливаем озвучку, если окно закрыто до её старта или во время чтения
      onStopSpeak();
    };
  }, [onClose, onStopSpeak]);

  const filtered = guides.filter((g) => {
    if (selectedCategory !== 'Все' && g.category !== selectedCategory) {
      return false;
    }
    const q = query.trim().toLowerCase().replace(/ё/g, 'е');
    if (!q) return true;
    return (
      g.title.toLowerCase().replace(/ё/g, 'е').includes(q) ||
      g.summary.toLowerCase().replace(/ё/g, 'е').includes(q) ||
      g.category.toLowerCase().replace(/ё/g, 'е').includes(q) ||
      g.steps.some((s) => s.toLowerCase().replace(/ё/g, 'е').includes(q)) ||
      g.keywords.some((kw) => kw.toLowerCase().replace(/ё/g, 'е').includes(q))
    );
  });

  const safeUrl = buildSafeSearchUrl(
    query.trim() || 'Как настроить крупный шрифт на Android',
    trustedDomains
  );

  const handleToggleGuideSpeech = (guide: OfflineGuide) => {
    if (speakingGuideId === guide.id) {
      setSpeakingGuideId(null);
      onStopSpeak();
      return;
    }
    onStopSpeak();
    setSpeakingGuideId(guide.id);
    const fullText = `${guide.title}. ${guide.steps
      .map((s, i) => `Шаг ${i + 1}: ${s}`)
      .join(' ')}`;
    onSpeakText(fullText, () => {
      setSpeakingGuideId((current) => (current === guide.id ? null : current));
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Справка и подсказки"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-[2rem] border border-[#DCEBFF] bg-white shadow-2xl">
        <header className="hero-wave-bg flex items-center justify-between border-b border-[#DCEBFF] px-6 py-4">
          <div className="flex items-baseline gap-2.5">
            <h2 className="text-xl font-bold text-[#0B2242]">
              Справка и подсказки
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
              placeholder="Поиск подсказки: кнопка, TikTok, автозапуск…"
              className="min-h-[46px] w-full rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] pr-4 pl-11 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {categories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                    active
                      ? 'bg-[#0E7BFF] text-white shadow-sm'
                      : 'border border-[#C9E0FF] bg-[#F5F9FF] text-[#0B2242] hover:bg-[#EAF3FF]'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="flex flex-col justify-between gap-3 rounded-2xl bg-[#EEF5FF] p-4 sm:flex-row sm:items-center">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#0E7BFF]" />
              <p className="text-xs leading-relaxed text-[#0B2242]">
                Безопасный короткий поиск только по надёжным сайтам ({trustedDomains.join(', ')}).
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

          <div className="space-y-3">
            {filtered.map((guide) => {
              const isSpeaking = speakingGuideId === guide.id;
              return (
                <article
                  key={guide.id}
                  className="rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-[#0E7BFF]">
                        {guide.category}
                      </span>
                      <h3 className="mt-0.5 text-base font-bold text-[#0B2242]">
                        {guide.title}
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
                        {guide.summary}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleGuideSpeech(guide)}
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                        isSpeaking
                          ? 'bg-[#0E7BFF] text-white shadow-sm'
                          : 'bg-[#E2F0FF] text-[#0E7BFF] hover:bg-[#D0E6FF]'
                      }`}
                      aria-label={isSpeaking ? 'Остановить озвучку' : 'Озвучить подсказку'}
                      title={isSpeaking ? 'Нажмите, чтобы остановить' : 'Озвучить подсказку'}
                    >
                      {isSpeaking ? (
                        <Square className="h-4 w-4 fill-current" />
                      ) : (
                        <Volume2 className="h-4.5 w-4.5" />
                      )}
                    </button>
                  </div>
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
                </article>
              );
            })}
            {filtered.length === 0 && (
              <p className="rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-4 text-center text-sm text-[#4A6B94]">
                По этому запросу подсказок не нашлось. Попробуйте другое слово или выберите «Все».
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
