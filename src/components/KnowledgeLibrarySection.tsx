import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronUp,
  Lock,
  RotateCcw,
  Share2,
  ShieldCheck,
  Trash2,
  Upload,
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
  getAllKnowledgeEntries,
  getKnowledgeStats,
  importPublicLibraryJson,
  isNativeLibraryShareReady,
  rollbackLastPublicImport,
  shareOrDownloadPublicLibrary,
} from '../utils/knowledgeStore';
import { formatBytes } from '../utils/storage';

interface KnowledgeLibrarySectionProps {
  onEntriesChanged?: (entries: KnowledgeEntry[]) => void;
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
  const [showGuide, setShowGuide] = useState(true);
  const [showEntriesTab, setShowEntriesTab] = useState<KnowledgeScope | null>(null);
  const [busy, setBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const nativeShareAvailable = isNativeLibraryShareReady();

  const refresh = async () => {
    const [nextEntries, nextStats] = await Promise.all([
      getAllKnowledgeEntries(),
      getKnowledgeStats(),
    ]);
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

  const handleDelete = async (id: string) => {
    await deleteKnowledgeEntry(id);
    await refresh();
  };

  const ownerEntries = entries.filter(
    (e) =>
      showEntriesTab !== null &&
      e.scope === showEntriesTab &&
      (showEntriesTab === 'private' || e.source === 'owner' || e.source === 'imported')
  );

  const usedBytes = stats?.estimatedBytes ?? 0;
  const budgetBytes = stats?.budgetBytes ?? 1024 * 1024 * 1024;
  const usedPercent = Math.min(100, Math.max(0.4, (usedBytes / budgetBytes) * 100));

  return (
    <section className="rounded-[2rem] border border-[#DCEBFF] bg-white p-6 shadow-[0_8px_28px_rgba(14,96,204,0.05)]">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <BookOpen className="h-5 w-5 text-[#0E7BFF]" />
          <h2 className="text-base font-bold text-[#0B2242]">
            Библиотека знаний и передача
          </h2>
        </div>
        <span className="shrink-0 rounded-full bg-[#EAF3FF] px-3 py-1 text-[11px] font-bold text-[#0E7BFF]">
          Лимит: 1 ГБ
        </span>
      </div>

      <p className="mt-1.5 text-xs leading-relaxed text-[#4A6B94]">
        Знания хранятся в отдельной локальной базе на телефоне (IndexedDB) — обновления APK их не удаляют. Передаётся только обезличенная <b>общая библиотека</b>; ваша <b>личная память</b> остаётся только у вас.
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
          Загрузить и объединить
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

      {/* Просмотр сохранённых владельцем фраз */}
      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() =>
            setShowEntriesTab((prev) => (prev === 'public' ? null : 'public'))
          }
          className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
            showEntriesTab === 'public'
              ? 'bg-[#0E7BFF] text-white'
              : 'bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]'
          }`}
        >
          Выученные общие
        </button>
        <button
          type="button"
          onClick={() =>
            setShowEntriesTab((prev) => (prev === 'private' ? null : 'private'))
          }
          className={`min-h-[38px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
            showEntriesTab === 'private'
              ? 'bg-[#0E7BFF] text-white'
              : 'bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]'
          }`}
        >
          Личная память
        </button>
      </div>

      {showEntriesTab !== null && (
        <div className="mt-3 max-h-60 space-y-2 overflow-y-auto rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-3">
          {ownerEntries.length > 0 ? (
            ownerEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-start justify-between gap-2 rounded-xl bg-white px-3 py-2.5 shadow-2xs"
              >
                <div className="min-w-0 text-xs">
                  <p className="font-bold text-[#0B2242]">«{entry.query}»</p>
                  <p className="mt-0.5 text-[#4A6B94]">{entry.answer}</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleDelete(entry.id)}
                  aria-label="Удалить запись"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#FEF2F2] text-[#DC2626] hover:bg-[#FEE2E2]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          ) : (
            <p className="py-3 text-center text-xs text-[#6B85A6]">
              {showEntriesTab === 'private'
                ? 'Личная память пока пуста. После ответа на главной нажмите «Запомнить ответ» или «Исправить ответ» и выберите «Личная».'
                : 'Собственных общих записей пока нет. Стартовые сценарии уже работают автоматически.'}
            </p>
          )}
        </div>
      )}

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
              <b>1. Как обучать с подтверждением:</b> после любого ответа Алекса на главной нажмите <b>«Запомнить ответ»</b> (если ответ подходит) или <b>«Исправить ответ»</b> (чтобы вписать свой вариант). Затем выберите: <b>Общая библиотека</b> (можно делиться) или <b>Личная память</b> (только для этого телефона).
            </li>
            <li>
              <b>2. Куда сохранять при передаче:</b> нажмите <b>«Передать библиотеку»</b>.{' '}
              {nativeShareAvailable
                ? 'На телефоне откроется системное меню «Поделиться» — выберите Telegram, Google Диск, «Сохранить на телефон» или любой другой сервис.'
                : 'В браузере скачается файл .alexlib.json. В установленном Android APK на этом же месте откроется меню «Поделиться» с Telegram, Google Диском и сохранением на телефон.'}
            </li>
            <li>
              <b>3. Что попадает в файл:</b> только обезличенная <b>общая библиотека</b>. Имя владельца, личные привычки, история бесед и <b>личная память</b> никогда не выгружаются.
            </li>
            <li>
              <b>4. Как загрузить от другого телефона:</b> сохраните полученный файл <code>.alexlib.json</code>, нажмите <b>«Загрузить и объединить»</b> и выберите режим: <b>«Объединить»</b> (сохраняются уникальные знания обоих) или <b>«Только новое»</b> (подтягиваются только свежие изменения).
            </li>
            <li>
              <b>5. Защита и откат:</b> перед каждым объединением проверяется контрольная сумма (SHA-256) и автоматически делается резервная копия. Если что-то пошло не так — нажмите кнопку <b>«Откатить»</b>.
            </li>
            <li>
              <b>6. Размер до 1 ГБ:</b> сейчас в APK вшита чистая стартовая база без повторов и мусора, чтобы не тратить память зря. База рассчитана на рост до <b>1 ГБ</b> (сотни тысяч реальных фраз) — большие проверенные файлы <code>.alexlib.json</code> можно догружать прямо сюда.
            </li>
          </ol>
        )}
      </div>
    </section>
  );
}
