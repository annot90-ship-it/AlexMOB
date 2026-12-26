import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Folder,
  FolderPlus,
  Mic,
  Plus,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  findMatchingCommandPreview,
  getAllCommandDefinitions,
  getAllFolders,
  type CommandDefinition,
  type CommandFolderId,
  type CustomCommandDefinition,
  type CustomCommandFolder,
  type CustomCommandPhrase,
} from '../utils/commandTraining';

interface CommandTrainingModalProps {
  mode?: 'manage' | 'pick';
  targetPhrase?: string;
  customPhrases: CustomCommandPhrase[];
  customFolders?: CustomCommandFolder[];
  customDefs?: CustomCommandDefinition[];
  onAddPhrase: (commandId: string, phrase: string) => void;
  onRemovePhrase: (phraseId: string) => void;
  onCreateFolder?: (title: string, appName: string, packageName?: string) => void;
  onDeleteFolder?: (folderId: string) => void;
  onCreateCommandDef?: (params: {
    folderId: string;
    title: string;
    actionType: 'open_app' | 'click_text' | 'alex_open_chat' | 'alex_read_last_message';
    appName?: string;
    clickTarget?: string;
  }) => void;
  onDeleteCommandDef?: (defId: string) => void;
  onPickCommand?: (command: CommandDefinition) => void;
  onStartDictation?: (
    onResult: (text: string) => void,
    onPartial?: (text: string) => void
  ) => void;
  onStopDictation?: () => void;
  isDictating?: boolean;
  onClose: () => void;
}

