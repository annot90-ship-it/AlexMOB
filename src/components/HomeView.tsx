import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  History,
  Info,
  Loader2,
  Lock,
  Mic,
  MicOff,
  PencilLine,
  Send,
  Share2,
  Trash2,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ActivationMode,
  ConversationEntry,
  DeviceProfile,
  KnowledgeScope,
  TimerItem,
} from '../types';
import type {
  CommandDefinition,
  CustomCommandDefinition,
  CustomCommandFolder,
  CustomCommandPhrase,
} from '../utils/commandTraining';
import { sortRecentCommandsDesc } from '../utils/wifiProtocol';
import { CommandTrainingModal } from './CommandTrainingModal';
import { RobotMascot } from './RobotMascot';

export interface RecentCommandItem {
  id: string;
  heard: string;
  reply: string;
  timestamp: number;
  origin: 'app' | 'wake' | 'overlay';
}

interface HomeViewProps {
  activeDevice: DeviceProfile;
  activationMode: ActivationMode;
  listeningEnabled: boolean;
  isRecognizing: boolean;
  isDictatingInput: boolean;
  isThinking?: boolean;
  speechNotice?: string | null;
  lastAssistantEntry?: ConversationEntry;
  lastUserQuery?: string;
  recentCommands?: RecentCommandItem[];
  customCommandPhrases?: CustomCommandPhrase[];
  customFolders?: CustomCommandFolder[];
  customDefs?: CustomCommandDefinition[];
  onClearRecentCommands?: () => void;
  onTrainPhraseToCommand?: (commandId: string, phrase: string) => void;
  onRemoveCustomCommandPhrase?: (phraseId: string) => void;
  timers: TimerItem[];
  onChangeActivationMode: (mode: ActivationMode) => void;
  onStartVoice: () => void;
  onStopVoice: () => void;
  qwenOnlyMode?: boolean;
  onToggleQwenOnlyMode?: (enabled: boolean) => void;
  onStartDictation: (
    onResult: (text: string) => void,
    onPartial?: (text: string) => void
  ) => void;
  onStopDictation: () => void;
  onSubmitCommand: (text: string) => void;
  onAckTimer: (timerId: string) => void;
  onForwardTimerNow?: (timerId: string) => void;
  activeSosCapture?: {
    remainingSec: number;
    transcript: string;
    targetCount: number;
  } | null;
  onFinishSosCaptureNow?: () => void;
  onSpeakText: (text: string) => void;
  onStopSpeak: () => void;
  onOpenInfo: () => void;
  onSaveKnowledge?: (query: string, answer: string, scope: KnowledgeScope) => Promise<void>;
}

