import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Lock,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  KnowledgeEntry,
  KnowledgeImportMode,
  KnowledgeImportReport,
  KnowledgeScope,
  KnowledgeStats,
} from '../types';
import {
  deleteKnowledgeEntry,
  filterDictionaryEntries,
  getAllKnowledgeEntries,
  getKnowledgeStats,
  importPublicLibraryJson,
  isNativeLibraryShareReady,
  rollbackLastPublicImport,
  saveOwnerKnowledgePair,
  shareOrDownloadPublicLibrary,
  updateKnowledgeEntry,
  type DictionaryTab,
} from '../utils/knowledgeStore';
import { formatBytes } from '../utils/storage';

interface KnowledgeLibrarySectionProps {
  onEntriesChanged?: (entries: KnowledgeEntry[]) => void;
}

interface EditorDraft {
  id: string | null;
  query: string;
  answer: string;
  triggersText: string;
  category: string;
  scope: KnowledgeScope;
}

const EMPTY_DRAFT: EditorDraft = {
  id: null,
  query: '',
  answer: '',
  triggersText: '',
  category: '',
  scope: 'public',
};

const PAGE_STEP = 25;

function parseTriggersInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,;\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
    )
  );
}

function getSourceBadge(entry: KnowledgeEntry): { label: string; className: string } {
  if (entry.scope === 'private') {
    return { label: 'Личная', className: 'bg-[#EDE9FE] text-[#5B21B6]' };
  }
  if (entry.source === 'owner') {
    return { label: 'Моя общая', className: 'bg-[#DCFCE7] text-[#166534]' };
  }
  if (entry.source === 'imported') {
    return { label: 'Импорт', className: 'bg-[#FEF3C7] text-[#92400E]' };
  }
  return { label: 'Стартовая', className: 'bg-[#EAF3FF] text-[#0E7BFF]' };
}