export function CommandTrainingModal({
  mode = 'manage',
  targetPhrase = '',
  customPhrases,
  customFolders = [],
  customDefs = [],
  onAddPhrase,
  onRemovePhrase,
  onCreateFolder,
  onDeleteFolder,
  onCreateCommandDef,
  onDeleteCommandDef,
  onPickCommand,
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

  // Состояние создания своей папки с привязкой к приложению
  const [showAddFolder, setShowAddFolder] = useState(false);
  const [folderTitle, setFolderTitle] = useState('');
  const [folderAppName, setFolderAppName] = useState('');
  const [folderPkgName, setFolderPkgName] = useState('');

  // Состояние создания своей команды внутри папки
  const [showAddCmd, setShowAddCmd] = useState(false);
  const [cmdTitle, setCmdTitle] = useState('');
  const [cmdActionType, setCmdActionType] = useState<
    'open_app' | 'click_text' | 'alex_open_chat' | 'alex_read_last_message'
  >('click_text');
  const [cmdTarget, setCmdTarget] = useState('');

  const allFolders = useMemo(() => getAllFolders(customFolders), [customFolders]);
  const allDefs = useMemo(() => getAllCommandDefinitions(customDefs), [customDefs]);

  const onCloseRef = useRef(onClose);
  const onStopDictationRef = useRef(onStopDictation);
  const isDictatingRef = useRef(isDictating);
  const wasDictatingRef = useRef(false);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    onStopDictationRef.current = onStopDictation;
  }, [onStopDictation]);

  useEffect(() => {
    const prev = wasDictatingRef.current;
    isDictatingRef.current = isDictating;
    wasDictatingRef.current = isDictating;
    // Сбрасываем цель диктовки только при реальном завершении записи (true -> false),
    // а не в момент запуска, когда isDictating ещё false.
    if (prev && !isDictating) {
      setDictateTarget(null);
    }
  }, [isDictating]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isDictatingRef.current) {
          onStopDictationRef.current?.();
        }
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Останавливаем диктовку только при реальном закрытии (размонтировании) окна,
      // а не при перерисовке родителя!
      if (isDictatingRef.current) {
        onStopDictationRef.current?.();
      }
    };
  }, []);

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
        ? allDefs.find((d) => d.id === selectedCommandId) ?? null
        : null,
    [selectedCommandId, allDefs]
  );

  const visibleCommands = useMemo(() => {
    const q = searchQuery.trim().toLowerCase().replace(/ё/g, 'е');
    if (q) {
      return allDefs.filter((def) => {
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
    return allDefs.filter((d) => d.folderId === selectedFolder);
  }, [searchQuery, selectedFolder, customByCommand, allDefs]);

  const matchPreview = useMemo(
    () =>
      searchQuery.trim()
        ? findMatchingCommandPreview(searchQuery, customPhrases, customDefs)
        : null,
    [searchQuery, customPhrases, customDefs]
  );

  const handleToggleDictation = (target: 'search' | 'add') => {
    if (!onStartDictation || !onStopDictation) return;
    if (isDictating && dictateTarget === target) {
      onStopDictation();
      setDictateTarget(null);
      return;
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

  const handleCreateFolderSubmit = () => {
    if (!onCreateFolder) return;
    const cleanTitle = folderTitle.trim();
    const cleanApp = folderAppName.trim() || cleanTitle;
    if (!cleanTitle) return;
    onCreateFolder(cleanTitle, cleanApp, folderPkgName.trim() || undefined);
    setFolderTitle('');
    setFolderAppName('');
    setFolderPkgName('');
    setShowAddFolder(false);
  };

  const handleCreateCmdSubmit = () => {
    if (!onCreateCommandDef || !selectedFolder) return;
    const cleanTitle = cmdTitle.trim();
    if (!cleanTitle) return;
    onCreateCommandDef({
      folderId: selectedFolder,
      title: cleanTitle,
      actionType: cmdActionType,
      appName:
        cmdActionType === 'open_app'
          ? cmdTarget.trim() || activeFolderObj?.appName || cleanTitle
          : undefined,
      clickTarget:
        cmdActionType === 'click_text' ? cmdTarget.trim() || cleanTitle : undefined,
    });
    setCmdTitle('');
    setCmdTarget('');
    setShowAddCmd(false);
  };

  const goBack = () => {
    setJustAddedHint(null);
    setNewPhrase('');
    setShowAddCmd(false);
    if (selectedCommand) {
      setSelectedCommandId(null);
    } else if (selectedFolder) {
      setSelectedFolder(null);
    }
  };

  const activeFolderObj = selectedFolder
    ? allFolders.find((f) => f.id === selectedFolder)
    : null;

  const isPickMode = mode === 'pick';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-3 backdrop-blur-xs sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={isPickMode ? 'Выбрать команду для исправления' : 'Команды и обучение'}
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
                    : isPickMode
                      ? 'Выберите нужную команду'
                      : 'Команды и обучение'}
              </h2>
              <p className="truncate text-xs text-[#6B85A6]">
                {isPickMode && targetPhrase
                  ? `Привязка фразы: «${targetPhrase}»`
                  : selectedCommand
                    ? 'Готовые фразы и свои варианты с микрофоном'
                    : activeFolderObj
                      ? activeFolderObj.subtitle
                      : `Папок: ${allFolders.length} · своих фраз: ${customPhrases.length}`}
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
                placeholder={
                  isPickMode ? 'Найти команду по названию…' : 'Проверить или найти фразу…'
                }
                className="min-w-0 flex-1 bg-transparent py-1 text-sm text-[#0B2242] placeholder:text-[#8CA3BF] focus:outline-none"
              />
              {!isPickMode && onStartDictation && (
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
            {!isPickMode && matchPreview && (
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
              {allFolders.map((folder) => {
                const defs = allDefs.filter((d) => d.folderId === folder.id);
                const customCount = defs.reduce(
                  (sum, d) => sum + (customByCommand.get(d.id)?.length ?? 0),
                  0
                );
                return (
                  <div
                    key={folder.id}
                    className="flex items-center gap-2 rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] px-3 py-2.5 transition-colors hover:border-[#B6D5FF] hover:bg-[#EEF5FF]"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedFolder(folder.id)}
                      className="flex min-w-0 flex-1 items-center gap-3 px-1 py-1 text-left"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#E2F0FF] text-[#0E7BFF]">
                        <Folder className="h-5 w-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-bold text-[#0B2242]">
                          {folder.title}
                        </p>
                        <p className="mt-0.5 truncate text-xs text-[#5B779B]">
                          {folder.subtitle}
                        </p>
                        <p className="mt-1 text-[11px] font-medium text-[#6B85A6]">
                          Команд: {defs.length}
                          {customCount > 0 ? ` · своих фраз: ${customCount}` : ''}
                        </p>
                      </div>
                      <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[#6B85A6]" />
                    </button>
                    {!isPickMode && folder.isCustom && onDeleteFolder && (
                      <button
                        type="button"
                        onClick={() => onDeleteFolder(folder.id)}
                        aria-label={`Удалить папку «${folder.title}»`}
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#6B85A6] hover:bg-white hover:text-[#DC2626]"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                );
              })}

              {/* Создание собственной папки с привязкой к приложению */}
              {!isPickMode && onCreateFolder && (
                <div className="pt-2">
                  {!showAddFolder ? (
                    <button
                      type="button"
                      onClick={() => setShowAddFolder(true)}
                      className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-2xl border border-dashed border-[#9EC4F7] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#0E7BFF] transition-colors hover:bg-[#EAF3FF]"
                    >
                      <FolderPlus className="h-4.5 w-4.5" />
                      Добавить свою папку и приложение
                    </button>
                  ) : (
                    <div className="space-y-2.5 rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] p-3.5">
                      <p className="text-xs font-bold text-[#0B2242]">
                        Новая папка команд для приложения
                      </p>
                      <input
                        type="text"
                        value={folderTitle}
                        onChange={(e) => setFolderTitle(e.target.value)}
                        placeholder="Название папки (например: Telegram или Музыка)"
                        className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-sm text-[#0B2242] placeholder:text-[#8CA3BF] focus:border-[#0E7BFF] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={folderAppName}
                        onChange={(e) => setFolderAppName(e.target.value)}
                        placeholder="Какое приложение привязать (например: Telegram)"
                        className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-sm text-[#0B2242] placeholder:text-[#8CA3BF] focus:border-[#0E7BFF] focus:outline-none"
                      />
                      <input
                        type="text"
                        value={folderPkgName}
                        onChange={(e) => setFolderPkgName(e.target.value)}
                        placeholder="Имя пакета Android (необязательно, напр. org.telegram.messenger)"
                        className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-xs font-mono text-[#0B2242] placeholder:font-sans placeholder:text-[#8CA3BF] focus:border-[#0E7BFF] focus:outline-none"
                      />
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={handleCreateFolderSubmit}
                          disabled={!folderTitle.trim()}
                          className="inline-flex min-h-[38px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-45"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Создать папку
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAddFolder(false)}
                          className="min-h-[38px] rounded-xl border border-[#DCEBFF] bg-white px-3 text-xs font-semibold text-[#4A6B94]"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Уровень 2: Список команд в папке или по поиску */}
          {!selectedCommand && (selectedFolder || searchQuery.trim()) && (
            <div className="space-y-2.5">
              {visibleCommands.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#6B85A6]">
                  По фразе «{searchQuery.trim()}» команд не найдено.
                </p>
              ) : (
                visibleCommands.map((def) => {
                  const own = customByCommand.get(def.id) ?? [];
                  const isExecutable = Boolean(def.executableAction);
                  return (
                    <div
                      key={def.id}
                      className="flex items-center gap-2 rounded-2xl border border-[#DCEBFF] bg-white px-3 py-2.5 transition-colors hover:border-[#B6D5FF] hover:bg-[#F5F9FF]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (isPickMode) {
                            onAddPhrase(def.id, targetPhrase);
                            onPickCommand?.(def);
                            onClose();
                            return;
                          }
                          setSelectedFolder(def.folderId);
                          setSelectedCommandId(def.id);
                        }}
                        className="flex min-w-0 flex-1 items-center gap-3 px-1 py-0.5 text-left"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-bold text-[#0B2242]">{def.title}</p>
                          <p className="mt-0.5 text-xs text-[#5B779B]">{def.description}</p>
                          <p className="mt-1 text-[11px] font-medium text-[#6B85A6]">
                            {isPickMode
                              ? isExecutable
                                ? 'Нажмите, чтобы привязать фразу к этому действию'
                                : 'Свободная команда (сохранится как пример)'
                              : `Готовых фраз: ${def.builtInPhrases.length}${
                                  own.length > 0 ? ` · ваших: ${own.length}` : ''
                                }`}
                          </p>
                        </div>
                        <ChevronRight className="h-4.5 w-4.5 shrink-0 text-[#6B85A6]" />
                      </button>
                      {!isPickMode && def.isCustom && onDeleteCommandDef && (
                        <button
                          type="button"
                          onClick={() => onDeleteCommandDef(def.id)}
                          aria-label={`Удалить команду «${def.title}»`}
                          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#6B85A6] hover:bg-[#F3F8FF] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}

              {/* Добавление своей команды внутри выбранной папки */}
              {!isPickMode && selectedFolder && onCreateCommandDef && (
                <div className="pt-2">
                  {!showAddCmd ? (
                    <button
                      type="button"
                      onClick={() => setShowAddCmd(true)}
                      className="flex min-h-[42px] w-full items-center justify-center gap-1.5 rounded-2xl border border-dashed border-[#9EC4F7] bg-[#F5F9FF] px-4 text-xs font-semibold text-[#0E7BFF] hover:bg-[#EAF3FF]"
                    >
                      <Plus className="h-4 w-4" />
                      Добавить свою команду в эту папку
                    </button>
                  ) : (
                    <div className="space-y-2 rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] p-3.5">
                      <p className="text-xs font-bold text-[#0B2242]">
                        Новая команда в папке «{activeFolderObj?.title}»
                      </p>
                      <input
                        type="text"
                        value={cmdTitle}
                        onChange={(e) => setCmdTitle(e.target.value)}
                        placeholder="Название (например: Нажать «Поиск»)"
                        className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                      />
                      <select
                        value={cmdActionType}
                        onChange={(e) =>
                          setCmdActionType(
                            e.target.value as
                              | 'open_app'
                              | 'click_text'
                              | 'alex_open_chat'
                              | 'alex_read_last_message'
                          )
                        }
                        className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-xs text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                      >
                        <option value="click_text">Нажать кнопку по тексту на экране</option>
                        <option value="open_app">Открыть приложение</option>
                        <option value="alex_open_chat">Открыть свой чат по Wi-Fi</option>
                        <option value="alex_read_last_message">Прочитать входящее из чата</option>
                      </select>
                      {(cmdActionType === 'click_text' || cmdActionType === 'open_app') && (
                        <input
                          type="text"
                          value={cmdTarget}
                          onChange={(e) => setCmdTarget(e.target.value)}
                          placeholder={
                            cmdActionType === 'open_app'
                              ? `Название приложения (по умолчанию: ${activeFolderObj?.appName ?? 'из папки'})`
                              : 'Точный текст кнопки на экране (например: Поиск)'
                          }
                          className="w-full rounded-xl border border-[#DCEBFF] bg-white px-3 py-2 text-xs text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                        />
                      )}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={handleCreateCmdSubmit}
                          disabled={!cmdTitle.trim()}
                          className="min-h-[38px] flex-1 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-45"
                        >
                          Сохранить команду
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowAddCmd(false)}
                          className="min-h-[38px] rounded-xl border border-[#DCEBFF] bg-white px-3 text-xs font-semibold text-[#4A6B94]"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Уровень 3: Внутри конкретной команды (режим manage) */}
          {!isPickMode && selectedCommand && (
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
