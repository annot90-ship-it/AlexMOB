import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  Mic,
  Plus,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  COMMAND_DEFINITIONS,
  COMMAND_FOLDERS,
  findMatchingCommandPreview,
  type CommandDefinition,
  type CommandFolderId,
  type CustomCommandPhrase,
} from '../utils/commandTraining';

interface CommandTrainingModalProps {
  customPhrases: CustomCommandPhrase[];
  onAddPhrase: (commandId: string, phrase: string) => void;
  onRemovePhrase: (phraseId: string) => void;
  onStartDictation?: (
    onResult: (text: string) => void,
    onPartial?: (text: string) => void
  ) => void;
  onStopDictation?: () => void;
  isDictating?: boolean;
  onClose: () => void;
}

export function CommandTrainingModal({
  customPhrases,
  onAddPhrase,
  onRemovePhrase,
  onStartDictation,
  onStopDictation,
  isDictating = false,
  onClose,
}: CommandTrainingModalProps) {
  const [selectedFolder, setSelectedFolder] = useState<CommandFolderId | null>(null);
  const [selectedCommandId, setSelectedCommandId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [newPhrase, setNewPhrase] = useState('');
  const [dictateTarget, setDictateTarget] = useState<'search' | 'add' | null>(null);
  const [justAddedHint, setJustAddedHint] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onStopDictation?.();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      onStopDictation?.();
    };
  }, [onClose, onStopDictation]);

  useEffect(() => {
    if (!isDictating && dictateTarget !== null) {
      setDictateTarget(null);
    }
  }, [isDictating, dictateTarget]);

  const customByCommand = useMemo(() => {
    const map = new Map<string, CustomCommandPhrase[]>();
    for (const item of customPhrases) {
      const list = map.get(item.commandId) ?? [];
      list.push(item);
      map.set(item.commandId, list);
    }
    return map;
  }, [customPhrases]);

  const selectedCommand: CommandDefinition | null = useMemo(
    () =>
      selectedCommandId
        ? COMMAND_DEFINITIONS.find((d) => d.id === selectedCommandId) ?? null
        : null,
    [selectedCommandId]
  );

  const visibleCommands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/ё/g, 'е');
    if (q) {
      return COMMAND_DEFINITIONS.filter((def) => {
        const own = customByCommand.get(def.id) ?? [];
        const hay = [
          def.title,
          def.description,
          ...def.builtInPhrases,
          ...own.map((o) => o.phrase),
        ]
          .join(' ')
          .toLowerCase()
          .replace(/ё/g, 'е');
        return hay.includes(q);
      });
    }
    if (!selectedFolder) return [];
    return COMMAND_DEFINITIONS.filter((d) => d.folderId === selectedFolder);
  }, [searchQuery, selectedFolder, customByCommand]);

  const matchPreview = useMemo(
    () =>
      searchQuery.trim()
        ? findMatchingCommandPreview(searchQuery, customPhrases)
        : null,
    [searchQuery, customPhrases]
  );

  const handleToggleDictation = (target: 'search' | 'add') => {
    if (!onStartDictation || !onStopDictation) return;
    if (isDictating && dictateTarget === target) {
      onStopDictation();
      setDictateTarget(null);
      return;
    }
    if (isDictating) {
      onStopDictation();
    }
    setDictateTarget(target);
    onStartDictation(
      (result) => {
        if (target === 'search') {
          setSearchQuery(result);
        } else {
          setNewPhrase(result);
        }
        setDictateTarget(null);
      },
      (partial) => {
        if (target === 'search') {
          setSearchQuery(partial);
        } else {
          setNewPhrase(partial);
        }
      }
    );
  };

  const handleSavePhrase = () => {
    if (!selectedCommand) return;
    const clean = newPhrase.trim();
    if (!clean) return;
    onAddPhrase(selectedCommand.id, clean);
    setNewPhrase('');
    setJustAddedHint(`Добавлено: «${clean}»`);
    window.setTimeout(() => setJustAddedHint(null), 2600);
  };

  const goBack = () => {
    setJustAddedHint(null);
    setNewPhrase('');
    if (selectedCommand) {
      setSelectedCommandId(null);
    } else if (selectedFolder) {
      setSelectedFolder(null);
    }
  };

  const activeFolderObj = selectedFolder
    ? COMMAND_FOLDERS.find((f) => f.id === selectedFolder)
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-3 backdrop-blur-xs sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Команды и обучение"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-[2rem] border border-[#DCEBFF] bg-white shadow-[0_24px_60px_rgba(11,34,66,0.22)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Шапка проводника */}
        <div className="flex items-center justify-between gap-2 border-b border-[#EAF2FF] px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {(selectedFolder || selectedCommand) && (
              <button
                type="button"
                onClick={goBack}
                aria-label="Назад к папкам"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-base font-bold text-[#0B2242]">
                {selectedCommand
                  ? selectedCommand.title
                  : activeFolderObj
                    ? activeFolderObj.title
                    : 'Команды и обучение'}
              </h2>
              <p className="truncate text-xs text-[#6B85A6]">
                {selectedCommand
                  ? 'Готовые фразы и свои варианты с микрофоном'
                  : activeFolderObj
                    ? activeFolderObj.subtitle
                    : `Папки команд · своих фраз: ${customPhrases.length}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F3F8FF] text-[#4A6B94] hover:bg-[#E2F0FF]"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        </div>

        {/* Поиск и живая проверка фразы (на уровне папок/списка) */}
        {!selectedCommand && (
          <div className="border-b border-[#EAF2FF] bg-[#F8FBFF] px-4 py-3">
            <div className="flex items-center gap-2 rounded-2xl border border-[#DCEBFF] bg-white px-3 py-1.5">
              <Search className="h-4 w-4 shrink-0 text-[#6B85A6]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Проверить или найти фразу…"
                className="min-w-0 flex-1 bg-transparent py-1 text-sm text-[#0B2242] placeholder:text-[#8CA3BF] focus:outline-none"
              />
              {onStartDictation && (
                <button
                  type="button"
                  onClick={() => handleToggleDictation('search')}
                  aria-label={
                    isDictating && dictateTarget === 'search'
                      ? 'Остановить проверку голосом'
                      : 'Проверить фразу голосом'
                  }
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                    isDictating && dictateTarget === 'search'
                      ? 'bg-[#DC2626] text-white'
                      : 'bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]'
                  }`}
                >
                  {isDictating && dictateTarget === 'search' ? (
                    <Square className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Mic className="h-4 w-4" />
                  )}
                </button>
              )}
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Очистить поиск"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[#6B85A6] hover:bg-[#F3F8FF]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>
            {matchPreview && (
              <p className="mt-2 px-1 text-xs font-medium text-[#059669]">
                Точное совпадение ({matchPreview.kind === 'custom' ? 'ваша фраза' : 'встроенная'}):{' '}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedFolder(matchPreview.command.folderId);
                    setSelectedCommandId(matchPreview.command.id);
                  }}
                  className="underline"
                >
                  {matchPreview.command.title}
                </button>
              </p>
            )}
          </div>
        )}

        {/* Основное содержимое */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {/* Уровень 1: Папки */}
          {!selectedCommand && !selectedFolder && !searchQuery.trim() && (
            <div className="space-y-2.5">
              {COMMAND_FOLDERS.map((folder) => {
                const defs = COMMAND_DEFINITIONS.filter((d) => d.folderId === folder.id);
                const customCount = defs.reduce(
                  (sum, d) => sum + (customByCommand.get(d.id)?.length ?? 0),
                  0
                );
                return (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => setSelectedFolder(folder.id)}
                    className="flex w-full items-center gap-3 rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] px-4 py-3.5 text-left transition-colors hover:border-[#B6D5FF] hover:bg-[#EEF5FF]"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#E2F0FF] text-[#0E7BFF]">
                      <Folder className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-[#0B2242]">{folder.title}</p>
                      <p className="mt-0.5 text-xs text-[#5B779B]">{folder.subtitle}</p>
                      <p className="mt-1 text-[11px] font-medium text-[#6B85A6]">
                        Команд: {defs.length}
                        {customCount > 0 ? ` · своих фраз: ${customCount}` : ''}
                      </p>
                    </div>
                    <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[#6B85A6]" />
                  </button>
                );
              })}
            </div>
          )}

          {/* Уровень 2: Список команд в папке или по поиску */}
          {!selectedCommand && (selectedFolder || searchQuery.trim()) && (
            <div className="space-y-2.5">
              {visibleCommands.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#6B85A6]">
                  По фразе «{searchQuery.trim()}» команд не найдено. Откройте нужную папку и добавьте эту фразу как свой вариант.
                </p>
              ) : (
                visibleCommands.map((def) => {
                  const own = customByCommand.get(def.id) ?? [];
                  return (
                    <button
                      key={def.id}
                      type="button"
                      onClick={() => {
                        setSelectedFolder(def.folderId);
                        setSelectedCommandId(def.id);
                      }}
                      className="flex w-full items-center gap-3 rounded-2xl border border-[#DCEBFF] bg-white px-4 py-3 text-left transition-colors hover:border-[#B6D5FF] hover:bg-[#F5F9FF]"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-[#0B2242]">{def.title}</p>
                        <p className="mt-0.5 text-xs text-[#5B779B]">{def.description}</p>
                        <p className="mt-1 text-[11px] font-medium text-[#6B85A6]">
                          Готовых фраз: {def.builtInPhrases.length}
                          {own.length > 0 ? ` · ваших: ${own.length}` : ''}
                        </p>
                      </div>
                      <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[#6B85A6]" />
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* Уровень 3: Внутри конкретной команды */}
          {selectedCommand && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] px-4 py-3">
                <p className="text-sm leading-relaxed text-[#0B2242]">
                  {selectedCommand.description}
                </p>
                {!selectedCommand.executableAction && (
                  <p className="mt-1.5 text-xs text-[#5B779B]">
                    Эта команда использует свободный текст (название программы, число или вопрос). Свои фразы здесь сохраняются как заметка-пример.
                  </p>
                )}
              </div>

              {/* Поле добавления своей фразы с клавиатурой и микрофоном */}
              <div className="space-y-2 rounded-2xl border border-[#C9E0FF] bg-white p-3.5">
                <label className="block text-xs font-bold text-[#0B2242]">
                  Добавить свой вариант (текстом или голосом)
                </label>
                <p className="text-[11px] text-[#6B85A6]">
                  Нажмите микрофон, произнесите команду и посмотрите, как именно её перевёл телефон. Сохраните этот вариант — Алекс будет понимать именно его (даже в фоне).
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newPhrase}
                    onChange={(e) => setNewPhrase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSavePhrase();
                    }}
                    placeholder="Например: про лесний тикток"
                    className="min-w-0 flex-1 rounded-xl border border-[#DCEBFF] bg-[#F8FBFF] px-3 py-2 text-sm text-[#0B2242] placeholder:text-[#8CA3BF] focus:border-[#0E7BFF] focus:outline-none"
                  />
                  {onStartDictation && (
                    <button
                      type="button"
                      onClick={() => handleToggleDictation('add')}
                      aria-label={
                        isDictating && dictateTarget === 'add'
                          ? 'Остановить запись варианта'
                          : 'Надиктовать вариант команды'
                      }
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${
                        isDictating && dictateTarget === 'add'
                          ? 'bg-[#DC2626] text-white'
                          : 'bg-[#EEF5FF] text-[#0E7BFF] hover:bg-[#DCEBFF]'
                      }`}
                    >
                      {isDictating && dictateTarget === 'add' ? (
                        <Square className="h-4 w-4 fill-current" />
                      ) : (
                        <Mic className="h-4.5 w-4.5" />
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSavePhrase}
                    disabled={!newPhrase.trim()}
                    className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white transition-colors hover:bg-[#0066E6] disabled:opacity-45"
                  >
                    <Plus className="h-4 w-4" />
                    Добавить
                  </button>
                </div>
                {isDictating && dictateTarget === 'add' && (
                  <p className="text-xs font-medium text-[#DC2626]">
                    Слушаю… скажите команду так, как обычно её произносите.
                  </p>
                )}
                {justAddedHint && (
                  <p className="flex items-center gap-1 text-xs font-medium text-[#059669]">
                    <Check className="h-3.5 w-3.5" />
                    {justAddedHint}
                  </p>
                )}
              </div>

              {/* Ваши добавленные фразы */}
              <div>
                <h3 className="mb-2 text-xs font-bold text-[#31527A]">
                  Ваши варианты ({(customByCommand.get(selectedCommand.id) ?? []).length})
                </h3>
                {(customByCommand.get(selectedCommand.id) ?? []).length === 0 ? (
                  <p className="rounded-xl border border-dashed border-[#C9E0FF] bg-[#F8FBFF] px-3 py-2.5 text-xs text-[#6B85A6]">
                    Пока нет своих фраз. Можно надиктовать первую выше.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {(customByCommand.get(selectedCommand.id) ?? []).map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#C9E0FF] bg-[#EEF5FF] px-3 py-2"
                      >
                        <span className="min-w-0 text-sm font-medium text-[#0B2242]">
                          «{item.phrase}»
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemovePhrase(item.id)}
                          aria-label={`Удалить вариант «${item.phrase}»`}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#6B85A6] hover:bg-white hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Встроенные фразы */}
              <div>
                <h3 className="mb-2 text-xs font-bold text-[#31527A]">
                  Встроенные варианты ({selectedCommand.builtInPhrases.length})
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {selectedCommand.builtInPhrases.map((phrase) => (
                    <span
                      key={phrase}
                      className="rounded-xl border border-[#DCEBFF] bg-[#F5F9FF] px-2.5 py-1 text-xs text-[#31527A]"
                    >
                      «{phrase}»
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