export function KnowledgeLibrarySection({
  onEntriesChanged,
}: KnowledgeLibrarySectionProps) {
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [entries, setEntries] = useState<KnowledgeEntry[]>([]);
  const [importMode, setImportMode] = useState<KnowledgeImportMode>('merge');
  const [statusMessage, setStatusMessage] = useState<{
    kind: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [lastReport, setLastReport] = useState<KnowledgeImportReport | null>(null);
  const [showGuide, setShowGuide] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<DictionaryTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(12);
  const [editorDraft, setEditorDraft] = useState<EditorDraft | null>(null);
  const [editorError, setEditorError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nativeShareAvailable = isNativeLibraryShareReady();

  const refresh = async () => {
    const nextEntries = await getAllKnowledgeEntries();
    const nextStats = await getKnowledgeStats(nextEntries);
    setEntries(nextEntries);
    setStats(nextStats);
    onEntriesChanged?.(nextEntries);
  };

  useEffect(() => {
    refresh().catch(() => {
      // ignore initial read error
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    let publicCount = 0;
    let privateCount = 0;
    let starterCount = 0;
    for (const e of entries) {
      if (e.scope === 'private') privateCount++;
      else publicCount++;
      if (e.source === 'starter') starterCount++;
    }
    return {
      all: entries.length,
      public: publicCount,
      private: privateCount,
      starter: starterCount,
    };
  }, [entries]);

  const filteredEntries = useMemo(
    () => filterDictionaryEntries(entries, { tab: activeTab, query: searchQuery }),
    [entries, activeTab, searchQuery]
  );

  const visibleEntries = useMemo(
    () => filteredEntries.slice(0, visibleLimit),
    [filteredEntries, visibleLimit]
  );

  const handleShare = async () => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const result = await shareOrDownloadPublicLibrary();
      setStatusMessage({
        kind: 'ok',
        text:
          result.method === 'android_share'
            ? `Открыто меню «Поделиться» (${result.entryCount} общих записей). Личные записи не включены.`
            : `Файл ${result.fileName} сохранён (${result.entryCount} общих записей). Личные записи не включены.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось выгрузить библиотеку.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setBusy(true);
    setStatusMessage(null);
    setLastReport(null);
    try {
      const rawText = await file.text();
      const report = await importPublicLibraryJson(rawText, importMode);
      setLastReport(report);
      await refresh();
      setStatusMessage({
        kind: 'ok',
        text: `Проверка SHA-256 пройдена. Добавлено новых: ${report.added}, обновлено: ${report.updated}, пропущено повторов: ${report.skipped}.`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Ошибка загрузки файла библиотеки.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRollback = async () => {
    setBusy(true);
    setStatusMessage(null);
    try {
      const count = await rollbackLastPublicImport();
      await refresh();
      setLastReport(null);
      setStatusMessage({
        kind: 'ok',
        text: `Откат выполнен — восстановлена резервная копия (${count} общих записей).`,
      });
    } catch (err) {
      setStatusMessage({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Не удалось выполнить откат.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenAdd = () => {
    setEditorError(null);
    setEditorDraft({
      ...EMPTY_DRAFT,
      scope: activeTab === 'private' ? 'private' : 'public',
    });
  };

  const handleOpenEdit = (entry: KnowledgeEntry) => {
    setEditorError(null);
    setConfirmDeleteId(null);
    setEditorDraft({
      id: entry.id,
      query: entry.query,
      answer: entry.answer,
      triggersText: entry.triggers.join(', '),
      category: entry.category,
      scope: entry.scope,
    });
  };

  const handleSaveDraft = async (e: FormEvent) => {
    e.preventDefault();
    if (!editorDraft) return;
    const cleanQuery = editorDraft.query.trim();
    const cleanAnswer = editorDraft.answer.trim();
    if (!cleanQuery || !cleanAnswer) {
      setEditorError('Заполните и вопрос (фразу), и ответ помощника.');
      return;
    }

    setBusy(true);
    setEditorError(null);
    setStatusMessage(null);
    try {
      const triggers = parseTriggersInput(editorDraft.triggersText);
      const category = editorDraft.category.trim() || undefined;
      if (editorDraft.id) {
        await updateKnowledgeEntry(editorDraft.id, {
          query: cleanQuery,
          answer: cleanAnswer,
          scope: editorDraft.scope,
          category,
          triggers,
        });
        setStatusMessage({
          kind: 'ok',
          text: `Запись «${cleanQuery}» обновлена.`,
        });
      } else {
        await saveOwnerKnowledgePair({
          query: cleanQuery,
          answer: cleanAnswer,
          scope: editorDraft.scope,
          category,
          triggers,
        });
        setStatusMessage({
          kind: 'ok',
          text: `Добавлена новая запись «${cleanQuery}» в ${
            editorDraft.scope === 'private' ? 'личную память' : 'общую библиотеку'
          }.`,
        });
      }
      setEditorDraft(null);
      await refresh();
    } catch (err) {
      setEditorError(
        err instanceof Error ? err.message : 'Не удалось сохранить запись.'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    setBusy(true);
    try {
      await deleteKnowledgeEntry(id);
      setConfirmDeleteId(null);
      if (editorDraft?.id === id) setEditorDraft(null);
      await refresh();
      setStatusMessage({ kind: 'ok', text: 'Запись удалена из библиотеки.' });
    } finally {
      setBusy(false);
    }
  };

  const usedBytes = stats?.estimatedBytes ?? 0;
  const budgetBytes = stats?.budgetBytes ?? 1024 * 1024 * 1024;
  const usedPercent = Math.min(100, Math.max(0.4, (usedBytes / budgetBytes) * 100));

  const tabs: Array<{ id: DictionaryTab; label: string; count: number }> = [
    { id: 'all', label: 'Все', count: counts.all },
    { id: 'private', label: 'Личные', count: counts.private },
    { id: 'public', label: 'Общие', count: counts.public },
    { id: 'starter', label: 'Стартовые', count: counts.starter },
  ];

  return (
    <section className="rounded-[2rem] border border-[#DCEBFF] bg-white shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
      <div className="flex items-center justify-between gap-3 px-5 py-4 sm:px-6 sm:py-5">
        <button
          type="button"
          onClick={() => setIsExpanded((v) => !v)}
          aria-expanded={isExpanded}
          aria-controls="settings-section-knowledge-library"
          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          <BookOpen className="h-5 w-5 shrink-0 text-[#0E7BFF]" />
          <span className="text-base font-bold text-[#0B2242]">
            Библиотека знаний и передача
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden rounded-xl bg-[#EAF3FF] px-3 py-1 text-[11px] font-bold text-[#0E7BFF] sm:inline-block">
            Лимит: 1 ГБ
          </span>
          <button
            type="button"
            onClick={() => setIsExpanded((v) => !v)}
            aria-expanded={isExpanded}
            aria-controls="settings-section-knowledge-library"
            aria-label={
              isExpanded
                ? 'Свернуть раздел «Библиотека знаний и передача»'
                : 'Развернуть раздел «Библиотека знаний и передача»'
            }
            className="flex h-10 w-10 items-center justify-center rounded-full bg-[#EAF3FF] text-[#0E7BFF] transition-colors hover:bg-[#D5E9FF]"
          >
            <ChevronDown
              className={`h-5 w-5 transition-transform duration-200 ${
                isExpanded ? 'rotate-180' : ''
              }`}
            />
          </button>
        </div>
      </div>

      {isExpanded && (
        <div
          id="settings-section-knowledge-library"
          className="border-t border-[#E6F0FF] px-5 pt-4 pb-5 sm:px-6 sm:pb-6"
        >
          <div className="mb-2 flex sm:hidden">
            <span className="rounded-xl bg-[#EAF3FF] px-3 py-1 text-[11px] font-bold text-[#0E7BFF]">
              Лимит: 1 ГБ
            </span>
          </div>
          <p className="text-xs leading-relaxed text-[#4A6B94]">
            Знания хранятся в отдельной локальной базе на телефоне (IndexedDB) — обновления APK их не удаляют. Сначала Алекс ищет точный ответ здесь, а при сложном вопросе передаёт до 3 ближайших записей в нейросеть <b>Qwen</b>, чтобы она не выдумывала факты.
          </p>

      {/* Счётчики и заполнение бюджета 1 ГБ */}
      <div className="mt-4 grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] p-3.5">
          <p className="text-[11px] font-semibold text-[#4A6B94]">Общая библиотека</p>
          <p className="mt-1 text-xl font-bold text-[#0B2242] tabular-nums">
            {stats?.publicCount ?? '—'}
          </p>
          <p className="text-[11px] text-[#6B85A6]">можно передавать</p>
        </div>

        <div className="rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] p-3.5">
          <p className="flex items-center gap-1 text-[11px] font-semibold text-[#4A6B94]">
            <Lock className="h-3 w-3 text-[#0E7BFF]" />
            Личная память
          </p>
          <p className="mt-1 text-xl font-bold text-[#0B2242] tabular-nums">
            {stats?.privateCount ?? '—'}
          </p>
          <p className="text-[11px] text-[#6B85A6]">не передаётся</p>
        </div>
      </div>

      <div className="mt-3 rounded-2xl bg-[#F8FBFF] px-4 py-3">
        <div className="flex items-center justify-between text-xs text-[#4A6B94]">
          <span>Занято базой знаний</span>
          <span className="font-mono font-semibold text-[#0B2242] tabular-nums">
            {formatBytes(usedBytes)} / 1024 МБ
          </span>
        </div>
        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-[#DCEBFF]">
          <div
            className="h-full rounded-full bg-[#0E7BFF] transition-all"
            style={{ width: `${usedPercent}%` }}
          />
        </div>
        {stats?.phoneAvailableBytes !== null && stats?.phoneAvailableBytes !== undefined && (
          <p className="mt-1.5 text-[11px] text-[#6B85A6]">
            Свободно на телефоне: {(stats.phoneAvailableBytes / (1024 * 1024 * 1024)).toFixed(1)} ГБ
          </p>
        )}
      </div>

      {/* Режим импорта: объединение или только новое */}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-xs font-semibold text-[#4A6B94]">
          При загрузке чужой библиотеки:
        </span>
        <div className="flex rounded-xl bg-[#EAF2FD] p-1">
          <button
            type="button"
            onClick={() => setImportMode('merge')}
            className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              importMode === 'merge'
                ? 'bg-white text-[#0E7BFF] shadow-xs'
                : 'text-[#4A6B94]'
            }`}
          >
            Объединить
          </button>
          <button
            type="button"
            onClick={() => setImportMode('delta')}
            className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors ${
              importMode === 'delta'
                ? 'bg-white text-[#0E7BFF] shadow-xs'
                : 'text-[#4A6B94]'
            }`}
          >
            Только новое
          </button>
        </div>
      </div>

      {/* Кнопки Передать / Загрузить / Откатить */}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={handleShare}
          className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-2xl bg-[#0E7BFF] px-5 text-sm font-semibold text-white hover:bg-[#0066E6] disabled:opacity-60"
        >
          <Share2 className="h-4 w-4" />
          Передать библиотеку
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] px-5 text-sm font-semibold text-[#0B2242] hover:bg-[#EAF3FF] disabled:opacity-60"
        >
          <Upload className="h-4 w-4 text-[#0E7BFF]" />
          Загрузить файл
        </button>

        {stats?.hasBackup && (
          <button
            type="button"
            disabled={busy}
            onClick={handleRollback}
            className="inline-flex min-h-[46px] items-center justify-center gap-2 whitespace-nowrap rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 text-xs font-semibold text-[#92400E] hover:bg-[#FEF3C7] disabled:opacity-60"
          >
            <RotateCcw className="h-4 w-4" />
            Откатить
          </button>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleFileSelected}
          className="hidden"
        />
      </div>

      {statusMessage && (
        <div
          role="status"
          className={`mt-3 flex items-start gap-2 rounded-2xl px-4 py-3 text-xs font-medium ${
            statusMessage.kind === 'ok'
              ? 'bg-[#ECFDF5] text-[#065F46]'
              : 'bg-[#FEF2F2] text-[#991B1B]'
          }`}
        >
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{statusMessage.text}</span>
        </div>
      )}

      {lastReport && (
        <p className="mt-2 px-1 text-[11px] text-[#6B85A6]">
          Проверено записей в файле: {lastReport.totalInFile}. Перед изменением автоматически создана резервная копия.
        </p>
      )}

      {/* Словарь-редактор записей библиотеки */}
      <div className="mt-6 border-t border-[#E6F0FF] pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#0B2242]">Словарь базы знаний</h3>
            <p className="text-[11px] text-[#6B85A6]">
              Ищите, добавляйте и правьте пары «вопрос → ответ» прямо здесь.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleOpenAdd}
            className="inline-flex min-h-[40px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#0E7BFF] px-3.5 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-60"
          >
            <Plus className="h-4 w-4" />
            Добавить запись
          </button>
        </div>

        {/* Форма добавления / редактирования */}
        {editorDraft && (
          <form
            onSubmit={handleSaveDraft}
            className="mt-3 space-y-3 rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-[#0B2242]">
                {editorDraft.id ? 'Редактировать запись' : 'Новая запись в словаре'}
              </h4>
              <button
                type="button"
                aria-label="Закрыть редактор"
                onClick={() => {
                  setEditorDraft(null);
                  setEditorError(null);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#4A6B94] hover:bg-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div>
              <label
                htmlFor="kb-editor-query"
                className="mb-1 block text-[11px] font-semibold text-[#4A6B94]"
              >
                Вопрос или фраза *
              </label>
              <input
                id="kb-editor-query"
                type="text"
                value={editorDraft.query}
                onChange={(ev) =>
                  setEditorDraft((prev) => (prev ? { ...prev, query: ev.target.value } : prev))
                }
                placeholder="Например: Как зовут моего кота"
                className="min-h-[42px] w-full rounded-xl border border-[#C9E0FF] bg-white px-3 text-sm text-[#0B2242] outline-none focus:border-[#0E7BFF]"
              />
            </div>

            <div>
              <label
                htmlFor="kb-editor-answer"
                className="mb-1 block text-[11px] font-semibold text-[#4A6B94]"
              >
                Точный ответ помощника *
              </label>
              <textarea
                id="kb-editor-answer"
                rows={3}
                value={editorDraft.answer}
                onChange={(ev) =>
                  setEditorDraft((prev) => (prev ? { ...prev, answer: ev.target.value } : prev))
                }
                placeholder="Например: Моего кота зовут Барсик."
                className="w-full rounded-xl border border-[#C9E0FF] bg-white px-3 py-2 text-sm text-[#0B2242] outline-none focus:border-[#0E7BFF]"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="kb-editor-triggers"
                  className="mb-1 block text-[11px] font-semibold text-[#4A6B94]"
                >
                  Похожие фразы (через запятую)
                </label>
                <input
                  id="kb-editor-triggers"
                  type="text"
                  value={editorDraft.triggersText}
                  onChange={(ev) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, triggersText: ev.target.value } : prev
                    )
                  }
                  placeholder="имя кота, кличка кота"
                  className="min-h-[40px] w-full rounded-xl border border-[#C9E0FF] bg-white px-3 text-xs text-[#0B2242] outline-none focus:border-[#0E7BFF]"
                />
              </div>

              <div>
                <label
                  htmlFor="kb-editor-category"
                  className="mb-1 block text-[11px] font-semibold text-[#4A6B94]"
                >
                  Тема (необязательно)
                </label>
                <input
                  id="kb-editor-category"
                  type="text"
                  value={editorDraft.category}
                  onChange={(ev) =>
                    setEditorDraft((prev) =>
                      prev ? { ...prev, category: ev.target.value } : prev
                    )
                  }
                  placeholder="Например: Питомцы, Дом"
                  className="min-h-[40px] w-full rounded-xl border border-[#C9E0FF] bg-white px-3 text-xs text-[#0B2242] outline-none focus:border-[#0E7BFF]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold text-[#4A6B94]">Куда сохранить:</span>
              <div className="flex rounded-xl bg-[#EAF2FD] p-1">
                <button
                  type="button"
                  onClick={() =>
                    setEditorDraft((prev) => (prev ? { ...prev, scope: 'public' } : prev))
                  }
                  className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                    editorDraft.scope === 'public'
                      ? 'bg-white text-[#0E7BFF] shadow-xs'
                      : 'text-[#4A6B94]'
                  }`}
                >
                  Общая библиотека
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setEditorDraft((prev) => (prev ? { ...prev, scope: 'private' } : prev))
                  }
                  className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors ${
                    editorDraft.scope === 'private'
                      ? 'bg-white text-[#5B21B6] shadow-xs'
                      : 'text-[#4A6B94]'
                  }`}
                >
                  Личная память
                </button>
              </div>
            </div>

            {editorError && (
              <p role="alert" className="text-xs font-semibold text-[#B91C1C]">
                {editorError}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={busy}
                className="min-h-[42px] flex-1 rounded-xl bg-[#0E7BFF] px-4 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-60"
              >
                {editorDraft.id ? 'Сохранить изменения' : 'Сохранить в словарь'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditorDraft(null);
                  setEditorError(null);
                }}
                className="min-h-[42px] rounded-xl border border-[#C9E0FF] bg-white px-4 text-xs font-semibold text-[#4A6B94] hover:bg-[#EAF3FF]"
              >
                Отмена
              </button>
            </div>
          </form>
        )}

        {/* Поиск */}
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#6B85A6]" />
          <input
            type="search"
            aria-label="Поиск по словарю базы знаний"
            value={searchQuery}
            onChange={(ev) => {
              setSearchQuery(ev.target.value);
              setVisibleLimit(PAGE_STEP);
            }}
            placeholder="Поиск по вопросу, ответу, теме…"
            className="min-h-[42px] w-full rounded-xl border border-[#DCEBFF] bg-[#F8FBFF] py-2 pr-10 pl-10 text-xs text-[#0B2242] outline-none focus:border-[#0E7BFF] focus:bg-white"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => setSearchQuery('')}
              className="absolute top-1/2 right-2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-[#6B85A6] hover:bg-[#EAF3FF]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* Вкладки */}
        <div className="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Фильтр словаря">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setActiveTab(tab.id);
                  setVisibleLimit(PAGE_STEP);
                }}
                className={`min-h-[36px] rounded-xl px-3 text-xs font-semibold transition-colors ${
                  active
                    ? 'bg-[#0E7BFF] text-white'
                    : 'bg-[#EEF5FF] text-[#4A6B94] hover:bg-[#DCEBFF]'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            );
          })}
        </div>

        {/* Список записей */}
        <div className="mt-3 max-h-80 space-y-2 overflow-y-auto rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-3">
          {visibleEntries.length > 0 ? (
            <>
              {visibleEntries.map((entry) => {
                const badge = getSourceBadge(entry);
                const confirming = confirmDeleteId === entry.id;
                return (
                  <div
                    key={entry.id}
                    className="rounded-xl bg-white px-3.5 py-2.5 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 text-xs">
                        <div className="mb-1 flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          <span className="text-[10px] font-medium text-[#6B85A6]">
                            {entry.category}
                          </span>
                        </div>
                        <p className="font-bold text-[#0B2242]">{entry.query}</p>
                        <p className="mt-0.5 leading-relaxed text-[#4A6B94]">{entry.answer}</p>
                        {entry.triggers.length > 0 && (
                          <p className="mt-1 text-[10px] text-[#6B85A6]">
                            Синонимы: {entry.triggers.join(', ')}
                          </p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(entry)}
                          aria-label={`Редактировать «${entry.query}»`}
                          className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {confirming ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDelete(entry.id)}
                              className="h-8 rounded-lg bg-[#DC2626] px-2 text-[11px] font-semibold text-white hover:bg-[#B91C1C]"
                            >
                              Да
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="h-8 rounded-lg bg-[#EEF5FF] px-2 text-[11px] font-semibold text-[#4A6B94]"
                            >
                              Нет
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(entry.id)}
                            aria-label={`Удалить «${entry.query}»`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}

              {filteredEntries.length > visibleLimit && (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((prev) => prev + PAGE_STEP)}
                  className="min-h-[40px] w-full rounded-xl border border-[#C9E0FF] bg-white text-xs font-semibold text-[#0E7BFF] hover:bg-[#EAF3FF]"
                >
                  Показать ещё ({filteredEntries.length - visibleLimit} осталось)
                </button>
              )}
            </>
          ) : (
            <p className="py-4 text-center text-xs text-[#6B85A6]">
              {searchQuery
                ? `По запросу «${searchQuery}» ничего не найдено.`
                : activeTab === 'private'
                  ? 'Личная память пока пуста. Нажмите «Добавить запись» выше или сохраняйте ответы прямо на главной.'
                  : 'В этом разделе пока нет записей.'}
            </p>
          )}
        </div>
      </div>

      {/* Встроенная памятка прямо в программе */}
      <div className="mt-5 rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF]">
        <button
          type="button"
          onClick={() => setShowGuide((v) => !v)}
          className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-xs font-bold text-[#0B2242]"
        >
          <span>Инструкция: что куда выгружать и как делиться</span>
          {showGuide ? (
            <ChevronUp className="h-4 w-4 text-[#0E7BFF]" />
          ) : (
            <ChevronDown className="h-4 w-4 text-[#0E7BFF]" />
          )}
        </button>

        {showGuide && (
          <ol className="space-y-2 border-t border-[#DCEBFF] px-4 py-3.5 text-xs leading-relaxed text-[#0B2242]">
            <li>
              <b>1. Как обучать с подтверждением:</b> добавьте запись прямо в словаре выше или после ответа Алекса на главной нажмите <b>«Запомнить ответ»</b> / <b>«Исправить ответ»</b>. Выберите <b>Общая библиотека</b> (можно делиться) или <b>Личная память</b> (только на этом телефоне).
            </li>
            <li>
              <b>2. Куда сохранять при передаче:</b> нажмите <b>«Передать библиотеку»</b>.{' '}
              {nativeShareAvailable
                ? 'На телефоне откроется системное меню «Поделиться» — выберите Telegram, Google Диск, «Сохранить на телефон» или любой другой сервис.'
                : 'В браузере скачается файл .alexlib.json. В установленном Android APK на этом же месте откроется меню «Поделиться» с Telegram, Google Диском и сохранением на телефон.'}
            </li>
            <li>
              <b>3. Что попадает в файл:</b> только обезличенная <b>общая библиотека</b>. Личная память и история бесед никогда не выгружаются.
            </li>
            <li>
              <b>4. Как загрузить отдельную библиотеку:</b> сохраните проверенный файл <code>.alexlib.json</code>, нажмите <b>«Загрузить файл»</b> и выберите режим: <b>«Объединить»</b> или <b>«Только новое»</b>.
            </li>
            <li>
              <b>5. Защита и откат:</b> перед каждым объединением проверяется контрольная сумма (SHA-256) и автоматически делается резервная копия. Если что-то пошло не так — нажмите <b>«Откатить»</b>.
            </li>
            <li>
              <b>6. Связь с Qwen:</b> при вопросах без точного совпадения Алекс передаёт до 3 ближайших записей из словаря в локальную нейросеть Qwen как факты, чтобы она отвечала точнее и не выдумывала.
            </li>
          </ol>
        )}
      </div>
        </div>
      )}
    </section>
  );
}