export function HomeView({
  activeDevice,
  activationMode,
  listeningEnabled,
  isRecognizing,
  isDictatingInput,
  isThinking = false,
  speechNotice,
  lastAssistantEntry,
  lastUserQuery,
  recentCommands = [],
  customCommandPhrases = [],
  customFolders = [],
  customDefs = [],
  onClearRecentCommands,
  onTrainPhraseToCommand,
  onRemoveCustomCommandPhrase,
  timers,
  onChangeActivationMode,
  onStartVoice,
  onStopVoice,
  qwenOnlyMode = false,
  onToggleQwenOnlyMode,
  onStartDictation,
  onStopDictation,
  onSubmitCommand,
  onAckTimer,
  onForwardTimerNow,
  activeSosCapture = null,
  onFinishSosCaptureNow,
  onSpeakText,
  onStopSpeak,
  onOpenInfo,
  onSaveKnowledge,
}: HomeViewProps) {
  const [command, setCommand] = useState('');
  const [teachMode, setTeachMode] = useState<'none' | 'confirm' | 'edit'>('none');
  const [teachAnswer, setTeachAnswer] = useState('');
  const [teachSavedHint, setTeachSavedHint] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pickingHistoryItem, setPickingHistoryItem] = useState<RecentCommandItem | null>(null);
  const [historyTrainedHint, setHistoryTrainedHint] = useState<Record<string, string>>({});
  const dictationBaseRef = useRef('');
  const commandInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const el = commandInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 192)}px`;
  }, [command]);

  const ringingTimers = timers.filter((t) => t.status === 'ringing');

  const submitCurrentCommand = () => {
    const trimmed = command.trim();
    if (!trimmed) return;
    if (isDictatingInput) onStopDictation();
    onSubmitCommand(trimmed);
    setCommand('');
    dictationBaseRef.current = '';
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitCurrentCommand();
  };

  const handleCommandKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitCurrentCommand();
    }
  };

  const handleDictateClick = () => {
    if (isDictatingInput) {
      onStopDictation();
      return;
    }
    dictationBaseRef.current = command.trim();
    onStartDictation(
      (spokenText) => {
        const clean = spokenText.trim();
        if (!clean) return;
        const base = dictationBaseRef.current;
        const next = base ? `${base} ${clean}` : clean;
        setCommand(next);
        dictationBaseRef.current = next;
      },
      (partialText) => {
        const clean = partialText.trim();
        if (!clean) return;
        const base = dictationBaseRef.current;
        setCommand(base ? `${base} ${clean}` : clean);
      }
    );
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col overflow-hidden rounded-[2rem] border border-[#DCEBFF] bg-white shadow-[0_12px_40px_rgba(14,96,204,0.08)]">
      {/* Светло-голубая шапка с роботом и кнопкой «i» */}
      <header className="hero-wave-bg relative flex items-center justify-between gap-4 rounded-b-[2rem] px-5 pt-6 pb-6 sm:px-8">
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <RobotMascot size="lg" />
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-bold tracking-tight text-[#0B2242] sm:text-3xl">
              Ваш Помощник
            </h1>
            <p className="mt-0.5 text-base font-medium text-[#4A6B94] sm:text-lg">
              Всегда рядом!
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenInfo}
          aria-label="Справка и подсказки"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border-2 border-[#A8CEFF] bg-white/85 text-[#0E7BFF] transition-colors hover:border-[#0E7BFF] hover:bg-white"
        >
          <Info className="h-6 w-6" />
        </button>
      </header>

      <div className="flex flex-col items-center px-5 pt-5 pb-7 sm:px-8">
        {/* Подсказка-кнопка */}
        <button
          type="button"
          onClick={() =>
            onSpeakText(
              activationMode === 'auto'
                ? `Нажмите и говорите, или скажите ${activeDevice.assistantName}.`
                : 'Ручной режим включён. Нажмите на большую кнопку и говорите.'
            )
          }
          className="flex w-full items-center gap-3.5 rounded-[1.5rem] border border-[#D4E6FF] bg-[#F5F9FF] px-5 py-4 text-left shadow-[0_6px_20px_rgba(14,96,204,0.06)] transition-colors hover:bg-[#EAF3FF]"
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#E2F0FF] text-[#0E7BFF]">
            <Volume2 className="h-6 w-6" />
          </span>
          <span className="text-base leading-snug font-semibold text-[#0B2242] sm:text-lg">
            {activationMode === 'auto'
              ? 'Нажмите и говорите, или скажите имя помощника'
              : 'Нажмите и говорите (ручной режим)'}
          </span>
        </button>

        {/* Два понятных режима работы */}
        <div className="mt-4 flex w-full max-w-md rounded-2xl bg-[#EAF2FD] p-1">
          <button
            type="button"
            onClick={() => onChangeActivationMode('manual')}
            className={`min-h-[42px] flex-1 whitespace-nowrap rounded-xl px-2 text-xs font-semibold transition-all sm:text-sm ${
              activationMode === 'manual'
                ? 'bg-white text-[#0E7BFF] shadow-xs'
                : 'text-[#4A6B94] hover:text-[#0B2242]'
            }`}
          >
            По нажатию кнопки
          </button>
          <button
            type="button"
            onClick={() => onChangeActivationMode('auto')}
            className={`min-h-[42px] flex-1 whitespace-nowrap rounded-xl px-2 text-xs font-semibold transition-all sm:text-sm ${
              activationMode === 'auto'
                ? 'bg-white text-[#0E7BFF] shadow-xs'
                : 'text-[#4A6B94] hover:text-[#0B2242]'
            }`}
          >
            По имени помощника
          </button>
        </div>

        <button
          type="button"
          onClick={() => onToggleQwenOnlyMode?.(!qwenOnlyMode)}
          className={`mt-3 min-h-[42px] w-full max-w-md rounded-xl border px-4 text-sm font-semibold ${qwenOnlyMode ? 'border-[#0E7BFF] bg-[#0E7BFF] text-white' : 'border-[#C9E0FF] bg-white text-[#4A6B94]'}`}
        >
          {qwenOnlyMode ? 'Только Qwen · включено' : 'Только Qwen · напрямую без библиотеки'}
        </button>

        {/* Активная запись SOS: микрофон остаётся открытым 60 секунд */}
        {activeSosCapture && (
          <div className="mt-4 w-full space-y-2.5 rounded-2xl border-2 border-[#D93025] bg-[#FFF5F5] p-4 shadow-[0_8px_24px_rgba(217,48,37,0.16)]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[#B3261E]">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <span className="text-sm font-bold">
                  SOS отправлен ({activeSosCapture.targetCount}) · слушаю ещё{' '}
                  <span className="font-mono tabular-nums">{activeSosCapture.remainingSec}</span> сек
                </span>
              </div>
              {onFinishSosCaptureNow && (
                <button
                  type="button"
                  onClick={onFinishSosCaptureNow}
                  className="inline-flex min-h-[38px] items-center justify-center rounded-xl bg-[#D93025] px-4 text-xs font-semibold text-white hover:bg-[#B3261E]"
                >
                  Отправить сейчас
                </button>
              )}
            </div>
            <p className="text-xs leading-relaxed text-[#6B2A2A]">
              {activeSosCapture.transcript.trim()
                ? activeSosCapture.transcript.trim()
                : 'Говорите всё, что случилось — микрофон не выключается, я автоматически перешлю всё выбранным помощникам.'}
            </p>
          </div>
        )}

        {/* Срабатывающий таймер (локальный, удалённый или SOS) */}
        {ringingTimers.length > 0 && (
          <div className="mt-4 w-full space-y-3">
            {ringingTimers.map((timer) => {
              const isSos = timer.alertType === 'sos';
              const isRemote = timer.source === 'remote';
              const interval = timer.repeatIntervalSec ?? 30;
              const ringTotal = timer.ringDurationSec ?? 300;
              const elapsedSec = timer.ringStartedAt
                ? Math.max(0, Math.floor((Date.now() - timer.ringStartedAt) / 1000))
                : 0;
              const leftSec = Math.max(0, ringTotal - elapsedSec);
              const leftMin = Math.floor(leftSec / 60);
              const leftRem = String(leftSec % 60).padStart(2, '0');
              return (
                <div
                  key={timer.id}
                  className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center ${
                    isSos
                      ? 'border-[#F29B9B] bg-[#FFF2F2]'
                      : 'border-[#8FC2FF] bg-[#EAF3FF]'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <p
                      className={`text-xs font-semibold ${
                        isSos ? 'text-[#B3261E]' : 'text-[#005CE6]'
                      }`}
                    >
                      {isSos
                        ? `ТРЕВОГА SOS${timer.fromOwnerName ? ` от ${timer.fromOwnerName}` : ''}`
                        : isRemote
                          ? `Срочный таймер${timer.fromOwnerName ? ` от ${timer.fromOwnerName}` : ''}`
                          : `Повтор голосом каждые ${interval} сек`}{' '}
                      · осталось {leftMin}:{leftRem}
                    </p>
                    <p className="text-base font-bold text-[#0B2242]">
                      {timer.label}
                    </p>
                    {timer.sosFollowupText && (
                      <p className="rounded-xl bg-white/80 px-2.5 py-1.5 text-xs leading-relaxed text-[#5C1D1D]">
                        Продолжение: {timer.sosFollowupText}
                      </p>
                    )}
                    {timer.remoteAcknowledgedBy && (
                      <p className="text-xs font-medium text-[#157A3D]">
                        Принял тревогу: {timer.remoteAcknowledgedBy}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    {!isRemote &&
                      !isSos &&
                      !timer.fallbackSent &&
                      onForwardTimerNow &&
                      (timer.fallbackTargetName || timer.fallbackTargetDeviceId) && (
                        <button
                          type="button"
                          onClick={() => onForwardTimerNow(timer.id)}
                          className="inline-flex min-h-[46px] items-center justify-center rounded-xl border border-[#8FC2FF] bg-white px-3.5 text-xs font-semibold text-[#005CE6] hover:bg-[#F5F9FF]"
                        >
                          Переслать сейчас
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() => onAckTimer(timer.id)}
                      className={`inline-flex min-h-[46px] shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 text-sm font-semibold text-white ${
                        isSos
                          ? 'bg-[#D93025] hover:bg-[#B3261E]'
                          : 'bg-[#0E7BFF] hover:bg-[#0066E6]'
                      }`}
                    >
                      <Check className="h-4 w-4" />
                      Услышал
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Крупная центральная кнопка микрофона */}
        <div
          className="my-7 flex select-none flex-col items-center [-webkit-touch-callout:none] sm:my-9"
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="flex h-60 w-60 select-none items-center justify-center rounded-full bg-[#F1F7FF] p-4 [-webkit-touch-callout:none] sm:h-68 sm:w-68">
            <div className="flex h-full w-full select-none items-center justify-center rounded-full bg-[#E3F0FF] p-4 [-webkit-touch-callout:none]">
              <button
                type="button"
                disabled={!listeningEnabled}
                onClick={isRecognizing ? onStopVoice : onStartVoice}
                onContextMenu={(e) => e.preventDefault()}
                aria-label={isRecognizing ? 'Остановить запись' : 'Нажмите и говорите'}
                className={`flex h-full w-full select-none touch-manipulation items-center justify-center rounded-full border-[5px] border-white text-white transition-transform [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] active:scale-95 ${
                  !listeningEnabled
                    ? 'cursor-not-allowed bg-[#9BB6D9]'
                    : isRecognizing
                      ? 'big-mic-orb-active'
                      : 'big-mic-orb hover:brightness-105'
                }`}
              >
                {listeningEnabled ? (
                  <Mic className="pointer-events-none h-20 w-20 sm:h-24 sm:w-24" strokeWidth={2.2} />
                ) : (
                  <MicOff className="pointer-events-none h-20 w-20 sm:h-24 sm:w-24" strokeWidth={2.2} />
                )}
              </button>
            </div>
          </div>

          <p className="mt-3 text-base font-semibold text-[#0B2242]">
            {!listeningEnabled
              ? 'Микрофон выключен'
              : isRecognizing
                ? 'Слушаю… нажмите, чтобы завершить'
                : 'Нажмите один раз и говорите'}
          </p>

          {speechNotice && (
            <p className="mt-2 max-w-sm rounded-xl bg-[#FEF3C7] px-3 py-2 text-center text-xs font-medium text-[#92400E]">
              {speechNotice}
            </p>
          )}
        </div>

        {/* Поле ввода команды/вопроса со встроенной кнопкой микрофона (авторасширение) */}
        <form onSubmit={handleSubmit} className="w-full">
          <div className="flex items-end gap-2 rounded-2xl border border-[#C9E0FF] bg-[#F8FBFF] p-1.5 focus-within:border-[#0E7BFF] focus-within:bg-white">
            <textarea
              ref={commandInputRef}
              rows={1}
              value={command}
              onChange={(e) => {
                setCommand(e.target.value);
                if (!isDictatingInput) {
                  dictationBaseRef.current = e.target.value.trim();
                }
              }}
              onKeyDown={handleCommandKeyDown}
              placeholder={
                isDictatingInput ? 'Говорите… текст появится здесь' : 'Напишите или надиктуйте…'
              }
              className="max-h-48 min-h-[46px] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-3 py-2.5 text-base leading-snug text-[#0B2242] placeholder:text-[#6B85A6] focus:outline-none"
            />
            <button
              type="button"
              onClick={handleDictateClick}
              onContextMenu={(e) => e.preventDefault()}
              aria-label={isDictatingInput ? 'Остановить диктовку' : 'Надиктовать текст в поле'}
              title={isDictatingInput ? 'Остановить диктовку' : 'Надиктовать текст голосом'}
              className={`mb-0.5 flex h-11 w-11 shrink-0 select-none touch-manipulation items-center justify-center rounded-xl transition-colors [-webkit-touch-callout:none] ${
                isDictatingInput
                  ? 'animate-pulse bg-[#DC2626] text-white'
                  : 'bg-[#E5F1FF] text-[#0E7BFF] hover:bg-[#D0E6FF]'
              }`}
            >
              <Mic className="pointer-events-none h-5 w-5" />
            </button>
            <button
              type="submit"
              aria-label="Отправить команду"
              className="mb-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#0E7BFF] text-white transition-colors hover:bg-[#0066E6]"
            >
              <Send className="h-5 w-5" />
            </button>
          </div>
          {isDictatingInput && (
            <p className="mt-1.5 px-1 text-xs font-medium text-[#DC2626]">
              Идёт диктовка… нажмите красный микрофон, чтобы остановить.
            </p>
          )}
        </form>

        {/* Индикатор ожидания ответа от базы знаний или локальной LLM */}
        {isThinking && (
          <div className="mt-4 flex w-full items-center gap-2.5 rounded-2xl border border-[#C9E0FF] bg-[#EAF3FF] px-4 py-3 text-sm font-medium text-[#0B2242]">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#0E7BFF]" />
            <span>Думаю над ответом…</span>
          </div>
        )}

        {/* Последний ответ помощника + обучение с подтверждением владельца */}
        {lastAssistantEntry && (
          <div className="mt-4 w-full space-y-2.5 rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] px-4 py-3.5">
            <div className="flex items-start justify-between gap-3">
              <p className="text-sm leading-relaxed text-[#0B2242]">
                {lastAssistantEntry.text}
              </p>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => onSpeakText(lastAssistantEntry.text)}
                  aria-label="Озвучить ответ"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-[#0E7BFF] hover:bg-[#E2F0FF]"
                >
                  <Volume2 className="h-4.5 w-4.5" />
                </button>
                <button
                  type="button"
                  onClick={onStopSpeak}
                  aria-label="Остановить озвучку"
                  className="flex h-10 w-10 items-center justify-center rounded-xl text-[#4A6B94] hover:bg-[#E2F0FF]"
                >
                  <VolumeX className="h-4.5 w-4.5" />
                </button>
              </div>
            </div>

            {onSaveKnowledge && lastUserQuery && (
              <div className="border-t border-[#DCEBFF] pt-2.5">
                {teachMode === 'none' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setTeachSavedHint(null);
                        setTeachAnswer(lastAssistantEntry.text);
                        setTeachMode('confirm');
                      }}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-white px-3 text-xs font-semibold text-[#0E7BFF] shadow-2xs hover:bg-[#EAF3FF]"
                    >
                      <BookmarkCheck className="h-3.5 w-3.5" />
                      Запомнить ответ
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTeachSavedHint(null);
                        setTeachAnswer(lastAssistantEntry.text);
                        setTeachMode('edit');
                      }}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-xl bg-white px-3 text-xs font-semibold text-[#4A6B94] shadow-2xs hover:bg-[#EAF3FF]"
                    >
                      <PencilLine className="h-3.5 w-3.5" />
                      Исправить ответ
                    </button>
                    {teachSavedHint && (
                      <span className="text-[11px] font-medium text-[#059669]">
                        {teachSavedHint}
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <p className="truncate text-[11px] font-semibold text-[#4A6B94]">
                        На фразу: «{lastUserQuery}»
                      </p>
                      <button
                        type="button"
                        onClick={() => setTeachMode('none')}
                        aria-label="Отменить"
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-[#6B85A6] hover:bg-white"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>

                    {teachMode === 'edit' && (
                      <textarea
                        rows={2}
                        value={teachAnswer}
                        onChange={(e) => setTeachAnswer(e.target.value)}
                        placeholder="Напишите, как Алекс должен отвечать в следующий раз…"
                        className="w-full rounded-xl border border-[#C9E0FF] bg-white px-3 py-2 text-xs text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                      />
                    )}

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          const clean = teachAnswer.trim();
                          if (!clean) return;
                          await onSaveKnowledge(lastUserQuery, clean, 'public');
                          setTeachMode('none');
                          setTeachSavedHint('Сохранено в общую библиотеку');
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6]"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                        В общую библиотеку
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const clean = teachAnswer.trim();
                          if (!clean) return;
                          await onSaveKnowledge(lastUserQuery, clean, 'private');
                          setTeachMode('none');
                          setTeachSavedHint('Сохранено только в личную память');
                        }}
                        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[#C9E0FF] bg-white px-3 text-xs font-semibold text-[#0B2242] hover:bg-[#EAF3FF]"
                      >
                        <Lock className="h-3.5 w-3.5 text-[#0E7BFF]" />
                        В личную память
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* История последних команд и ответов (до 100 записей, новые всегда сверху, без фильтра) */}
        {recentCommands.length > 0 && (
          <div className="mt-3 w-full rounded-2xl border border-[#DCEBFF] bg-white">
            <div className="flex items-center justify-between gap-2 px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => setHistoryOpen((prev) => !prev)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-semibold text-[#31527A]"
              >
                <History className="h-4 w-4 shrink-0 text-[#0E7BFF]" />
                <span className="truncate">
                  История команд ({Math.min(recentCommands.length, 100)} из 100)
                </span>
                {historyOpen ? (
                  <ChevronUp className="ml-auto h-4 w-4 shrink-0 text-[#6B85A6]" />
                ) : (
                  <ChevronDown className="ml-auto h-4 w-4 shrink-0 text-[#6B85A6]" />
                )}
              </button>
              {historyOpen && onClearRecentCommands && (
                <button
                  type="button"
                  onClick={() => {
                    setPickingHistoryItem(null);
                    setHistoryTrainedHint({});
                    onClearRecentCommands();
                  }}
                  aria-label="Очистить историю команд"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[#6B85A6] hover:bg-[#F3F8FF] hover:text-[#DC2626]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {historyOpen && (
              <div className="border-t border-[#EAF2FF] px-3.5 pb-2 pt-1">
                <ul className="max-h-96 divide-y divide-[#EAF2FF] overflow-y-auto">
                  {sortRecentCommandsDesc(recentCommands)
                    .slice(0, 100)
                    .map((item) => {
                      const timeStr = new Date(item.timestamp).toLocaleTimeString('ru-RU', {
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                      const originLabel =
                        item.origin === 'wake'
                          ? 'в фоне'
                          : item.origin === 'overlay'
                            ? 'кнопка'
                            : 'в окне';
                      const trainedMsg = historyTrainedHint[item.id];
                      return (
                        <li key={item.id} className="space-y-1.5 py-2.5">
                          <div className="flex items-center justify-between gap-2 text-[11px] text-[#6B85A6]">
                            <span>
                              {timeStr} · {originLabel}
                            </span>
                            <div className="flex items-center gap-1">
                              {onTrainPhraseToCommand && item.heard && (
                                <button
                                  type="button"
                                  onClick={() => setPickingHistoryItem(item)}
                                  className="inline-flex h-7 items-center gap-1 rounded-lg bg-[#F3F8FF] px-2 text-[11px] font-medium text-[#31527A] hover:bg-[#E2F0FF] hover:text-[#0E7BFF]"
                                >
                                  <Wrench className="h-3 w-3" />
                                  Исправить
                                </button>
                              )}
                              {item.reply && (
                                <button
                                  type="button"
                                  onClick={() => onSpeakText(item.reply)}
                                  aria-label="Озвучить этот ответ"
                                  className="flex h-7 w-7 items-center justify-center rounded-lg text-[#0E7BFF] hover:bg-[#EAF3FF]"
                                >
                                  <Volume2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                          {item.heard && (
                            <p className="text-xs font-medium text-[#0B2242]">
                              <span className="text-[#4A6B94]">Вы: </span>
                              {item.heard}
                            </p>
                          )}
                          {item.reply && (
                            <p className="text-xs leading-relaxed text-[#31527A]">
                              <span className="font-medium text-[#0E7BFF]">Алекс: </span>
                              {item.reply}
                            </p>
                          )}
                          {trainedMsg && (
                            <p className="flex items-center gap-1 text-[11px] font-medium text-[#059669]">
                              <Check className="h-3 w-3" />
                              {trainedMsg}
                            </p>
                          )}
                        </li>
                      );
                    })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* То же самое меню с папками, как в «Команды и обучение», для кнопки «Исправить» */}
      {pickingHistoryItem && onTrainPhraseToCommand && (
        <CommandTrainingModal
          mode="pick"
          targetPhrase={pickingHistoryItem.heard}
          customPhrases={customCommandPhrases}
          customFolders={customFolders}
          customDefs={customDefs}
          onAddPhrase={onTrainPhraseToCommand}
          onRemovePhrase={(id) => onRemoveCustomCommandPhrase?.(id)}
          onPickCommand={(cmd: CommandDefinition) => {
            setHistoryTrainedHint((prev) => ({
              ...prev,
              [pickingHistoryItem.id]: `Привязано к «${cmd.title}»`,
            }));
          }}
          onClose={() => setPickingHistoryItem(null)}
        />
      )}
    </div>
  );
}
