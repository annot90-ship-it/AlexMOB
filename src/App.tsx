import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Home, MessageCircle, Settings } from 'lucide-react';
import { CallOverlay } from './components/CallOverlay';
import { ChatView } from './components/ChatView';
import { HomeView } from './components/HomeView';
import { InfoModal } from './components/InfoModal';
import { SettingsView } from './components/SettingsView';
import {
  createDemoPeer,
  createInitialState,
  OFFLINE_GUIDES,
} from './data/defaults';
import type {
  ActiveCall,
  AppSettings,
  CallType,
  ChatMessage,
  ConversationEntry,
  DeviceProfile,
  MediaAttachment,
  PersistedState,
  PolitenessLevel,
  TabId,
  TimerItem,
} from './types';
import { ALEX_WIFI_PROTOCOL_VERSION } from './utils/wifiProtocol';
import {
  createAssistantRuntime,
  findOfflineGuide,
  findTargetDevice,
  formatPoliteMessage,
  parseTimerCommand,
} from './utils/commandTools';
import {
  createRussianRecognizer,
  speakRussian,
  stopSpeaking,
  type NightSpeakMode,
  type SpeechRecognitionLike,
} from './utils/speech';
import { loadAppState, saveAppState } from './utils/storage';

const NAV_ITEMS: { id: TabId; label: string; icon: typeof Home }[] = [
  { id: 'home', label: 'Главная', icon: Home },
  { id: 'chat', label: 'Чат', icon: MessageCircle },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

export function App() {
  const [state, setState] = useState<PersistedState>(() => loadAppState());
  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [isDictatingInput, setIsDictatingInput] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [scanStatusText, setScanStatusText] = useState<string | null>(null);

  const recognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const dictRecognizerRef = useRef<SpeechRecognitionLike | null>(null);

  const { engine } = useMemo(() => createAssistantRuntime(OFFLINE_GUIDES), []);

  useEffect(() => {
    saveAppState(state);
  }, [state]);

  const activeDevice = useMemo(
    () =>
      state.devices.find((d) => d.id === state.settings.activeDeviceId) ??
      state.devices[0],
    [state.devices, state.settings.activeDeviceId]
  );

  const resolveNightMode = useCallback(
    (forceFirst = false): NightSpeakMode => {
      if (!state.settings.nightMode) return 'day';
      if (forceFirst || !state.settings.nightReplied) return 'whisper_first';
      return 'quiet_reply';
    },
    [state.settings.nightMode, state.settings.nightReplied]
  );

  const speakForDevice = useCallback(
    (device: DeviceProfile, text: string, forceFirst = false) => {
      if (!state.settings.speakerEnabled) return;
      const mode = resolveNightMode(forceFirst);
      speakRussian(text, device.voice, mode);
    },
    [state.settings.speakerEnabled, resolveNightMode]
  );

  const appendHistory = useCallback(
    (entry: Omit<ConversationEntry, 'id' | 'timestamp'>) => {
      setState((prev) => ({
        ...prev,
        history: [
          {
            ...entry,
            id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: Date.now(),
          },
          ...prev.history,
        ].slice(0, 50),
      }));
    },
    []
  );

  const handleScanWifi = useCallback(() => {
    if (!state.settings.wifiListening) {
      setScanStatusText('Сначала включите «Приём сообщений по Wi-Fi» в настройках.');
      return;
    }
    setScanStatusText(
      'В браузере прямой поиск других телефонов по Wi-Fi ограничен защитой браузера. Настоящий поиск появится в Android-версии. Ниже можно открыть тестовый чат для проверки.'
    );
  }, [state.settings.wifiListening]);

  const handleAddDemoPeer = useCallback(() => {
    setState((prev) => {
      if (prev.peers.some((p) => p.id === 'peer-demo-1')) return prev;
      return {
        ...prev,
        peers: [...prev.peers, createDemoPeer()],
      };
    });
    setScanStatusText(null);
  }, []);

  const handleSendMessage = useCallback(
    (
      toDeviceId: string,
      rawText: string,
      politeness: PolitenessLevel,
      attachment?: MediaAttachment,
      explicitKind?: ChatMessage['kind']
    ) => {
      const target = state.peers.find((d) => d.id === toDeviceId);
      if (!target || !target.allowed) return;

      const spokenText =
        explicitKind === 'voice_note'
          ? 'Голосовое сообщение'
          : formatPoliteMessage(activeDevice, target, rawText, politeness);

      const kind: ChatMessage['kind'] =
        explicitKind ??
        (attachment
          ? attachment.mimeType.startsWith('image/')
            ? 'image'
            : attachment.mimeType.startsWith('video/')
              ? 'video'
              : 'audio'
          : 'text');

      const msg: ChatMessage = {
        id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        fromDeviceId: activeDevice.id,
        toDeviceId: target.id,
        kind,
        rawText,
        spokenText,
        politeness,
        timestamp: Date.now(),
        delivered: true,
        announced: state.settings.wifiListening,
        protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
        attachment,
      };

      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, msg],
      }));

      if (state.settings.wifiListening && kind !== 'voice_note') {
        speakForDevice(target, spokenText, true);
      }
    },
    [state.peers, state.settings.wifiListening, activeDevice, speakForDevice]
  );

  const handleStartCall = useCallback(
    (toDeviceId: string, type: CallType) => {
      const callee = state.peers.find((d) => d.id === toDeviceId);
      if (!callee || !callee.allowed) return;

      const call: ActiveCall = {
        id: `call-${Date.now()}`,
        fromDeviceId: activeDevice.id,
        toDeviceId: callee.id,
        type,
        status: 'ringing_incoming',
        startedAt: Date.now(),
        micMuted: !state.settings.micEnabled,
        speakerMuted: !state.settings.speakerEnabled,
        audioOutput: 'speaker', // по умолчанию громкая связь
        cameraFacing: 'user', // по умолчанию фронтальная камера
        videoEnabled: type === 'video',
      };

      setActiveCall(call);

      const callerLabel = activeDevice.ownerName.trim() || activeDevice.assistantName;
      const greet = callee.ownerGreeting.trim()
        ? `${callee.ownerGreeting.trim()}, `
        : '';
      const announceText =
        type === 'video'
          ? `${greet}вам видеозвонок от ${callerLabel}. Ответить?`
          : `${greet}с вами хочет связаться ${callerLabel}. Ответить?`;

      speakForDevice(callee, announceText, true);
    },
    [
      state.peers,
      state.settings.micEnabled,
      state.settings.speakerEnabled,
      activeDevice,
      speakForDevice,
    ]
  );

  const handleAcceptCall = useCallback(() => {
    setActiveCall((prev) =>
      prev ? { ...prev, status: 'connected', connectedAt: Date.now() } : null
    );
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, nightReplied: true },
    }));
    speakForDevice(activeDevice, 'Соединяю.', false);
  }, [activeDevice, speakForDevice]);

  const handleDeclineCall = useCallback(
    (reason: string) => {
      if (!activeCall) return;
      const caller = activeDevice;
      const callee = state.peers.find((d) => d.id === activeCall.toDeviceId);
      if (callee) {
        const calleeLabel = callee.ownerName.trim() || callee.assistantName;
        const feedback = `${calleeLabel} отклонил ${
          activeCall.type === 'video' ? 'видеозвонок' : 'звонок'
        }: ${reason}.`;
        setState((prev) => ({
          ...prev,
          messages: [
            ...prev.messages,
            {
              id: `msg-call-${Date.now()}`,
              fromDeviceId: callee.id,
              toDeviceId: caller.id,
              kind: 'call_event',
              rawText: feedback,
              spokenText: feedback,
              politeness: 'polite',
              timestamp: Date.now(),
              delivered: true,
              announced: true,
              protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
            },
          ],
        }));
        speakForDevice(caller, feedback);
      }
      setActiveCall(null);
    },
    [activeCall, activeDevice, state.peers, speakForDevice]
  );

  const handleEndCall = useCallback(() => {
    if (!activeCall) return;
    const callee = state.peers.find((d) => d.id === activeCall.toDeviceId);
    if (callee) {
      const text = `${activeCall.type === 'video' ? 'Видеозвонок' : 'Звонок'} завершён.`;
      setState((prev) => ({
        ...prev,
        messages: [
          ...prev.messages,
          {
            id: `msg-end-${Date.now()}`,
            fromDeviceId: activeDevice.id,
            toDeviceId: callee.id,
            kind: 'call_event',
            rawText: text,
            spokenText: text,
            politeness: 'short',
            timestamp: Date.now(),
            delivered: true,
            announced: false,
            protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
          },
        ],
      }));
    }
    setActiveCall(null);
    stopSpeaking();
  }, [activeCall, state.peers, activeDevice.id]);

  // Таймеры с голосовым повтором 10 -> 20 -> 30 сек до подтверждения
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      let speechToTrigger: string | null = null;
      const greet = activeDevice.ownerGreeting.trim()
        ? `${activeDevice.ownerGreeting.trim()}, `
        : '';

      setState((prev) => {
        let changed = false;
        const nextTimers = prev.timers.map((timer): TimerItem => {
          if (timer.status === 'running') {
            changed = true;
            if (timer.remainingSec <= 1) {
              speechToTrigger = `${greet}таймер: ${timer.label}. Вы услышали?`;
              return {
                ...timer,
                remainingSec: 0,
                status: 'ringing',
                repeatStep: 0,
                nextRepeatInSec: 10,
              };
            }
            return { ...timer, remainingSec: timer.remainingSec - 1 };
          }
          if (timer.status === 'ringing') {
            changed = true;
            if (timer.nextRepeatInSec <= 1) {
              const nextStep = Math.min(2, timer.repeatStep + 1);
              const nextGap = nextStep === 1 ? 20 : 30;
              speechToTrigger = `Повторяю: ${timer.label}. Пожалуйста, подтвердите.`;
              return {
                ...timer,
                repeatStep: nextStep,
                nextRepeatInSec: nextGap,
              };
            }
            return { ...timer, nextRepeatInSec: timer.nextRepeatInSec - 1 };
          }
          return timer;
        });

        return changed ? { ...prev, timers: nextTimers } : prev;
      });

      if (speechToTrigger) {
        speakForDevice(activeDevice, speechToTrigger, true);
      }
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [activeDevice, speakForDevice]);

  const handleAckTimer = useCallback(
    (timerId: string) => {
      setState((prev) => ({
        ...prev,
        timers: prev.timers.map((t) =>
          t.id === timerId ? { ...t, status: 'done', remainingSec: 0 } : t
        ),
        settings: { ...prev.settings, nightReplied: true },
      }));
      speakForDevice(activeDevice, 'Хорошо, повторять больше не буду.');
    },
    [activeDevice, speakForDevice]
  );

  // Обработка команд голосом и текстом через AssistantEngine
  const handleCommand = useCallback(
    (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;

      const nextNightPhase: NightSpeakMode = state.settings.nightMode
        ? 'quiet_reply'
        : 'day';
      if (state.settings.nightMode && !state.settings.nightReplied) {
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, nightReplied: true },
        }));
      }

      const reply = (text: string, source: ConversationEntry['source'] = 'local') => {
        appendHistory({
          role: 'assistant',
          speakerName: activeDevice.assistantName,
          text,
          source,
          nightPhase: nextNightPhase,
        });
        if (state.settings.speakerEnabled) {
          speakRussian(text, activeDevice.voice, nextNightPhase);
        }
      };

      let cleaned = trimmed;
      const wakeName = activeDevice.assistantName.trim().toLowerCase();
      if (wakeName && cleaned.toLowerCase().startsWith(wakeName)) {
        cleaned = cleaned.slice(wakeName.length).replace(/^[\s,.:!?-]+/, '');
      }
      if (!cleaned) {
        reply('Да, слушаю.');
        return;
      }

      const lower = cleaned.toLowerCase();

      // Управление активным звонком голосом
      if (activeCall) {
        if (lower.includes('возьми трубку') || lower.includes('свяжи') || lower.includes('ответь')) {
          handleAcceptCall();
          return;
        }
        if (lower.includes('не хочу') || lower.includes('занят') || lower.includes('отклон')) {
          handleDeclineCall('сейчас нет времени на общение');
          return;
        }
        if (
          lower.includes('внутренний динамик') ||
          lower.includes('убери громкую') ||
          lower.includes('на ухо') ||
          lower.includes('обычный динамик')
        ) {
          setActiveCall((p) => (p ? { ...p, audioOutput: 'earpiece' } : null));
          reply('Переключил на внутренний динамик.');
          return;
        }
        if (lower.includes('громкую связь') || lower.includes('громкая связь')) {
          setActiveCall((p) => (p ? { ...p, audioOutput: 'speaker' } : null));
          reply('Включил громкую связь.');
          return;
        }
        if (lower.includes('задняя камера') || lower.includes('тыловая камера')) {
          setActiveCall((p) => (p ? { ...p, cameraFacing: 'environment' } : null));
          reply('Включил заднюю камеру.');
          return;
        }
        if (lower.includes('передняя камера') || lower.includes('фронтальная камера')) {
          setActiveCall((p) => (p ? { ...p, cameraFacing: 'user' } : null));
          reply('Включил переднюю камеру.');
          return;
        }
        if (lower.includes('переключи камеру')) {
          setActiveCall((p) =>
            p
              ? {
                  ...p,
                  cameraFacing: p.cameraFacing === 'user' ? 'environment' : 'user',
                }
              : null
          );
          reply('Переключил камеру.');
          return;
        }
        if (lower.includes('выключи микрофон')) {
          setActiveCall((p) => (p ? { ...p, micMuted: true } : null));
          reply('Микрофон выключен.');
          return;
        }
        if (lower.includes('включи микрофон')) {
          setActiveCall((p) => (p ? { ...p, micMuted: false } : null));
          reply('Микрофон включён.');
          return;
        }
        if (lower.includes('выключи динамик') || lower.includes('выключи звук')) {
          setActiveCall((p) => (p ? { ...p, speakerMuted: true } : null));
          return;
        }
        if (lower.includes('включи динамик') || lower.includes('включи звук')) {
          setActiveCall((p) => (p ? { ...p, speakerMuted: false } : null));
          reply('Звук включён.');
          return;
        }
        if (lower.includes('заверши') || lower.includes('положи трубку')) {
          handleEndCall();
          reply('Звонок завершён.');
          return;
        }
      }

      // Подтверждение таймера
      const ringing = state.timers.filter((t) => t.status === 'ringing');
      if (
        ringing.length > 0 &&
        (lower.includes('услышал') || lower.includes('стоп') || lower.includes('хватит'))
      ) {
        ringing.forEach((t) => handleAckTimer(t.id));
        return;
      }

      // Звонки найденным собеседникам
      if (lower.includes('видеозвонок') || lower.includes('позвони по видео')) {
        const target = findTargetDevice(cleaned, state.peers, activeDevice.id);
        if (target) {
          handleStartCall(target.id, 'video');
          return;
        }
      }
      if (lower.startsWith('позвони') || lower.includes('свяжись с')) {
        const target = findTargetDevice(cleaned, state.peers, activeDevice.id);
        if (target) {
          handleStartCall(target.id, 'audio');
          return;
        }
      }

      // Передача сообщения в чат
      if (
        lower.startsWith('передай') ||
        lower.startsWith('скажи') ||
        lower.startsWith('напиши') ||
        lower.startsWith('отправь')
      ) {
        const target = findTargetDevice(cleaned, state.peers, activeDevice.id);
        if (target) {
          const messageBody = cleaned
            .replace(/^(передай|скажи|напиши|отправь)\s+\S+[\s,:-]*/i, '')
            .trim();
          if (messageBody) {
            handleSendMessage(target.id, messageBody, state.settings.politenessDefault);
            setActiveTab('chat');
            return;
          }
        }
      }

      // Таймер
      const parsedTimer = parseTimerCommand(cleaned);
      if (parsedTimer) {
        const timer: TimerItem = {
          id: `timer-${Date.now()}`,
          label: parsedTimer.label,
          durationSec: parsedTimer.durationSec,
          remainingSec: parsedTimer.durationSec,
          status: 'running',
          repeatStep: 0,
          nextRepeatInSec: 10,
          createdAt: Date.now(),
        };
        setState((prev) => ({ ...prev, timers: [timer, ...prev.timers] }));
        reply(`Поставил таймер: ${parsedTimer.label}. Озвучу голосом.`);
        return;
      }

      // Калькулятор
      if (
        lower.includes('сколько будет') ||
        lower.includes('посчитай') ||
        /[0-9]\s*[+\-*/×÷]/.test(lower) ||
        lower.includes('плюс') ||
        lower.includes('минус') ||
        lower.includes('умнож') ||
        lower.includes('раздел')
      ) {
        const result = engine.invokeTool('calculator', cleaned);
        if (result) {
          reply(result, 'tool');
          return;
        }
      }

      // Офлайн-подсказки
      const guide = findOfflineGuide(cleaned, OFFLINE_GUIDES);
      if (guide) {
        const guideAnswer = engine.invokeTool('helper', cleaned);
        if (guideAnswer) {
          reply(guideAnswer, 'tool');
          return;
        }
      }

      reply(
        'В локальной базе точной подсказки нет. Нажмите значок «i» в правом верхнем углу, чтобы открыть безопасный короткий поиск.',
        'web_hint'
      );
    },
    [
      state.settings.nightMode,
      state.settings.nightReplied,
      state.settings.speakerEnabled,
      state.settings.politenessDefault,
      state.timers,
      state.peers,
      activeDevice,
      activeCall,
      appendHistory,
      engine,
      handleAcceptCall,
      handleDeclineCall,
      handleEndCall,
      handleAckTimer,
      handleStartCall,
      handleSendMessage,
    ]
  );

  const handleStartVoice = useCallback(() => {
    if (!state.settings.listeningEnabled || !state.settings.micEnabled) return;
    const recognizer = createRussianRecognizer();
    if (!recognizer) {
      appendHistory({
        role: 'assistant',
        speakerName: activeDevice.assistantName,
        text: 'Голосовой ввод в этом браузере недоступен — напишите команду в поле ниже.',
        source: 'local',
      });
      return;
    }

    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) {
        handleCommand(transcript);
      }
    };
    recognizer.onerror = () => setIsRecognizing(false);
    recognizer.onend = () => setIsRecognizing(false);

    recognizerRef.current = recognizer;
    setIsRecognizing(true);
    try {
      recognizer.start();
    } catch {
      setIsRecognizing(false);
    }
  }, [
    state.settings.listeningEnabled,
    state.settings.micEnabled,
    activeDevice.assistantName,
    appendHistory,
    handleCommand,
  ]);

  const handleStopVoice = useCallback(() => {
    try {
      recognizerRef.current?.stop();
    } catch {
      // уже остановлен
    }
    setIsRecognizing(false);
  }, []);

  const handleStartDictation = useCallback((onResult: (text: string) => void) => {
    const recognizer = createRussianRecognizer();
    if (!recognizer) return;
    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) onResult(transcript);
    };
    recognizer.onerror = () => setIsDictatingInput(false);
    recognizer.onend = () => setIsDictatingInput(false);
    dictRecognizerRef.current = recognizer;
    setIsDictatingInput(true);
    try {
      recognizer.start();
    } catch {
      setIsDictatingInput(false);
    }
  }, []);

  const handleStopDictation = useCallback(() => {
    try {
      dictRecognizerRef.current?.stop();
    } catch {
      // уже остановлен
    }
    setIsDictatingInput(false);
  }, []);

  const handleUpdateDevice = useCallback(
    (deviceId: string, patch: Partial<DeviceProfile>) => {
      setState((prev) => ({
        ...prev,
        devices: prev.devices.map((d) =>
          d.id === deviceId ? { ...d, ...patch } : d
        ),
      }));
    },
    []
  );

  const handleUpdateSettings = useCallback((patch: Partial<AppSettings>) => {
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...patch },
    }));
  }, []);

  const handleResetAllData = useCallback(() => {
    stopSpeaking();
    setActiveCall(null);
    setScanStatusText(null);
    setState(createInitialState());
  }, []);

  const lastAssistantEntry = state.history.find((h) => h.role === 'assistant');

  const calleePeer = activeCall
    ? state.peers.find((d) => d.id === activeCall.toDeviceId) ?? activeDevice
    : null;

  return (
    <div className="flex min-h-screen flex-col bg-[#F4F8FF] text-[#0B2242]">
      {/* Верхняя навигация для компьютеров (ровно 3 пункта) */}
      <header className="hidden border-b border-[#DCEBFF] bg-white/90 px-6 py-3 backdrop-blur-md lg:block">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className="text-lg font-bold tracking-tight text-[#0B2242] whitespace-nowrap"
          >
            Ваш Помощник
          </button>

          <nav className="flex items-center gap-2" aria-label="Основная навигация">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex min-h-[42px] items-center gap-2 whitespace-nowrap rounded-2xl px-4 text-sm font-semibold transition-colors ${
                    isActive
                      ? 'bg-[#E6F1FF] text-[#0E7BFF]'
                      : 'text-[#4A6B94] hover:bg-[#F3F8FF] hover:text-[#0B2242]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          <span className="text-xs font-medium text-[#4A6B94] whitespace-nowrap">
            {activeDevice.assistantName}
          </span>
        </div>
      </header>

      {/* Рабочая область: в разделе «Чат» на телефоне без зазора над нижней панелью */}
      <main
        className={`min-w-0 flex-1 ${
          activeTab === 'chat'
            ? 'p-0 pb-[72px] lg:px-8 lg:pb-0'
            : 'px-4 pt-4 pb-24 sm:px-6 lg:px-8 lg:py-7'
        }`}
      >
        {activeTab === 'home' && (
          <HomeView
            activeDevice={activeDevice}
            activationMode={state.settings.activationMode}
            listeningEnabled={state.settings.listeningEnabled && state.settings.micEnabled}
            isRecognizing={isRecognizing}
            isDictatingInput={isDictatingInput}
            lastAssistantEntry={lastAssistantEntry}
            timers={state.timers}
            onChangeActivationMode={(mode) =>
              handleUpdateSettings({ activationMode: mode })
            }
            onStartVoice={handleStartVoice}
            onStopVoice={handleStopVoice}
            onStartDictation={handleStartDictation}
            onStopDictation={handleStopDictation}
            onSubmitCommand={handleCommand}
            onAckTimer={handleAckTimer}
            onSpeakText={(text) => speakForDevice(activeDevice, text)}
            onStopSpeak={stopSpeaking}
            onOpenInfo={() => setShowInfo(true)}
          />
        )}

        {activeTab === 'chat' && (
          <ChatView
            activeDevice={activeDevice}
            peers={state.peers}
            messages={state.messages}
            wifiListening={state.settings.wifiListening}
            politenessDefault={state.settings.politenessDefault}
            onScanWifi={handleScanWifi}
            onAddDemoPeer={handleAddDemoPeer}
            onTogglePeerAllowed={(peerId) => {
              setState((prev) => ({
                ...prev,
                peers: prev.peers.map((p) =>
                  p.id === peerId ? { ...p, allowed: !p.allowed } : p
                ),
              }));
            }}
            onChangePoliteness={(level) =>
              handleUpdateSettings({ politenessDefault: level })
            }
            onSendMessage={handleSendMessage}
            onStartCall={handleStartCall}
            onSpeakAsDevice={(deviceId, text) => {
              const target =
                state.peers.find((d) => d.id === deviceId) ?? activeDevice;
              speakForDevice(target, text);
            }}
            scanStatusText={scanStatusText}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            devices={state.devices}
            settings={state.settings}
            onSelectActiveDevice={(deviceId) =>
              handleUpdateSettings({ activeDeviceId: deviceId })
            }
            onUpdateDevice={handleUpdateDevice}
            onUpdateSettings={handleUpdateSettings}
            onTestVoice={(device, mode, text) =>
              speakRussian(text, device.voice, mode)
            }
            onResetAllData={handleResetAllData}
          />
        )}
      </main>

      {/* Нижняя панель из 3 разделов — плотно примыкает к чату без зазора */}
      <nav
        aria-label="Нижняя навигация"
        className="pb-safe fixed right-0 bottom-0 left-0 z-40 grid h-[72px] grid-cols-3 items-stretch border-t border-[#DCEBFF] bg-white px-2 lg:hidden"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`relative flex flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                isActive ? 'bg-[#EAF3FF] text-[#0E7BFF]' : 'text-[#5C738F]'
              }`}
            >
              <Icon className="h-6 w-6" />
              <span className="text-xs font-semibold">{item.label}</span>
              {isActive && (
                <span className="absolute bottom-1 h-1 w-10 rounded-full bg-[#0E7BFF]" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Окно справки по кнопке (i) */}
      {showInfo && (
        <InfoModal
          guides={OFFLINE_GUIDES}
          trustedDomains={state.settings.trustedDomains}
          onClose={() => setShowInfo(false)}
          onSpeakText={(text) => speakForDevice(activeDevice, text)}
        />
      )}

      {/* Полноэкранный экран звонка с переключением внутренний динамик <-> громкая связь */}
      {activeCall && calleePeer && (
        <CallOverlay
          call={activeCall}
          caller={activeDevice}
          callee={calleePeer}
          onAccept={handleAcceptCall}
          onDecline={handleDeclineCall}
          onEnd={handleEndCall}
          onToggleMic={() =>
            setActiveCall((p) => (p ? { ...p, micMuted: !p.micMuted } : null))
          }
          onToggleSpeakerMute={() =>
            setActiveCall((p) =>
              p ? { ...p, speakerMuted: !p.speakerMuted } : null
            )
          }
          onToggleAudioOutput={() =>
            setActiveCall((p) =>
              p
                ? {
                    ...p,
                    audioOutput: p.audioOutput === 'earpiece' ? 'speaker' : 'earpiece',
                  }
                : null
            )
          }
          onToggleCameraFacing={() =>
            setActiveCall((p) =>
              p
                ? {
                    ...p,
                    cameraFacing: p.cameraFacing === 'user' ? 'environment' : 'user',
                  }
                : null
            )
          }
          onToggleVideo={() =>
            setActiveCall((p) =>
              p ? { ...p, videoEnabled: !p.videoEnabled } : null
            )
          }
        />
      )}
    </div>
  );
}

export default App;
