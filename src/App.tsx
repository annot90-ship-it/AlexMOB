import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Home, MessageCircle, Settings } from 'lucide-react';
import { CallOverlay } from './components/CallOverlay';
import { ChatView } from './components/ChatView';
import { HomeView, type RecentCommandItem } from './components/HomeView';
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
  KnowledgeScope,
  MediaAttachment,
  PersistedState,
  PolitenessLevel,
  TabId,
  TimerItem,
} from './types';
import {
  buildPublicLibraryBundle,
  findKnowledgeReply,
  importPublicLibraryJson,
  initializeKnowledgeStore,
  saveOwnerKnowledgePair,
} from './utils/knowledgeStore';
import {
  ALEX_WIFI_PROTOCOL_VERSION,
  base64ToBlob,
  blobToBase64,
  parseWifiPacket,
  sortRecentCommandsDesc,
  wrapWifiPacket,
} from './utils/wifiProtocol';
import {
  connectManualNativeWifiPeer,
  discoverNativeWifiPeers,
  getNativeWifiLocalAddress,
  isNativeFileStreamAvailable,
  isNativeWifiAvailable,
  openNativeReceivedFile,
  pickAndSendNativeWifiFile,
  sendNativeWifiPacket,
  startNativeWifiServer,
  stopNativeWifiServer,
  subscribeNativeWifiEvents,
  type WifiPeerDiscovered,
} from './utils/nativeWifi';
import { LocalWifiRtcSession, type RtcSignalPayload } from './utils/wifiRtc';
import {
  clickAccessibilityText,
  DEFAULT_FLOATING_BUTTON_CONFIG,
  clampFloatingButtonConfig,
  performAccessibilityGlobalAction,
  performAccessibilitySwipe,
  setNativeFloatingButtonConfig,
} from './utils/accessibility';
import { generateLocalReply, unloadLocalModel } from './utils/nativeLlm';
import {
  clearRecentNativeWakeLog,
  configureNativeWake,
  enterNativeStandby,
  getRecentNativeWakeLog,
  isNativeWakeAvailable,
  isNativeWakeChargingOnly,
  subscribeWakeEvents,
  type NativeWakeLogItem,
} from './utils/wake';
import {
  createAssistantRuntime,
  detectUnsupportedInAppAction,
  findInstalledAppByQuery,
  findOfflineGuide,
  findTargetDevice,
  formatPoliteMessage,
  isExplicitGuideRequest,
  isUnmatchedPhoneControlCommand,
  matchSmallTalkReply,
  parseGlobalNavCommand,
  parseLearnCommand,
  parseCloseAndOpenAppCommand,
  parseOpenAppCommand,
  parseOpenOwnChatCommand,
  parsePowerCommand,
  parseReadChatCommand,
  parseScreenClickCommand,
  parseTimerCommand,
  parsePageSwipeCommand,
  parseSequentialCommands,
} from './utils/commandTools';
import {
  addCustomCommandPhrase,
  createCustomCommandDef,
  createCustomFolder,
  deleteCustomCommandDef,
  deleteCustomFolder,
  loadCustomCommandDefs,
  loadCustomCommands,
  loadCustomFolders,
  matchCustomCommand,
  removeCustomCommandPhrase,
  syncCustomCommandsToNative,
  type CustomCommandDefinition,
  type CustomCommandFolder,
  type CustomCommandPhrase,
} from './utils/commandTraining';
import {
  cancelNativeSpeech,
  createRussianRecognizer,
  isNativeAppsReady,
  isNativeSpeechReady,
  launchAndroidApp,
  listInstalledAndroidApps,
  speakRussian,
  startNativeSpeech,
  stopNativeSpeech,
  stopSpeaking,
  subscribeNativeSpeech,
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
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [scanStatusText, setScanStatusText] = useState<string | null>(null);
  const [isThinking, setIsThinking] = useState(false);
  const [lastUserQuery, setLastUserQuery] = useState<string>('');
  const [wakeLog, setWakeLog] = useState<NativeWakeLogItem[]>(() =>
    getRecentNativeWakeLog()
  );
  const [customCommandPhrases, setCustomCommandPhrases] = useState<CustomCommandPhrase[]>(
    () => loadCustomCommands()
  );
  const [customFolders, setCustomFolders] = useState<CustomCommandFolder[]>(() =>
    loadCustomFolders()
  );
  const [customDefs, setCustomDefs] = useState<CustomCommandDefinition[]>(() =>
    loadCustomCommandDefs()
  );
  const [localWifiAddress, setLocalWifiAddress] = useState<{ ip: string; port: number } | null>(
    null
  );
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const rtcSessionRef = useRef<LocalWifiRtcSession | null>(null);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const wifiObjectUrlsRef = useRef<Set<string>>(new Set());

  const handleAddCustomCommandPhrase = useCallback(
    (commandId: string, phrase: string) => {
      const next = addCustomCommandPhrase(commandId, phrase, customDefs);
      setCustomCommandPhrases(next);
    },
    [customDefs]
  );

  const handleRemoveCustomCommandPhrase = useCallback(
    (phraseId: string) => {
      const next = removeCustomCommandPhrase(phraseId, customDefs);
      setCustomCommandPhrases(next);
    },
    [customDefs]
  );

  const handleCreateCustomFolder = useCallback(
    (title: string, appName: string, packageName?: string) => {
      const res = createCustomFolder(title, appName, packageName);
      setCustomFolders(res.folders);
      setCustomDefs(res.defs);
      syncCustomCommandsToNative(customCommandPhrases, res.defs);
    },
    [customCommandPhrases]
  );

  const handleDeleteCustomFolder = useCallback((folderId: string) => {
    const res = deleteCustomFolder(folderId);
    setCustomFolders(res.folders);
    setCustomDefs(res.defs);
    setCustomCommandPhrases(res.phrases);
  }, []);

  const handleCreateCustomCommandDef = useCallback(
    (params: {
      folderId: string;
      title: string;
      actionType: 'open_app' | 'click_text' | 'alex_open_chat' | 'alex_read_last_message';
      appName?: string;
      clickTarget?: string;
    }) => {
      const next = createCustomCommandDef(params);
      setCustomDefs(next);
    },
    []
  );

  const handleDeleteCustomCommandDef = useCallback((defId: string) => {
    const res = deleteCustomCommandDef(defId);
    setCustomDefs(res.defs);
    setCustomCommandPhrases(res.phrases);
  }, []);

  useEffect(() => {
    syncCustomCommandsToNative(customCommandPhrases, customDefs);
  }, [customCommandPhrases, customDefs]);

  const refreshWakeLog = useCallback(() => {
    setWakeLog(getRecentNativeWakeLog());
  }, []);

  // Живое обновление истории команд при возврате, фокусе и каждые 2 сек на главной вкладке
  useEffect(() => {
    refreshWakeLog();
    const onRefresh = () => {
      if (document.visibilityState === 'visible') {
        refreshWakeLog();
      }
    };
    window.addEventListener('focus', onRefresh);
    window.addEventListener('pageshow', onRefresh);
    document.addEventListener('visibilitychange', onRefresh);
    return () => {
      window.removeEventListener('focus', onRefresh);
      window.removeEventListener('pageshow', onRefresh);
      document.removeEventListener('visibilitychange', onRefresh);
    };
  }, [refreshWakeLog]);

  useEffect(() => {
    if (activeTab !== 'home') return;
    const id = window.setInterval(refreshWakeLog, 2000);
    return () => window.clearInterval(id);
  }, [activeTab, refreshWakeLog]);

  // Синхронизируем настройки синей плавающей кнопки микрофона с нативным Android-слоем
  useEffect(() => {
    const cfg = clampFloatingButtonConfig(
      state.settings.floatingButton ?? DEFAULT_FLOATING_BUTTON_CONFIG
    );
    setNativeFloatingButtonConfig(cfg);
  }, [state.settings.floatingButton]);

  useEffect(() => {
    activeCallRef.current = activeCall;
    if (rtcSessionRef.current && activeCall) {
      rtcSessionRef.current.setMicMuted(activeCall.micMuted);
      rtcSessionRef.current.setVideoEnabled(activeCall.videoEnabled);
    }
  }, [activeCall]);

  useEffect(() => {
    const urls = wifiObjectUrlsRef.current;
    return () => {
      rtcSessionRef.current?.close();
      rtcSessionRef.current = null;
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
    };
  }, []);

  useEffect(() => {
    initializeKnowledgeStore()
      .catch(() => {
        // Остаёмся на безопасном наборе ответов без падения
      });
  }, []);

  const recognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const dictRecognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const speechModeRef = useRef<'command' | 'dictation' | null>(null);
  const speechTimeoutRef = useRef<number | null>(null);
  const noticeTimeoutRef = useRef<number | null>(null);
  const dictCallbacksRef = useRef<{
    onResult: (text: string) => void;
    onPartial?: (text: string) => void;
  } | null>(null);
  const handleCommandRef = useRef<(rawInput: string) => Promise<void>>(async () => {});
  const conversationHistoryRef = useRef<ConversationEntry[]>(state.history);
  const lastCommandReplyRef = useRef<string | null>(null);
  const startVoiceRef = useRef<() => void>(() => {});
  const seenIncomingIdsRef = useRef<Set<string>>(
    new Set(state.messages.map((m) => m.id))
  );
  const timersRef = useRef<TimerItem[]>(state.timers);
  const peersRef = useRef<DeviceProfile[]>(state.peers);
  const handleSendMessageRef = useRef<
    (toDeviceId: string, rawText: string, politeness: PolitenessLevel) => void
  >(() => {});

  useEffect(() => {
    timersRef.current = state.timers;
  }, [state.timers]);

  useEffect(() => {
    peersRef.current = state.peers;
  }, [state.peers]);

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
    (
      device: DeviceProfile,
      text: string,
      forceFirst = false,
      onEnd?: () => void
    ) => {
      if (!state.settings.speakerEnabled) {
        onEnd?.();
        return;
      }
      const mode = resolveNightMode(forceFirst);
      speakRussian(text, device.voice, mode, onEnd);
    },
    [state.settings.speakerEnabled, resolveNightMode]
  );

  const showSpeechNotice = useCallback((text: string) => {
    setSpeechNotice(text);
    if (noticeTimeoutRef.current) window.clearTimeout(noticeTimeoutRef.current);
    noticeTimeoutRef.current = window.setTimeout(() => {
      setSpeechNotice(null);
      noticeTimeoutRef.current = null;
    }, 5500);
  }, []);

  const clearSpeechTimeout = useCallback(() => {
    if (speechTimeoutRef.current) {
      window.clearTimeout(speechTimeoutRef.current);
      speechTimeoutRef.current = null;
    }
  }, []);

  const resetAllSpeech = useCallback((cancelNative = true) => {
    clearSpeechTimeout();
    speechModeRef.current = null;
    dictCallbacksRef.current = null;
    if (recognizerRef.current) {
      try {
        recognizerRef.current.stop();
      } catch {
        // уже остановлен
      }
      recognizerRef.current = null;
    }
    if (dictRecognizerRef.current) {
      try {
        dictRecognizerRef.current.stop();
      } catch {
        // уже остановлен
      }
      dictRecognizerRef.current = null;
    }
    if (cancelNative) {
      cancelNativeSpeech();
    }
    setIsRecognizing(false);
    setIsDictatingInput(false);
  }, [clearSpeechTimeout]);

  // Гарантированный сброс активного микрофона/диктовки при переключении вкладок (Главная ↔ Чат ↔ Настройки)
  useEffect(() => {
    resetAllSpeech(true);
  }, [activeTab, resetAllSpeech]);

  useEffect(() => {
    return () => {
      clearSpeechTimeout();
      if (noticeTimeoutRef.current) window.clearTimeout(noticeTimeoutRef.current);
      stopSpeaking();
      cancelNativeSpeech();
    };
  }, [clearSpeechTimeout]);

  // Подписка на события нативного Android SpeechRecognizer
  useEffect(() => {
    return subscribeNativeSpeech((event, value) => {
      const mode = speechModeRef.current;
      if (event === 'ready') {
        setSpeechNotice(null);
        return;
      }
      if (event === 'partial') {
        if (mode === 'dictation' && value) {
          dictCallbacksRef.current?.onPartial?.(value);
        }
        return;
      }
      if (event === 'result') {
        clearSpeechTimeout();
        if (mode === 'dictation' && value) {
          dictCallbacksRef.current?.onResult(value);
        } else if (mode === 'command' && value) {
          handleCommandRef.current(value);
        }
        return;
      }
      if (event === 'error') {
        clearSpeechTimeout();
        if (value) showSpeechNotice(value);
        return;
      }
      if (event === 'end') {
        clearSpeechTimeout();
        speechModeRef.current = null;
        dictCallbacksRef.current = null;
        setIsRecognizing(false);
        setIsDictatingInput(false);
      }
    });
  }, [clearSpeechTimeout, showSpeechNotice]);

  // Синхронизация фоновой службы отклика с переключателем режима «По имени помощника»
  useEffect(() => {
    if (!isNativeWakeAvailable()) return;
    const shouldListenWake =
      state.settings.activationMode === 'auto' &&
      state.settings.listeningEnabled &&
      state.settings.micEnabled;
    const chargingOnly = isNativeWakeChargingOnly();
    configureNativeWake(
      shouldListenWake,
      activeDevice.assistantName.trim() || 'Алекс',
      chargingOnly,
      activeDevice.voice.presetId,
      0.9,
      state.settings.wakeSensitivity
    );
  }, [
    state.settings.activationMode,
    state.settings.listeningEnabled,
    state.settings.micEnabled,
    activeDevice.assistantName,
    activeDevice.voice.presetId,
    state.settings.wakeSensitivity,
  ]);

  // Подписка на события пробуждения из фоновой службы AlexWakeWordService
  useEffect(() => {
    return subscribeWakeEvents((type, command) => {
      refreshWakeLog();
      if (type === 'command' && command.trim()) {
        handleCommandRef.current(command);
        return;
      }
      if (type === 'wake') {
        setActiveTab('home');
        startVoiceRef.current();
      }
    });
  }, [refreshWakeLog]);

  const appendHistory = useCallback(
    (entry: Omit<ConversationEntry, 'id' | 'timestamp'>) => {
      const nextEntry: ConversationEntry = {
        ...entry,
        id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
      };
      conversationHistoryRef.current = [nextEntry, ...conversationHistoryRef.current].slice(0, 200);
      setState((prev) => ({ ...prev, history: conversationHistoryRef.current }));
    },
    []
  );

  const upsertDiscoveredPeer = useCallback(
    (peer: WifiPeerDiscovered) => {
      if (peer.deviceId === activeDevice.id) return;
      setState((prev) => {
        const idx = prev.peers.findIndex(
          (p) => p.id === peer.deviceId || (p.ip === peer.ip && p.port === peer.port)
        );
        if (idx >= 0) {
          const updated = prev.peers.slice();
          updated[idx] = {
            ...updated[idx],
            assistantName: peer.assistantName || updated[idx].assistantName,
            ownerName: peer.ownerName || updated[idx].ownerName,
            ownerGreeting: peer.ownerGreeting ?? updated[idx].ownerGreeting,
            online: true,
            ip: peer.ip,
            port: peer.port,
            isNativePeer: true,
          };
          return { ...prev, peers: updated };
        }
        const created: DeviceProfile = {
          id: peer.deviceId,
          assistantName: peer.assistantName || 'Алекс',
          ownerName: peer.ownerName || '',
          ownerGreeting: peer.ownerGreeting || '',
          online: true,
          allowed: true,
          avatarKind: 'robot',
          voice: activeDevice.voice,
          ip: peer.ip,
          port: peer.port,
          isNativePeer: true,
        };
        return { ...prev, peers: [...prev.peers, created] };
      });
    },
    [activeDevice.id, activeDevice.voice]
  );

  // Запуск локального Wi-Fi-сервера в Android APK и подписка на входящие пакеты
  useEffect(() => {
    if (!isNativeWifiAvailable() || !state.settings.wifiListening) {
      stopNativeWifiServer();
      setLocalWifiAddress(null);
      return;
    }

    startNativeWifiServer(activeDevice);
    const addr = getNativeWifiLocalAddress();
    if (addr) setLocalWifiAddress(addr);

    const unsubscribe = subscribeNativeWifiEvents((ev) => {
      if (ev.type === 'peer_found') {
        upsertDiscoveredPeer(ev.peer);
        setScanStatusText(`Найден помощник: ${ev.peer.assistantName} (${ev.peer.ip})`);
        return;
      }
      if (ev.type === 'status') {
        setScanStatusText(ev.text);
        const refreshed = getNativeWifiLocalAddress();
        if (refreshed) setLocalWifiAddress(refreshed);
        return;
      }
      if (ev.type === 'error') {
        setScanStatusText(ev.text);
        return;
      }
      if (ev.type === 'file_send_start') {
        const { info } = ev;
        const targetPeer = state.peers.find((p) => p.ip === info.peerIp);
        const kind: ChatMessage['kind'] = info.mimeType.startsWith('image/')
          ? 'image'
          : info.mimeType.startsWith('video/')
            ? 'video'
            : info.mimeType.startsWith('audio/')
              ? 'audio'
              : 'file';
        const msg: ChatMessage = {
          id: info.transferId,
          fromDeviceId: activeDevice.id,
          toDeviceId: targetPeer?.id ?? `peer-${info.peerIp ?? 'wifi'}`,
          kind,
          rawText: `Файл: ${info.fileName}`,
          spokenText: `Отправка файла: ${info.fileName}`,
          politeness: 'short',
          timestamp: info.timestamp ?? Date.now(),
          delivered: false,
          announced: true,
          protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
          attachment: {
            name: info.fileName,
            mimeType: info.mimeType,
            url: '',
            sizeBytes: Math.max(0, info.size),
            transferId: info.transferId,
            transferProgress: 0,
            transferState: 'sending',
          },
        };
        setState((prev) =>
          prev.messages.some((m) => m.id === msg.id)
            ? prev
            : { ...prev, messages: [...prev.messages, msg] }
        );
        return;
      }
      if (ev.type === 'file_received') {
        const { info } = ev;
        const kind: ChatMessage['kind'] = info.mimeType.startsWith('image/')
          ? 'image'
          : info.mimeType.startsWith('video/')
            ? 'video'
            : info.mimeType.startsWith('audio/')
              ? 'audio'
              : 'file';
        const isDone = Boolean(info.localPath);
        setState((prev) => {
          const existing = prev.messages.find((m) => m.id === info.transferId);
          if (existing) {
            return {
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === info.transferId
                  ? {
                      ...m,
                      delivered: isDone,
                      attachment: {
                        name: info.fileName,
                        mimeType: info.mimeType,
                        url: m.attachment?.url ?? '',
                        sizeBytes: Math.max(0, info.size),
                        localPath: info.localPath ?? m.attachment?.localPath,
                        transferId: info.transferId,
                        transferProgress: isDone ? 100 : (m.attachment?.transferProgress ?? 0),
                        transferState: isDone ? 'done' : 'receiving',
                      },
                    }
                  : m
              ),
            };
          }
          const msg: ChatMessage = {
            id: info.transferId,
            fromDeviceId: info.senderId || `peer-${info.peerIp ?? 'wifi'}`,
            toDeviceId: activeDevice.id,
            kind,
            rawText: `Файл: ${info.fileName}`,
            spokenText: `Файл: ${info.fileName}`,
            politeness: 'short',
            timestamp: info.timestamp ?? Date.now(),
            delivered: isDone,
            announced: state.settings.wifiListening,
            protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
            attachment: {
              name: info.fileName,
              mimeType: info.mimeType,
              url: '',
              sizeBytes: Math.max(0, info.size),
              localPath: info.localPath,
              transferId: info.transferId,
              transferProgress: isDone ? 100 : 0,
              transferState: isDone ? 'done' : 'receiving',
            },
          };
          return { ...prev, messages: [...prev.messages, msg] };
        });
        return;
      }
      if (ev.type === 'file_sent') {
        const { info } = ev;
        setState((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === info.transferId
              ? {
                  ...m,
                  delivered: true,
                  attachment: m.attachment
                    ? {
                        ...m.attachment,
                        sizeBytes: info.size >= 0 ? info.size : m.attachment.sizeBytes,
                        transferProgress: 100,
                        transferState: 'done',
                      }
                    : m.attachment,
                }
              : m
          ),
        }));
        return;
      }
      if (ev.type === 'file_progress') {
        const { progress } = ev;
        setState((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === progress.transferId || m.attachment?.transferId === progress.transferId
              ? {
                  ...m,
                  delivered: progress.state === 'done' ? true : m.delivered,
                  attachment: m.attachment
                    ? {
                        ...m.attachment,
                        sizeBytes:
                          progress.total > 0 ? progress.total : m.attachment.sizeBytes,
                        transferProgress: progress.percent,
                        transferState:
                          progress.state === 'done'
                            ? 'done'
                            : progress.state === 'error'
                              ? 'error'
                              : progress.direction === 'receive'
                                ? 'receiving'
                                : 'sending',
                        transferError: progress.error,
                      }
                    : m.attachment,
                }
              : m
          ),
        }));
        return;
      }
      if (ev.type === 'packet') {
        const parsed = parseWifiPacket(ev.rawJson);
        if (!parsed || !parsed.compatible) return;
        const { envelope } = parsed;
        if (envelope.senderId === activeDevice.id) return;
        const p = envelope.payload;

        if (envelope.type === 'hello') {
          upsertDiscoveredPeer({
            deviceId: String(p.deviceId || envelope.senderId),
            assistantName: String(p.assistantName || envelope.senderName || 'Алекс'),
            ownerName: String(p.ownerName || ''),
            ownerGreeting: String(p.ownerGreeting || ''),
            ip: String(p.ip || ev.fromIp),
            port: Number(p.port || 47381),
          });
          return;
        }

        if (envelope.type === 'chat_message') {
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: envelope.senderId,
            toDeviceId: activeDevice.id,
            kind: 'text',
            rawText: String(p.rawText || p.spokenText || ''),
            spokenText: String(p.spokenText || p.rawText || ''),
            politeness: (p.politeness as PolitenessLevel) || 'polite',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: state.settings.wifiListening,
            protocolVersion: envelope.protocolVersion,
          };
          setState((prev) =>
            prev.messages.some((m) => m.id === msg.id)
              ? prev
              : { ...prev, messages: [...prev.messages, msg] }
          );
          return;
        }

        if (envelope.type === 'file_transfer') {
          const base64 = typeof p.base64 === 'string' ? p.base64 : '';
          const mimeType =
            typeof p.mimeType === 'string' ? p.mimeType : 'application/octet-stream';
          let url = '';
          if (base64) {
            try {
              const blob = base64ToBlob(base64, mimeType);
              url = URL.createObjectURL(blob);
              wifiObjectUrlsRef.current.add(url);
            } catch {
              url = '';
            }
          }
          const kind = (p.kind as ChatMessage['kind']) || 'file';
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: envelope.senderId,
            toDeviceId: activeDevice.id,
            kind,
            rawText: String(p.rawText || p.name || 'Файл'),
            spokenText: String(p.spokenText || p.name || 'Файл'),
            politeness: 'short',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: state.settings.wifiListening,
            protocolVersion: envelope.protocolVersion,
            attachment: {
              name: String(p.name || 'file'),
              mimeType,
              url,
              sizeBytes: Number(p.sizeBytes || 0),
              durationSec: typeof p.durationSec === 'number' ? p.durationSec : undefined,
            },
          };
          setState((prev) =>
            prev.messages.some((m) => m.id === msg.id)
              ? prev
              : { ...prev, messages: [...prev.messages, msg] }
          );
          return;
        }

        if (envelope.type === 'library_share') {
          const bundleJson = typeof p.bundleJson === 'string' ? p.bundleJson : '';
          const entryCount = typeof p.entryCount === 'number' ? p.entryCount : 0;
          if (!bundleJson) return;
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: envelope.senderId,
            toDeviceId: activeDevice.id,
            kind: 'library_share',
            rawText: `Общая библиотека знаний (${entryCount} записей)`,
            spokenText: `${envelope.senderName} поделился общей библиотекой (${entryCount} записей).`,
            politeness: 'polite',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: state.settings.wifiListening,
            protocolVersion: envelope.protocolVersion,
            libraryShare: {
              bundleJson,
              entryCount,
              senderName: envelope.senderName,
              accepted: false,
            },
          };
          setState((prev) =>
            prev.messages.some((m) => m.id === msg.id)
              ? prev
              : { ...prev, messages: [...prev.messages, msg] }
          );
          return;
        }

        if (envelope.type === 'call_invite') {
          const callId = String(p.callId || `call-${Date.now()}`);
          const callType: CallType = p.callType === 'video' ? 'video' : 'audio';
          const incomingCall: ActiveCall = {
            id: callId,
            fromDeviceId: envelope.senderId,
            toDeviceId: activeDevice.id,
            type: callType,
            status: 'ringing_incoming',
            startedAt: Date.now(),
            micMuted: !state.settings.micEnabled,
            speakerMuted: !state.settings.speakerEnabled,
            audioOutput: 'speaker',
            cameraFacing: 'user',
            videoEnabled: callType === 'video',
          };
          setActiveCall(incomingCall);
          speakForDevice(
            activeDevice,
            `${envelope.senderName} звонит вам${callType === 'video' ? ' по видеосвязи' : ''}. Ответить?`,
            true
          );
          return;
        }

        if (envelope.type === 'call_answer') {
          const accepted = Boolean(p.accepted);
          if (accepted) {
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', connectedAt: Date.now() } : null
            );
            const peer = peersRef.current.find((d) => d.id === envelope.senderId);
            const callNow = activeCallRef.current;
            if (peer?.ip && peer?.port && callNow) {
              rtcSessionRef.current?.close();
              const session = new LocalWifiRtcSession(callNow.id, {
                onSignal: (signal) => {
                  const pkt = wrapWifiPacket(
                    'call_signal',
                    activeDevice.id,
                    activeDevice.assistantName,
                    signal as unknown as Record<string, unknown>
                  );
                  sendNativeWifiPacket(peer.ip!, peer.port!, JSON.stringify(pkt));
                },
                onRemoteStream: (stream) => setRemoteStream(stream),
              });
              rtcSessionRef.current = session;
              void session.createOffer(callNow.videoEnabled);
            }
          } else {
            const reason = String(p.reason || 'вызов отклонён');
            setActiveCall(null);
            speakForDevice(activeDevice, `${envelope.senderName} отклонил звонок: ${reason}.`);
          }
          return;
        }

        if (envelope.type === 'call_end') {
          rtcSessionRef.current?.close();
          rtcSessionRef.current = null;
          setRemoteStream(null);
          setActiveCall(null);
          stopSpeaking();
          return;
        }

        if (envelope.type === 'call_signal') {
          const signal = p as unknown as RtcSignalPayload;
          const peer = peersRef.current.find((d) => d.id === envelope.senderId);
          if (!rtcSessionRef.current && peer?.ip && peer?.port && signal.callId) {
            rtcSessionRef.current = new LocalWifiRtcSession(signal.callId, {
              onSignal: (outSignal) => {
                const pkt = wrapWifiPacket(
                  'call_signal',
                  activeDevice.id,
                  activeDevice.assistantName,
                  outSignal as unknown as Record<string, unknown>
                );
                sendNativeWifiPacket(peer.ip!, peer.port!, JSON.stringify(pkt));
              },
              onRemoteStream: (stream) => setRemoteStream(stream),
            });
          }
          void rtcSessionRef.current?.handleSignal(signal);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [
    activeDevice,
    state.settings.wifiListening,
    state.settings.micEnabled,
    state.settings.speakerEnabled,
    upsertDiscoveredPeer,
    speakForDevice,
  ]);

  const handleScanWifi = useCallback(() => {
    if (!state.settings.wifiListening) {
      setScanStatusText('Сначала включите «Приём сообщений по Wi-Fi» в настройках.');
      return;
    }
    if (!isNativeWifiAvailable()) {
      setScanStatusText(
        'В браузере прямой поиск других телефонов по Wi-Fi ограничен защитой браузера. Настоящий поиск и прямая связь работают в Android APK. Ниже можно открыть тестовый чат для проверки.'
      );
      return;
    }
    startNativeWifiServer(activeDevice);
    const addr = getNativeWifiLocalAddress();
    if (addr) setLocalWifiAddress(addr);
    const ok = discoverNativeWifiPeers();
    setScanStatusText(
      ok
        ? 'Ищу телефоны с Алексом в этой сети Wi-Fi… Если точка доступа блокирует автопоиск, нажмите «Подключиться вручную по IP».'
        : 'Не удалось запустить поиск в Wi-Fi. Проверьте подключение к сети или используйте ручной ввод IP.'
    );
  }, [state.settings.wifiListening, activeDevice]);

  const handleConnectManualIp = useCallback(
    (ip: string, port: number) => {
      if (!isNativeWifiAvailable()) {
        setScanStatusText('Ручное подключение по IP работает в установленном Android APK.');
        return;
      }
      startNativeWifiServer(activeDevice);
      const addr = getNativeWifiLocalAddress();
      if (addr) setLocalWifiAddress(addr);
      const ok = connectManualNativeWifiPeer(ip, port, activeDevice);
      setScanStatusText(
        ok
          ? `Подключаюсь к ${ip}:${port}…`
          : `Не удалось подключиться к ${ip}:${port}. Проверьте IP и что второй телефон в той же сети Wi-Fi.`
      );
    },
    [activeDevice]
  );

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
      explicitKind?: ChatMessage['kind'],
      rawBlob?: Blob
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
              : attachment.mimeType.startsWith('audio/')
                ? 'audio'
                : 'file'
          : 'text');

      const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const hasNetworkPeer = Boolean(target.ip && target.port && isNativeWifiAvailable());

      const msg: ChatMessage = {
        id: msgId,
        fromDeviceId: activeDevice.id,
        toDeviceId: target.id,
        kind,
        rawText,
        spokenText,
        politeness,
        timestamp: Date.now(),
        delivered: !hasNetworkPeer,
        announced: state.settings.wifiListening,
        protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
        attachment,
      };

      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, msg],
      }));
      seenIncomingIdsRef.current.add(msg.id);

      // Отправка по Wi-Fi (текст и голосовые/мелкие вложения через пакеты; большие файлы идут потоком ALEXFILE)
      if (hasNetworkPeer && target.ip && target.port) {
        const peerIp = target.ip;
        const peerPort = target.port;
        if (rawBlob && attachment) {
          void blobToBase64(rawBlob).then((base64) => {
            const pkt = wrapWifiPacket(
              'file_transfer',
              activeDevice.id,
              activeDevice.assistantName,
              {
                kind,
                name: attachment.name,
                mimeType: attachment.mimeType,
                sizeBytes: attachment.sizeBytes,
                durationSec: attachment.durationSec,
                rawText,
                spokenText,
                base64,
              }
            );
            const sent = sendNativeWifiPacket(peerIp, peerPort, JSON.stringify(pkt));
            if (sent) {
              setState((prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === msgId ? { ...m, delivered: true } : m
                ),
              }));
            }
          });
        } else {
          const pkt = wrapWifiPacket(
            'chat_message',
            activeDevice.id,
            activeDevice.assistantName,
            { rawText, spokenText, politeness }
          );
          const sent = sendNativeWifiPacket(peerIp, peerPort, JSON.stringify(pkt));
          if (sent) {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === msgId ? { ...m, delivered: true } : m
              ),
            }));
          }
        }
      }
      // Собственные отправленные сообщения НИКОГДА не озвучиваются вслух.
    },
    [state.peers, state.settings.wifiListening, activeDevice]
  );

  const handleShareLibraryInChat = useCallback(
    async (peerId: string) => {
      const target = state.peers.find((d) => d.id === peerId);
      if (!target || !target.allowed) return;
      const { bundle, json } = await buildPublicLibraryBundle();
      const msgId = `msg-lib-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const msg: ChatMessage = {
        id: msgId,
        fromDeviceId: activeDevice.id,
        toDeviceId: target.id,
        kind: 'library_share',
        rawText: `Общая библиотека знаний (${bundle.entryCount} записей)`,
        spokenText: `Отправил общую библиотеку знаний (${bundle.entryCount} записей).`,
        politeness: 'polite',
        timestamp: Date.now(),
        delivered: !target.ip,
        announced: false,
        protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
        libraryShare: {
          bundleJson: json,
          entryCount: bundle.entryCount,
          senderName: activeDevice.ownerName.trim() || activeDevice.assistantName,
          accepted: false,
        },
      };
      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, msg],
      }));
      seenIncomingIdsRef.current.add(msgId);

      if (target.ip && target.port && isNativeWifiAvailable()) {
        const pkt = wrapWifiPacket(
          'library_share',
          activeDevice.id,
          activeDevice.ownerName.trim() || activeDevice.assistantName,
          {
            bundleJson: json,
            entryCount: bundle.entryCount,
          }
        );
        const sent = sendNativeWifiPacket(target.ip, target.port, JSON.stringify(pkt));
        if (sent) {
          setState((prev) => ({
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === msgId ? { ...m, delivered: true } : m
            ),
          }));
        }
      }
    },
    [state.peers, activeDevice]
  );

  const handleAcceptLibraryShare = useCallback(async (messageId: string) => {
    const msg = state.messages.find((m) => m.id === messageId);
    if (!msg?.libraryShare?.bundleJson) return;
    try {
      const report = await importPublicLibraryJson(msg.libraryShare.bundleJson, 'merge');
      const summary = `Принято: +${report.added}, обновлено: ${report.updated}, пропущено: ${report.skipped}`;
      setState((prev) => ({
        ...prev,
        messages: prev.messages.map((m) =>
          m.id === messageId && m.libraryShare
            ? {
                ...m,
                libraryShare: {
                  ...m.libraryShare,
                  accepted: true,
                  acceptedSummary: summary,
                },
              }
            : m
        ),
      }));
    } catch (err) {
      const errText = err instanceof Error ? err.message : 'Не удалось импортировать библиотеку.';
      setScanStatusText(errText);
    }
  }, [state.messages]);

  // Озвучивать только новые ВХОДЯЩИЕ сообщения от других собеседников и только если включено авточтение голосом
  useEffect(() => {
    const newIncoming = state.messages.filter((m) => {
      if (seenIncomingIdsRef.current.has(m.id)) return false;
      seenIncomingIdsRef.current.add(m.id);
      return m.fromDeviceId !== activeDevice.id && m.kind !== 'call_event';
    });
    if (!state.settings.autoReadIncoming || newIncoming.length === 0) return;

    const latest = newIncoming[newIncoming.length - 1];
    const sender = state.peers.find((p) => p.id === latest.fromDeviceId);
    const senderName = sender
      ? sender.ownerName.trim() || sender.assistantName
      : 'Собеседник';
    const textToRead =
      latest.kind === 'voice_note'
        ? `${senderName} прислал голосовое сообщение.`
        : `${senderName}: ${latest.spokenText || latest.rawText}`;
    speakForDevice(activeDevice, textToRead, false);
  }, [
    state.messages,
    state.peers,
    state.settings.autoReadIncoming,
    activeDevice,
    speakForDevice,
  ]);

  const handleStartCall = useCallback(
    (toDeviceId: string, type: CallType) => {
      const callee = state.peers.find((d) => d.id === toDeviceId);
      if (!callee || !callee.allowed) return;

      const callId = `call-${Date.now()}`;
      const isRemotePeer = Boolean(callee.ip && callee.port && isNativeWifiAvailable());

      const call: ActiveCall = {
        id: callId,
        fromDeviceId: activeDevice.id,
        toDeviceId: callee.id,
        type,
        status: isRemotePeer ? 'outgoing' : 'ringing_incoming',
        startedAt: Date.now(),
        micMuted: !state.settings.micEnabled,
        speakerMuted: !state.settings.speakerEnabled,
        audioOutput: 'speaker',
        cameraFacing: 'user',
        videoEnabled: type === 'video',
      };

      setActiveCall(call);

      if (isRemotePeer && callee.ip && callee.port) {
        const pkt = wrapWifiPacket(
          'call_invite',
          activeDevice.id,
          activeDevice.ownerName.trim() || activeDevice.assistantName,
          { callId, callType: type }
        );
        sendNativeWifiPacket(callee.ip, callee.port, JSON.stringify(pkt));
        speakForDevice(activeDevice, `Звоню ${callee.assistantName} по Wi-Fi.`, false);
        return;
      }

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
    const callNow = activeCallRef.current;
    setActiveCall((prev) =>
      prev ? { ...prev, status: 'connected', connectedAt: Date.now() } : null
    );
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, nightReplied: true },
    }));
    if (callNow) {
      const peer = peersRef.current.find(
        (d) =>
          d.id ===
          (callNow.fromDeviceId === activeDevice.id
            ? callNow.toDeviceId
            : callNow.fromDeviceId)
      );
      if (peer?.ip && peer?.port && isNativeWifiAvailable()) {
        const pkt = wrapWifiPacket(
          'call_answer',
          activeDevice.id,
          activeDevice.ownerName.trim() || activeDevice.assistantName,
          { callId: callNow.id, accepted: true }
        );
        sendNativeWifiPacket(peer.ip, peer.port, JSON.stringify(pkt));
      }
    }
    speakForDevice(activeDevice, 'Соединяю.', false);
  }, [activeDevice, speakForDevice]);

  const handleDeclineCall = useCallback(
    (reason: string) => {
      if (!activeCall) return;
      const caller = activeDevice;
      const peerId =
        activeCall.fromDeviceId === activeDevice.id
          ? activeCall.toDeviceId
          : activeCall.fromDeviceId;
      const callee = state.peers.find((d) => d.id === peerId);
      if (callee?.ip && callee?.port && isNativeWifiAvailable()) {
        const pkt = wrapWifiPacket(
          'call_answer',
          activeDevice.id,
          activeDevice.ownerName.trim() || activeDevice.assistantName,
          { callId: activeCall.id, accepted: false, reason }
        );
        sendNativeWifiPacket(callee.ip, callee.port, JSON.stringify(pkt));
      }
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
      rtcSessionRef.current?.close();
      rtcSessionRef.current = null;
      setRemoteStream(null);
      setActiveCall(null);
    },
    [activeCall, activeDevice, state.peers, speakForDevice]
  );

  const handleEndCall = useCallback(() => {
    if (!activeCall) return;
    const peerId =
      activeCall.fromDeviceId === activeDevice.id
        ? activeCall.toDeviceId
        : activeCall.fromDeviceId;
    const callee = state.peers.find((d) => d.id === peerId);
    if (callee?.ip && callee?.port && isNativeWifiAvailable()) {
      const pkt = wrapWifiPacket(
        'call_end',
        activeDevice.id,
        activeDevice.assistantName,
        { callId: activeCall.id }
      );
      sendNativeWifiPacket(callee.ip, callee.port, JSON.stringify(pkt));
    }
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
    rtcSessionRef.current?.close();
    rtcSessionRef.current = null;
    setRemoteStream(null);
    setActiveCall(null);
    stopSpeaking();
  }, [activeCall, state.peers, activeDevice.id, activeDevice.assistantName]);

  useEffect(() => {
    handleSendMessageRef.current = (toDeviceId, rawText, politeness) => {
      handleSendMessage(toDeviceId, rawText, politeness);
    };
  }, [handleSendMessage]);

  // Таймеры с голосовым повтором 10 -> 20 -> 30 сек до подтверждения
  // и эскалацией сообщения другому устройству Алекса по Wi-Fi, если пользователь не откликнулся.
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const currentTimers = timersRef.current;
      if (currentTimers.length === 0) return;

      let speechToTrigger: string | null = null;
      let changed = false;
      let escalationToSend: {
        peerId?: string;
        targetName: string;
        label: string;
      } | null = null;
      const greet = activeDevice.ownerGreeting.trim()
        ? `${activeDevice.ownerGreeting.trim()}, `
        : '';

      const nextTimers = currentTimers.map((timer): TimerItem => {
        if (timer.status === 'running') {
          changed = true;
          if (timer.remainingSec <= 1) {
            if (!speechToTrigger) {
              speechToTrigger = `${greet}таймер: ${timer.label}. Вы услышали?`;
            }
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
            // Если все повторы (10 -> 20 -> 30 сек) прошли без ответа — отправляем предупреждение.
            if (
              timer.repeatStep >= 2 &&
              timer.fallbackTargetName &&
              !timer.fallbackSent
            ) {
              escalationToSend = {
                peerId: timer.fallbackTargetDeviceId,
                targetName: timer.fallbackTargetName,
                label: timer.label,
              };
              return {
                ...timer,
                fallbackSent: true,
                repeatStep: 2,
                nextRepeatInSec: 30,
              };
            }
            const nextStep = Math.min(2, timer.repeatStep + 1);
            const nextGap = nextStep === 1 ? 20 : 30;
            if (!speechToTrigger) {
              speechToTrigger = `Повторяю: ${timer.label}. Пожалуйста, подтвердите.`;
            }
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

      if (changed) {
        timersRef.current = nextTimers;
        setState((prev) => ({ ...prev, timers: nextTimers }));
      }

      if (escalationToSend) {
        const esc: { peerId?: string; targetName: string; label: string } =
          escalationToSend;
        const peerList = peersRef.current;
        const matchedPeer =
          (esc.peerId ? peerList.find((p) => p.id === esc.peerId) : null) ??
          findTargetDevice(esc.targetName, peerList, activeDevice.id);
        if (matchedPeer) {
          handleSendMessageRef.current(
            matchedPeer.id,
            `Внимание! Нет отклика на таймер: ${esc.label}. Пожалуйста, проверьте.`,
            state.settings.politenessDefault
          );
          speechToTrigger = `Вы не откликнулись. Отправляю предупреждение контакту ${
            matchedPeer.assistantName || matchedPeer.ownerName || esc.targetName
          }.`;
        } else {
          speechToTrigger = `Вы не откликнулись на таймер «${esc.label}», но устройство «${esc.targetName}» не найдено в списке чатов по Wi-Fi.`;
        }
      }

      if (speechToTrigger) {
        speakForDevice(activeDevice, speechToTrigger, true);
      }
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [activeDevice, speakForDevice, state.settings.politenessDefault]);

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
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      setLastUserQuery(trimmed);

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
        lastCommandReplyRef.current = text;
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

      const sequence = parseSequentialCommands(cleaned);
      if (sequence) {
        for (const step of sequence) {
          lastCommandReplyRef.current = null;
          await handleCommandRef.current(step);
          const stepReply = lastCommandReplyRef.current;
          if (
            !stepReply ||
            /не удалось|не наш[её]л|не вижу|не найден|не установлено|не дал[аи]?|не могу|не умею|не поддерж|недоступ|ошибк|сначала включите|пока не смог|не получилось|уточните|не понял|не распозн/i.test(stepReply)
          ) {
            break;
          }
          if (/^открываю\s/i.test(stepReply)) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 1800));
          }
        }
        return;
      }

      const previousConversation = conversationHistoryRef.current;
      appendHistory({
        role: 'user',
        speakerName: activeDevice.ownerName.trim() || 'Вы',
        text: cleaned,
        source: 'local',
      });

      const lower = cleaned.toLowerCase();

      // Команды управления моделью и режимом ожидания («останови модель», «прекрати работу»)
      const powerCmd = parsePowerCommand(cleaned);
      if (powerCmd === 'unload_model') {
        const unloaded = unloadLocalModel();
        reply(
          unloaded
            ? 'Локальную модель выгрузил из памяти телефона. Когда снова понадобится — она загрузится сама.'
            : 'Сейчас локальная модель не запущена или недоступна в браузере.',
          'tool'
        );
        return;
      }
      if (powerCmd === 'standby') {
        stopSpeaking();
        resetAllSpeech(true);
        unloadLocalModel();
        enterNativeStandby();
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, activationMode: 'manual' },
        }));
        appendHistory({
          role: 'assistant',
          speakerName: activeDevice.assistantName,
          text: 'Перехожу в ждущий режим: фоновая прослушка, плавающая кнопка и модель остановлены. Когда понадоблюсь — откройте приложение и нажмите кнопку.',
          source: 'tool',
          nightPhase: nextNightPhase,
        });
        return;
      }

      // Системная навигация («на рабочий стол», «выйди», «недавние», «заблокируй экран»)
      const globalNav = parseGlobalNavCommand(cleaned);
      if (globalNav) {
        const performed = performAccessibilityGlobalAction(globalNav);
        reply(
          performed
            ? globalNav === 'home'
              ? 'Перехожу на рабочий стол.'
              : globalNav === 'back'
                ? 'Возвращаюсь на шаг назад.'
                : globalNav === 'lock'
                  ? 'Блокирую экран.'
                  : 'Открываю список открытых приложений.'
            : 'Чтобы я мог выходить на рабочий стол, блокировать и листать экран, один раз включите «Алекс — управление экраном» в настройках телефона (раздел Специальные возможности). Кнопка перехода есть в Настройках Алекса.',
          'tool'
        );
        return;
      }

      // Нажатие видимой кнопки или пункта меню на экране («нажми настройки»)
      const screenClickTarget = parseScreenClickCommand(cleaned);
      if (screenClickTarget) {
        const clicked = clickAccessibilityText(screenClickTarget);
        reply(
          clicked
            ? `Нажал «${screenClickTarget}».`
            : `Не вижу на экране кнопку «${screenClickTarget}». Откройте нужное приложение и нажмите плавающую кнопку микрофона сбоку экрана.`,
          'tool'
        );
        return;
      }

      // Быстрые команды перелистывания выполняются нативной службой Accessibility без LLM.
      const pageSwipe = parsePageSwipeCommand(cleaned);
      if (pageSwipe) {
        const performed = performAccessibilitySwipe(pageSwipe.direction, pageSwipe.count);
        reply(
          performed
            ? (pageSwipe.direction === 'up' ? 'Перелистываю вперёд.' : 'Возвращаюсь назад.')
            : 'Сначала включите службу управления экраном в настройках специальных возможностей Android.',
          'tool'
        );
        return;
      }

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
          let messageBody = cleaned.replace(
            /^(передай|скажи|напиши|отправь)\s+(?:для\s+)?/i,
            ''
          );
          const nameCandidates = [
            target.ownerName.trim(),
            target.assistantName.trim(),
            target.ownerGreeting.trim(),
          ]
            .filter((n) => n.length >= 2)
            .sort((a, b) => b.length - a.length);
          let strippedName = false;
          for (const candidate of nameCandidates) {
            const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const nameRegex = new RegExp(`^${escaped}[\\s,:-]*`, 'i');
            if (nameRegex.test(messageBody)) {
              messageBody = messageBody.replace(nameRegex, '');
              strippedName = true;
              break;
            }
          }
          if (!strippedName) {
            messageBody = messageBody.replace(/^\S+[\s,:-]*/, '');
          }
          messageBody = messageBody.trim();
          if (messageBody) {
            handleSendMessage(target.id, messageBody, state.settings.politenessDefault);
            setActiveTab('chat');
            return;
          }
        }
      }

      // Таймер (в том числе напоминание с эскалацией другому устройству по Wi-Fi)
      const parsedTimer = parseTimerCommand(cleaned);
      if (parsedTimer) {
        const matchedFallbackPeer = parsedTimer.fallbackTargetName
          ? findTargetDevice(parsedTimer.fallbackTargetName, state.peers, activeDevice.id)
          : null;
        const timer: TimerItem = {
          id: `timer-${Date.now()}`,
          label: parsedTimer.label,
          durationSec: parsedTimer.durationSec,
          remainingSec: parsedTimer.durationSec,
          status: 'running',
          repeatStep: 0,
          nextRepeatInSec: 10,
          createdAt: Date.now(),
          ...(parsedTimer.fallbackTargetName
            ? {
                fallbackTargetName: parsedTimer.fallbackTargetName,
                ...(matchedFallbackPeer
                  ? { fallbackTargetDeviceId: matchedFallbackPeer.id }
                  : {}),
                fallbackSent: false,
              }
            : {}),
        };
        setState((prev) => ({ ...prev, timers: [timer, ...prev.timers] }));
        if (parsedTimer.fallbackTargetName) {
          reply(
            matchedFallbackPeer
              ? `Поставил напоминание через ${parsedTimer.durationSec} сек: ${parsedTimer.label}. Если не откликнетесь, отправлю предупреждение устройству «${
                  matchedFallbackPeer.assistantName ||
                  matchedFallbackPeer.ownerName ||
                  parsedTimer.fallbackTargetName
                }».`
              : `Поставил напоминание через ${parsedTimer.durationSec} сек: ${parsedTimer.label}. Внимание: контакт «${parsedTimer.fallbackTargetName}» пока не добавлен в список устройств по домашнему Wi-Fi.`
          );
        } else {
          reply(`Поставил таймер: ${parsedTimer.label}. Озвучу голосом.`);
        }
        return;
      }

      // Голосовое управление чтением входящих сообщений в чате
      if (
        lower.includes('не читай сообщения') ||
        lower.includes('хватит читать') ||
        lower.includes('выключи чтение') ||
        lower.includes('перестань читать')
      ) {
        stopSpeaking();
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, autoReadIncoming: false },
        }));
        reply('Хорошо, больше не буду автоматически читать сообщения.');
        return;
      }

      if (
        lower.includes('читай мне каждое сообщение') ||
        lower.includes('читай все сообщения') ||
        lower.includes('включи чтение сообщений') ||
        lower.includes('читай входящие')
      ) {
        setState((prev) => ({
          ...prev,
          settings: { ...prev.settings, autoReadIncoming: true },
        }));
        reply('Хорошо, буду читать вслух только входящие сообщения от собеседников.');
        return;
      }

      if (parseOpenOwnChatCommand(cleaned)) {
        setActiveTab('chat');
        reply('Открываю ваш чат по Wi-Fi.');
        return;
      }

      if (
        parseReadChatCommand(cleaned) ||
        lower.includes('прочитай сообщение') ||
        lower.includes('прочитай последнее сообщение') ||
        lower.includes('прочти сообщение') ||
        lower.includes('что мне написали')
      ) {
        setActiveTab('chat');
        const incoming = state.messages.filter(
          (m) => m.fromDeviceId !== activeDevice.id && m.kind !== 'call_event'
        );
        const lastIncoming = incoming[incoming.length - 1];
        if (!lastIncoming) {
          reply('Открыл чат. Новых входящих сообщений пока нет.');
          return;
        }
        const sender = state.peers.find((p) => p.id === lastIncoming.fromDeviceId);
        const senderName = sender
          ? sender.ownerName.trim() || sender.assistantName
          : 'Собеседник';
        reply(
          lastIncoming.kind === 'voice_note'
            ? `Последнее от ${senderName}: голосовое сообщение.`
            : lastIncoming.kind === 'library_share'
              ? `${senderName} прислал общую библиотеку знаний (${lastIncoming.libraryShare?.entryCount ?? 0} записей). Нажмите «Принять в библиотеку».`
              : `${senderName} написал: ${lastIncoming.rawText || lastIncoming.spokenText}`
        );
        return;
      }

      // Обученные пользователем команды из раздела «Настройки → Команды и обучение»
      const customCmd = matchCustomCommand(cleaned, customCommandPhrases, customDefs);
      if (customCmd) {
        switch (customCmd.executableAction) {
          case 'alex_open_chat':
            setActiveTab('chat');
            reply('Открываю ваш чат по Wi-Fi.', 'tool');
            return;
          case 'alex_read_last_message': {
            setActiveTab('chat');
            const incoming = state.messages.filter(
              (m) => m.fromDeviceId !== activeDevice.id && m.kind !== 'call_event'
            );
            const lastIncoming = incoming[incoming.length - 1];
            if (!lastIncoming) {
              reply('Открыл чат. Входящих сообщений пока нет.', 'tool');
              return;
            }
            const sender = state.peers.find((p) => p.id === lastIncoming.fromDeviceId);
            const senderName = sender
              ? sender.ownerName.trim() || sender.assistantName
              : 'Собеседник';
            reply(
              lastIncoming.kind === 'voice_note'
                ? `Последнее от ${senderName}: голосовое сообщение.`
                : `${senderName} написал: ${lastIncoming.rawText || lastIncoming.spokenText}`,
              'tool'
            );
            return;
          }
          case 'custom_open_app': {
            const label = customCmd.appName || customCmd.title;
            if (!isNativeAppsReady()) {
              reply(`Открытие «${label}» работает в установленной Android-версии.`, 'tool');
              return;
            }
            if (customCmd.packageName && launchAndroidApp(customCmd.packageName)) {
              reply(`Открываю ${label}.`, 'tool');
              return;
            }
            const appMatch = findInstalledAppByQuery(label, listInstalledAndroidApps());
            if (appMatch && launchAndroidApp(appMatch.packageName)) {
              reply(`Открываю ${appMatch.label}.`, 'tool');
            } else {
              reply(`Не нашёл приложение «${label}» на телефоне.`, 'tool');
            }
            return;
          }
          case 'custom_click_text': {
            const targetText = customCmd.clickTarget || customCmd.title;
            const clicked = clickAccessibilityText(targetText);
            reply(
              clicked
                ? `Нажал «${targetText}».`
                : `Не вижу на экране кнопку «${targetText}».`,
              'tool'
            );
            return;
          }
          case 'tiktok_open':
          case 'youtube_open': {
            const targetKey = customCmd.executableAction === 'tiktok_open' ? 'tiktok' : 'youtube';
            const fallbackLabel = targetKey === 'tiktok' ? 'TikTok' : 'YouTube';
            if (!isNativeAppsReady()) {
              reply(`Открытие ${fallbackLabel} работает в установленной Android-версии.`, 'tool');
              return;
            }
            const targetApp = findInstalledAppByQuery(targetKey, listInstalledAndroidApps());
            if (targetApp && launchAndroidApp(targetApp.packageName)) {
              reply(`Открываю ${targetApp.label}.`, 'tool');
            } else {
              reply(`Не нашёл ${fallbackLabel} на телефоне.`, 'tool');
            }
            return;
          }
          case 'tiktok_close':
          case 'youtube_close':
          case 'sys_home':
            performAccessibilityGlobalAction('home');
            reply('Закрываю / Домой.', 'tool');
            return;
          case 'sys_back':
            performAccessibilityGlobalAction('back');
            reply('Назад.', 'tool');
            return;
          case 'sys_recents':
            performAccessibilityGlobalAction('recents');
            reply('Недавние приложения.', 'tool');
            return;
          case 'sys_lock': {
            const locked = performAccessibilityGlobalAction('lock');
            reply(
              locked
                ? 'Блокирую экран.'
                : 'Включите «Алекс — управление экраном» (Android 9+) в Настройках.',
              'tool'
            );
            return;
          }
          case 'sys_unlock':
            reply('Экран уже разблокирован. В заблокированном режиме команда будит экран и запрашивает разблокировку.', 'tool');
            return;
          case 'tiktok_next':
          case 'youtube_next':
            performAccessibilitySwipe('up', 1);
            reply('Пролистнул дальше.', 'tool');
            return;
          case 'tiktok_prev':
          case 'youtube_prev':
            performAccessibilitySwipe('down', 1);
            reply('Пролистнул назад.', 'tool');
            return;
          case 'tiktok_pause':
          case 'youtube_pause':
            reply('Команда паузы/пуска работает поверх видео в Android-версии.', 'tool');
            return;
          case 'sys_unload_model':
            unloadLocalModel();
            reply('Останавливаю локальную модель Qwen и освобождаю память.', 'tool');
            return;
          case 'sys_standby':
            enterNativeStandby();
            reply('Перехожу в ждущий режим.', 'tool');
            return;
        }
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

      // Голосовое самообучение: «запомни это», «запомни: вопрос — ответ», «исправь ответ: …»
      const learnCmd = parseLearnCommand(cleaned);
      if (learnCmd) {
        const scopeLabel = learnCmd.scope === 'public' ? 'общую память' : 'личную память';
        if (learnCmd.kind === 'save_last') {
          const lastUser = previousConversation.find((h) => h.role === 'user');
          const lastAssistant = previousConversation.find((h) => h.role === 'assistant');
          if (!lastUser || !lastAssistant) {
            reply(
              'Пока нечего запоминать — сначала задайте вопрос и получите ответ.',
              'tool'
            );
            return;
          }
          try {
            await saveOwnerKnowledgePair({
              query: lastUser.text,
              answer: lastAssistant.text,
              scope: learnCmd.scope,
            });
            reply(
              `Запомнил последний ответ в ${scopeLabel}.${
                learnCmd.scope === 'private'
                  ? ' Чтобы делиться им, скажите «запомни в общую».'
                  : ''
              }`,
              'tool'
            );
          } catch {
            reply('Не удалось сохранить в память телефона. Попробуйте ещё раз.', 'tool');
          }
          return;
        }
        if (learnCmd.kind === 'fix_last') {
          const lastUser = previousConversation.find((h) => h.role === 'user');
          if (!lastUser) {
            reply(
              'Пока нет предыдущего вопроса, чтобы исправить ответ.',
              'tool'
            );
            return;
          }
          try {
            await saveOwnerKnowledgePair({
              query: lastUser.text,
              answer: learnCmd.answer,
              scope: learnCmd.scope,
            });
            reply(`Исправил и запомнил в ${scopeLabel}: «${learnCmd.answer}».`, 'tool');
          } catch {
            reply('Не удалось сохранить исправление. Попробуйте ещё раз.', 'tool');
          }
          return;
        }
        try {
          await saveOwnerKnowledgePair({
            query: learnCmd.query,
            answer: learnCmd.answer,
            scope: learnCmd.scope,
          });
          reply(
            learnCmd.query === learnCmd.answer
              ? `Запомнил в ${scopeLabel}: «${learnCmd.answer}».`
              : `Запомнил в ${scopeLabel}: на «${learnCmd.query}» отвечать «${learnCmd.answer}».`,
            'tool'
          );
        } catch {
          reply('Не удалось сохранить в память телефона. Попробуйте ещё раз.', 'tool');
        }
        return;
      }

      // Переключение между двумя приложениями одной командой без повторного обращения к имени помощника.
      const appSwitchCmd = parseCloseAndOpenAppCommand(cleaned);
      if (appSwitchCmd) {
        if (!isNativeAppsReady()) {
          reply('Переключение приложений доступно в установленной Android-версии.', 'tool');
          return;
        }
        const installedApps = listInstalledAndroidApps();
        const targetApp = findInstalledAppByQuery(appSwitchCmd.appQuery, installedApps);
        if (!targetApp) {
          reply(`Не нашёл приложение «${appSwitchCmd.appQuery}» на телефоне.`, 'tool');
          return;
        }

        reply(`Свернул ${appSwitchCmd.closedAppQuery} и открываю ${targetApp.label}.`, 'tool');
        performAccessibilityGlobalAction('home');
        await new Promise<void>((resolve) => window.setTimeout(resolve, 350));
        if (!launchAndroidApp(targetApp.packageName)) {
          reply(`Не удалось открыть ${targetApp.label}. Попробуйте запустить его с рабочего стола.`, 'tool');
        }
        return;
      }

      // Честное объяснение для сложных многошаговых действий внутри чужих приложений
      const unsupportedInAppReply = detectUnsupportedInAppAction(cleaned);
      if (unsupportedInAppReply) {
        reply(unsupportedInAppReply, 'local');
        return;
      }

      // Открытие установленного приложения на Android (например, «открой TikTok» или «тикток открой»)
      const openAppCmd = parseOpenAppCommand(cleaned);
      if (openAppCmd) {
        if (!isNativeAppsReady()) {
          reply(
            `Открытие приложений («${openAppCmd.appQuery}») работает только в установленном Android-приложении. В браузере я не могу запускать программы на телефоне.`,
            'tool'
          );
          return;
        }
        const installedApps = listInstalledAndroidApps();
        const targetApp = findInstalledAppByQuery(openAppCmd.appQuery, installedApps);
        if (!targetApp) {
          reply(
            `Не нашёл на телефоне приложение «${openAppCmd.appQuery}». Проверьте, что оно установлено и называется похоже.`,
            'tool'
          );
          return;
        }
        const launched = launchAndroidApp(targetApp.packageName);
        if (!launched) {
          reply(
            `Нашёл ${targetApp.label}, но Android не дал его открыть. Попробуйте открыть его с рабочего стола.`,
            'tool'
          );
          return;
        }
        reply(
          openAppCmd.wantsScrollAfter
            ? `Открываю ${targetApp.label}. Когда загрузится, скажите «пролистни» или «дальше».`
            : `Открываю ${targetApp.label}.`,
          'tool'
        );
        return;
      }

      // Офлайн-подсказки — строго по явному запросу справки или инструкции
      if (isExplicitGuideRequest(cleaned)) {
        const guide = findOfflineGuide(cleaned, OFFLINE_GUIDES);
        if (guide) {
          const guideAnswer = engine.invokeTool('helper', cleaned);
          if (guideAnswer) {
            reply(guideAnswer, 'tool');
            return;
          }
        }
        reply(
          'В справочнике нет точного ответа на этот запрос. Попробуйте открыть значок «i» в правом верхнем углу или уточнить тему (например: «дай справку по плавающей кнопке»).',
          'tool'
        );
        return;
      }

      // Живые разговорные ответы на приветствия, благодарности и простые проверки (мгновенно, без ожидания базы/LLM)
      const smallTalk = matchSmallTalkReply(
        cleaned,
        activeDevice.assistantName,
        activeDevice.ownerGreeting
      );
      if (smallTalk) {
        reply(smallTalk, 'local');
        return;
      }

      if (isUnmatchedPhoneControlCommand(cleaned)) {
        reply(
          'Не совсем понял команду управления. Попробуйте короче, например: «открой TikTok», «пролистни страницу» или «домой».',
          'tool'
        );
        return;
      }

      setIsThinking(true);
      try {
        // Локальная обучаемая библиотека знаний (личная память имеет приоритет над общей)
        // с коротким таймаутом, чтобы медленный IndexedDB не блокировал ответ.
        const lookupKnowledge = (query: string) => Promise.race([
          findKnowledgeReply(query).catch(() => null),
          new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 1500)),
        ]);
        const knowledgeMatch = await lookupKnowledge(cleaned);

        if (knowledgeMatch) {
          reply(knowledgeMatch.answer, 'local');
          return;
        }

        const previousUserTurn = previousConversation.find((entry) => entry.role === 'user');
        const contextualKnowledgeMatch = previousUserTurn
          ? await lookupKnowledge(`${previousUserTurn.text} ${cleaned}`)
          : null;
        const recentTurns = previousConversation
          .slice(0, 2)
          .reverse()
          .map((entry) => ({ role: entry.role, content: entry.text }));
        const llmResult = await generateLocalReply({
          prompt: cleaned,
          assistantName: activeDevice.assistantName,
          ragContext: contextualKnowledgeMatch
            ? [{
                query: contextualKnowledgeMatch.query,
                answer: contextualKnowledgeMatch.answer,
                scope: contextualKnowledgeMatch.scope,
              }]
            : [],
          history: recentTurns,
        }).catch(() => ({ status: 'error' as const }));
        if (llmResult.status === 'success') {
          reply(llmResult.text, 'local');
          return;
        }
        if (contextualKnowledgeMatch) {
          reply(contextualKnowledgeMatch.answer, 'local');
          return;
        }

        const llmNotice = llmResult.status === 'not_available'
          ? 'Локальная модель Qwen не установлена. Откройте «Настройки» → «Локальная модель Qwen» и скачайте или импортируйте GGUF-файл.'
          : llmResult.status === 'timeout'
            ? 'Qwen не успела ответить за 35 секунд. Попробуйте повторить запрос.'
            : llmResult.status === 'filtered'
              ? 'Ответ Qwen не прошёл проверку. Попробуйте уточнить или переформулировать вопрос.'
              : 'Не удалось получить ответ от Qwen. Проверьте состояние модели в «Настройки» → «Локальная модель Qwen».';
        reply(llmNotice, 'local');
      } finally {
        setIsThinking(false);
      }
    },
    [
      state.settings.nightMode,
      state.settings.nightReplied,
      state.settings.speakerEnabled,
      state.settings.politenessDefault,
      state.timers,
      state.peers,
      state.messages,
      state.history,
      activeDevice,
      activeCall,
      appendHistory,
      customCommandPhrases,
      engine,
      handleAcceptCall,
      handleDeclineCall,
      handleEndCall,
      handleAckTimer,
      handleStartCall,
      handleSendMessage,
      resetAllSpeech,
    ]
  );

  useEffect(() => {
    handleCommandRef.current = handleCommand;
  }, [handleCommand]);

  const handleStartVoice = useCallback(() => {
    if (!state.settings.listeningEnabled || !state.settings.micEnabled) return;
    stopSpeaking();
    const nativeReady = isNativeSpeechReady();
    // При переключении на нативный SpeechRecognizer не шлём отдельный cancel(),
    // чтобы старый асинхронный event="end" не сбрасывал только что запущенную запись.
    resetAllSpeech(!nativeReady);
    setSpeechNotice(null);

    // В Android APK используем нативный SpeechRecognizer (с системным запросом разрешения микрофона)
    if (nativeReady) {
      speechModeRef.current = 'command';
      setIsRecognizing(true);
      const started = startNativeSpeech('command');
      if (!started) {
        speechModeRef.current = null;
        setIsRecognizing(false);
        showSpeechNotice('Не удалось запустить микрофон. Проверьте разрешение.');
        return;
      }
      clearSpeechTimeout();
      speechTimeoutRef.current = window.setTimeout(() => {
        if (speechModeRef.current === 'command') {
          resetAllSpeech(true);
        }
      }, 20000);
      return;
    }

    const recognizer = createRussianRecognizer();
    if (!recognizer) {
      showSpeechNotice('Голосовой ввод недоступен в этом браузере — напишите команду ниже.');
      return;
    }

    recognizer.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) {
        handleCommand(transcript);
      }
    };
    recognizer.onerror = (ev) => {
      clearSpeechTimeout();
      setIsRecognizing(false);
      if (ev.error === 'not-allowed') {
        showSpeechNotice('Нет разрешения на микрофон.');
      }
    };
    recognizer.onend = () => {
      clearSpeechTimeout();
      setIsRecognizing(false);
      recognizerRef.current = null;
    };

    recognizerRef.current = recognizer;
    setIsRecognizing(true);
    clearSpeechTimeout();
    speechTimeoutRef.current = window.setTimeout(() => {
      resetAllSpeech();
    }, 20000);
    try {
      recognizer.start();
    } catch {
      clearSpeechTimeout();
      setIsRecognizing(false);
      recognizerRef.current = null;
      showSpeechNotice('Не удалось включить микрофон.');
    }
  }, [
    state.settings.listeningEnabled,
    state.settings.micEnabled,
    resetAllSpeech,
    clearSpeechTimeout,
    showSpeechNotice,
    handleCommand,
  ]);

  useEffect(() => {
    startVoiceRef.current = handleStartVoice;
  }, [handleStartVoice]);

  const handleStopVoice = useCallback(() => {
    if (isNativeSpeechReady() && speechModeRef.current === 'command') {
      stopNativeSpeech();
      clearSpeechTimeout();
      speechTimeoutRef.current = window.setTimeout(() => {
        resetAllSpeech();
      }, 2500);
      return;
    }
    resetAllSpeech();
  }, [clearSpeechTimeout, resetAllSpeech]);

  const handleStartDictation = useCallback(
    (onResult: (text: string) => void, onPartial?: (text: string) => void) => {
      stopSpeaking();
      const nativeReady = isNativeSpeechReady();
      // Не отправляем отдельный cancel() перед start() в нативный SpeechRecognizer.
      resetAllSpeech(!nativeReady);
      setSpeechNotice(null);

      // В Android APK используем нативный SpeechRecognizer для диктовки прямо в поле
      if (nativeReady) {
        speechModeRef.current = 'dictation';
        dictCallbacksRef.current = { onResult, onPartial };
        setIsDictatingInput(true);
        const started = startNativeSpeech('dictation');
        if (!started) {
          speechModeRef.current = null;
          dictCallbacksRef.current = null;
          setIsDictatingInput(false);
          showSpeechNotice('Не удалось включить диктовку. Проверьте разрешение микрофона.');
          return;
        }
        clearSpeechTimeout();
        speechTimeoutRef.current = window.setTimeout(() => {
          if (speechModeRef.current === 'dictation') {
            resetAllSpeech(true);
          }
        }, 25000);
        return;
      }

      const recognizer = createRussianRecognizer();
      if (!recognizer) {
        showSpeechNotice('Диктовка недоступна в этом браузере. В Android APK работает через микрофон телефона.');
        return;
      }
      recognizer.interimResults = true;
      recognizer.onresult = (event) => {
        const lastIdx = event.results.length - 1;
        const transcript = event.results[lastIdx]?.[0]?.transcript;
        if (!transcript) return;
        const isFinal = Boolean(
          (event.results[lastIdx] as unknown as { isFinal?: boolean }).isFinal
        );
        if (isFinal) onResult(transcript);
        else onPartial?.(transcript);
      };
      recognizer.onerror = (ev) => {
        clearSpeechTimeout();
        setIsDictatingInput(false);
        dictRecognizerRef.current = null;
        if (ev.error === 'not-allowed') {
          showSpeechNotice('Нет разрешения на микрофон.');
        }
      };
      recognizer.onend = () => {
        clearSpeechTimeout();
        setIsDictatingInput(false);
        dictRecognizerRef.current = null;
      };
      dictRecognizerRef.current = recognizer;
      setIsDictatingInput(true);
      clearSpeechTimeout();
      speechTimeoutRef.current = window.setTimeout(() => {
        resetAllSpeech();
      }, 25000);
      try {
        recognizer.start();
      } catch {
        clearSpeechTimeout();
        setIsDictatingInput(false);
        dictRecognizerRef.current = null;
        showSpeechNotice('Не удалось запустить диктовку.');
      }
    },
    [resetAllSpeech, clearSpeechTimeout, showSpeechNotice]
  );

  const handleStopDictation = useCallback(() => {
    if (isNativeSpeechReady() && speechModeRef.current === 'dictation') {
      stopNativeSpeech();
      clearSpeechTimeout();
      speechTimeoutRef.current = window.setTimeout(() => {
        resetAllSpeech();
      }, 2000);
      return;
    }
    resetAllSpeech();
  }, [clearSpeechTimeout, resetAllSpeech]);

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

  const handleSaveKnowledge = useCallback(
    async (query: string, answer: string, scope: KnowledgeScope) => {
      await saveOwnerKnowledgePair({ query, answer, scope });
    },
    []
  );

  const handleResetAllData = useCallback(() => {
    stopSpeaking();
    setActiveCall(null);
    setScanStatusText(null);
    setLastUserQuery('');
    conversationHistoryRef.current = [];
    lastCommandReplyRef.current = null;
    setState(createInitialState());
  }, []);

  const lastAssistantEntry = state.history.find((h) => h.role === 'assistant');

  const recentCommands = useMemo<RecentCommandItem[]>(() => {
    const appItems: RecentCommandItem[] = [];
    const chronological = [...state.history].reverse();
    let pendingUser: ConversationEntry | null = null;

    for (const entry of chronological) {
      if (entry.role === 'user') {
        if (pendingUser) {
          appItems.push({
            id: pendingUser.id,
            heard: pendingUser.text,
            reply: '',
            timestamp: pendingUser.timestamp,
            origin: 'app',
          });
        }
        pendingUser = entry;
      } else {
        appItems.push({
          id: entry.id,
          heard: pendingUser?.text ?? '',
          reply: entry.text,
          timestamp: entry.timestamp,
          origin: 'app',
        });
        pendingUser = null;
      }
    }
    if (pendingUser) {
      appItems.push({
        id: pendingUser.id,
        heard: pendingUser.text,
        reply: '',
        timestamp: pendingUser.timestamp,
        origin: 'app',
      });
    }

    const filteredWake: RecentCommandItem[] = wakeLog
      .filter((w) => {
        if (w.reply !== 'Открыто в главном окне Алекса') return true;
        const wHeard = w.heard.trim().toLowerCase();
        return !appItems.some(
          (a) =>
            a.heard.trim().toLowerCase() === wHeard &&
            Math.abs(a.timestamp - w.timestamp) < 15_000
        );
      })
      .map((w) => ({
        id: w.id,
        heard: w.heard,
        reply: w.reply,
        timestamp: w.timestamp,
        origin: w.origin,
      }));

    return sortRecentCommandsDesc([...appItems, ...filteredWake]).slice(0, 100);
  }, [state.history, wakeLog]);

  const handleClearRecentCommands = useCallback(() => {
    conversationHistoryRef.current = [];
    clearRecentNativeWakeLog();
    setWakeLog([]);
    setLastUserQuery('');
    setState((prev) => ({ ...prev, history: [] }));
  }, []);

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
            isThinking={isThinking}
            speechNotice={speechNotice}
            lastAssistantEntry={lastAssistantEntry}
            lastUserQuery={lastUserQuery}
            recentCommands={recentCommands}
            customCommandPhrases={customCommandPhrases}
            customFolders={customFolders}
            customDefs={customDefs}
            onClearRecentCommands={handleClearRecentCommands}
            onTrainPhraseToCommand={handleAddCustomCommandPhrase}
            onRemoveCustomCommandPhrase={handleRemoveCustomCommandPhrase}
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
            onSaveKnowledge={handleSaveKnowledge}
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
            onConnectManualIp={handleConnectManualIp}
            onShareLibrary={handleShareLibraryInChat}
            onAcceptLibraryShare={handleAcceptLibraryShare}
            onPickAndSendNativeFile={(peerId) => {
              const target = state.peers.find((p) => p.id === peerId);
              if (target?.ip && target?.port) {
                pickAndSendNativeWifiFile(target.ip, target.port, activeDevice);
              }
            }}
            onOpenReceivedFile={(localPath, mimeType) => {
              openNativeReceivedFile(localPath, mimeType);
            }}
            localAddress={localWifiAddress}
            isNativeWifi={isNativeWifiAvailable()}
            isNativeFileStream={isNativeFileStreamAvailable()}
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
            customCommandPhrases={customCommandPhrases}
            customFolders={customFolders}
            customDefs={customDefs}
            onAddCustomCommandPhrase={handleAddCustomCommandPhrase}
            onRemoveCustomCommandPhrase={handleRemoveCustomCommandPhrase}
            onCreateCustomFolder={handleCreateCustomFolder}
            onDeleteCustomFolder={handleDeleteCustomFolder}
            onCreateCustomCommandDef={handleCreateCustomCommandDef}
            onDeleteCustomCommandDef={handleDeleteCustomCommandDef}
            onStartDictation={handleStartDictation}
            onStopDictation={handleStopDictation}
            isDictatingInput={isDictatingInput}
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
          onClose={() => {
            stopSpeaking();
            setShowInfo(false);
          }}
          onSpeakText={(text, onEnd) => speakForDevice(activeDevice, text, false, onEnd)}
          onStopSpeak={stopSpeaking}
        />
      )}

      {/* Полноэкранный экран звонка с переключением внутренний динамик <-> громкая связь */}
      {activeCall && calleePeer && (
        <CallOverlay
          call={activeCall}
          caller={activeDevice}
          callee={calleePeer}
          remoteStream={remoteStream}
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
