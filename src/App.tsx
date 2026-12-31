import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Home, MessageCircle, Settings } from 'lucide-react';
import { QwenChatView } from './components/QwenChatView';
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
  findKnowledgeMatches,
  findKnowledgeReply,
  importPublicLibraryJson,
  initializeKnowledgeStore,
  saveOwnerKnowledgePair,
} from './utils/knowledgeStore';
import {
  ALEX_WIFI_DEFAULT_PORT,
  ALEX_WIFI_PROTOCOL_VERSION,
  base64ToBlob,
  blobToBase64,
  isWifiDirectIp,
  parseWifiPacket,
  sortRecentCommandsDesc,
  wrapWifiPacket,
} from './utils/wifiProtocol';
import {
  applyPairResponseToPeers,
  canSendPairRequest,
  ensureUniqueDeviceIds,
  findMatchingPendingRequest,
  findPeerForIncomingPacket,
  formatCallSpeakerName,
  removeMessagesByIds,
  resolveRemotePeerId,
  type PendingPairRequest,
} from './utils/wifiPairing';
import {
  connectManualNativeWifiPeer,
  cancelNativeWifiFileTransfer,
  consumePendingNativeCallAction,
  setNativeWifiTrustedPeerMap,
  connectNativeWifiDirectPeer,
  disconnectNativeWifiDirect,
  discoverNativeWifiPeers,
  getNativeWifiLocalAddress,
  isNativeAppInForeground,
  isNativeAudioCallAvailable,
  isNativeFileStreamAvailable,
  isNativeVideoCallAvailable,
  isNativeWifiAvailable,
  openNativeReceivedFile,
  pickAndSendNativeWifiFile,
  probeNativeWifiPeer,
  sendNativeVideoFrame,
  sendNativeWifiPacket,
  setNativeAudioCallTarget,
  setNativeCallAudioRoute,
  setNativeCallMicMuted,
  setNativeCallSpeakerMuted,
  setNativeCallSpeakerphone,
  setNativeMediaActive,
  setNativeVideoCallTarget,
  showNativeChatNotification,
  startNativeAudioCall,
  startNativeVideoCall,
  startNativeWifiDirectDiscovery,
  startNativeWifiServer,
  stopNativeAudioCall,
  stopNativeVideoCall,
  stopNativeWifiServer,
  subscribeNativeWifiEvents,
  updateNativeCallNotification,
  type WifiP2pPeerInfo,
  type WifiPeerDiscovered,
} from './utils/nativeWifi';
import {
  LocalWifiRtcSession,
  shouldAcceptCallControlPacket,
  type RtcSignalPayload,
} from './utils/wifiRtc';
import { WifiVideoRelay } from './utils/wifiVideoRelay';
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
  recordNativeDiagnosticEvent,
  setNativeWakeCommandProcessing,
  subscribeWakeEvents,
  type NativeWakeLogItem,
} from './utils/wake';
import {
  createAssistantRuntime,
  detectUnmatchedPeerMessageIntent,
  detectUnsupportedInAppAction,
  findInstalledAppByQuery,
  findOfflineGuide,
  findTargetDevice,
  formatPoliteMessage,
  formatRussianDuration,
  isExplicitGuideRequest,
  isUnmatchedPhoneControlCommand,
  matchSmallTalkReply,
  parseGlobalNavCommand,
  parseLearnCommand,
  parseCloseAndOpenAppCommand,
  parseOpenAppCommand,
  parseOpenOwnChatCommand,
  parsePeerMessageCommand,
  parsePowerCommand,
  parseReadChatCommand,
  parseScreenClickCommand,
  parseSosCommand,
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
  { id: 'ai-chat', label: 'ИИ-чат', icon: Brain },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

function playIncomingMessageChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 660, start: 0, dur: 0.11 },
      { freq: 880, start: 0.1, dur: 0.16 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.14, now + note.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 600);
  } catch {
    // Web Audio может быть недоступен в фоновом режиме.
  }
}

function playCallEndTone(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [
      { freq: 520, start: 0, dur: 0.14 },
      { freq: 380, start: 0.18, dur: 0.18 },
    ];
    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.start);
      gain.gain.setValueAtTime(0.001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(0.22, now + note.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + note.start + note.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + note.start);
      osc.stop(now + note.start + note.dur + 0.02);
    }
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 650);
  } catch {
    // Web Audio может быть недоступен в фоновом режиме.
  }
}

export function App() {
  useEffect(() => {
    const onError = () => recordNativeDiagnosticEvent('web.window_error');
    const onRejection = () => recordNativeDiagnosticEvent('web.unhandled_rejection');
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    recordNativeDiagnosticEvent('web.app_mounted');
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
      recordNativeDiagnosticEvent('web.app_unmounted');
    };
  }, []);

  const [state, setState] = useState<PersistedState>(() => {
    const loaded = ensureUniqueDeviceIds(loadAppState());
    const migrationKey = 'alexmob-wifi-pairing-consent-v1';
    let migrateNativePeers = true;
    try {
      migrateNativePeers = window.localStorage.getItem(migrationKey) !== '1';
      if (migrateNativePeers) window.localStorage.setItem(migrationKey, '1');
    } catch {
      migrateNativePeers = true;
    }
    return migrateNativePeers
      ? {
          ...loaded,
          peers: loaded.peers.map((peer) =>
            peer.isNativePeer ? { ...peer, allowed: false, pairStatus: undefined } : peer
          ),
        }
      : loaded;
  });
  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [isDictatingInput, setIsDictatingInput] = useState(false);
  const [speechNotice, setSpeechNotice] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [scanStatusText, setScanStatusText] = useState<string | null>(null);
  const [chatOpenPeerId, setChatOpenPeerId] = useState<string | null>(null);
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
  const [isWifiScanning, setIsWifiScanning] = useState(false);
  const [p2pPeers, setP2pPeers] = useState<WifiP2pPeerInfo[]>([]);
  const [p2pConnected, setP2pConnected] = useState(false);
  const [incomingPairRequest, setIncomingPairRequest] = useState<{
    deviceId: string;
    assistantName: string;
    ownerName: string;
    ip: string;
    port: number;
    connectionKind: 'lan' | 'wifi_direct';
    requestId: string;
  } | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [remoteVideoFrame, setRemoteVideoFrame] = useState<string | null>(null);
  const [rtcConnectionState, setRtcConnectionState] =
    useState<RTCPeerConnectionState | null>(null);
  const [callMediaError, setCallMediaError] = useState<string | null>(null);
  const [nativeAudioConnected, setNativeAudioConnected] = useState<boolean>(false);
  const [inPipMode, setInPipMode] = useState(false);
  const rtcSessionRef = useRef<LocalWifiRtcSession | null>(null);
  const videoRelayRef = useRef<WifiVideoRelay | null>(null);
  const rtcConnectionStateRef = useRef<RTCPeerConnectionState | null>(null);
  const nativeAudioConnectedRef = useRef<boolean>(false);
  const nativeAudioStartRequestedRef = useRef<boolean>(false);
  const nativeVideoConnectedRef = useRef<boolean>(false);
  const nativeAudioFallbackTimerRef = useRef<number | null>(null);
  const nativeAudioRetryTimerRef = useRef<number | null>(null);
  const nativeAudioRetryCountRef = useRef<number>(0);
  const nativeVideoRetryTimerRef = useRef<number | null>(null);
  const nativeVideoRetryCountRef = useRef<number>(0);
  const activeCallRef = useRef<ActiveCall | null>(null);
  const localWifiAddressRef = useRef<{ ip: string; port: number } | null>(null);
  const handleAcceptCallRef = useRef<(() => void) | null>(null);
  const handleDeclineCallRef = useRef<((reason: string) => void) | null>(null);
  const handleEndCallRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    localWifiAddressRef.current = localWifiAddress;
  }, [localWifiAddress]);
  const activeTabRef = useRef<TabId>(activeTab);
  const openChatThreadIdRef = useRef<string | null>(null);
  const wifiObjectUrlsRef = useRef<Set<string>>(new Set());
  const scanTimerRef = useRef<number | null>(null);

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
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    activeCallRef.current = activeCall;
    const isInCall = Boolean(activeCall && activeCall.status === 'connected');
    setNativeMediaActive(isInCall);
    if (rtcSessionRef.current && activeCall) {
      rtcSessionRef.current.setMicMuted(activeCall.micMuted);
    }
  }, [activeCall]);

  useEffect(() => {
    const urls = wifiObjectUrlsRef.current;
    return () => {
      setNativeMediaActive(false);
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
  const speechModeRef = useRef<'command' | 'dictation' | 'qwen-only' | null>(null);
  const speechTimeoutRef = useRef<number | null>(null);
  const noticeTimeoutRef = useRef<number | null>(null);
  const dictCallbacksRef = useRef<{
    onResult: (text: string) => void;
    onPartial?: (text: string) => void;
  } | null>(null);
  const handleCommandRef = useRef<(rawInput: string) => Promise<void>>(async () => {});
  const handleQwenOnlyQueryRef = useRef<(rawInput: string) => Promise<void>>(async () => {});
  const conversationHistoryRef = useRef<ConversationEntry[]>(state.history);
  const lastCommandReplyRef = useRef<string | null>(null);
  const startVoiceRef = useRef<() => void>(() => {});
  const seenIncomingIdsRef = useRef<Set<string>>(
    new Set(state.messages.map((m) => m.id))
  );
  const timersRef = useRef<TimerItem[]>(state.timers);
  const peersRef = useRef<DeviceProfile[]>(state.peers);
  const pendingPairRequestsRef = useRef<Map<string, PendingPairRequest>>(new Map());
  const showWifiStatusRef = useRef<boolean>(false);
  const settingsRef = useRef(state.settings);
  const handleSendMessageRef = useRef<
    (toDeviceId: string, rawText: string, politeness: PolitenessLevel) => void
  >(() => {});
  const startDictationRef = useRef<
    (onResult: (text: string) => void, onPartial?: (text: string) => void) => void
  >(() => {});
  const stopDictationRef = useRef<() => void>(() => {});

  const [activeSosCapture, setActiveSosCapture] = useState<{
    remainingSec: number;
    transcript: string;
    targetCount: number;
  } | null>(null);
  const sosSessionRef = useRef<{
    sosId: string;
    targetPeers: DeviceProfile[];
    initialText: string;
    chunks: string[];
    partial: string;
    endsAt: number;
    finished: boolean;
  } | null>(null);
  const sosIntervalRef = useRef<number | null>(null);
  const sosRestartTimerRef = useRef<number | null>(null);

  useEffect(() => {
    timersRef.current = state.timers;
  }, [state.timers]);

  useEffect(() => {
    peersRef.current = state.peers;
  }, [state.peers]);

  useEffect(() => {
    setNativeWifiTrustedPeerMap(
      state.peers
        .filter((peer) => peer.allowed)
        .map((peer) => ({ id: peer.id, ip: peer.ip }))
    );
  }, [state.peers]);

  useEffect(() => {
    settingsRef.current = state.settings;
  }, [state.settings]);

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
      recordNativeDiagnosticEvent('web.speech_event_' + event + '_' + (mode ?? 'none') + '_len_' + (value?.length ?? 0));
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
        } else if (mode === 'qwen-only' && value) {
          void handleQwenOnlyQueryRef.current(value);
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
    const effectiveWakeVolume = state.settings.nightMode
      ? activeDevice.voice.nightFirstVolume
      : activeDevice.voice.dayVolume;
    configureNativeWake(
      shouldListenWake,
      activeDevice.assistantName.trim() || 'Алекс',
      chargingOnly,
      activeDevice.voice.presetId,
      effectiveWakeVolume,
      state.settings.wakeSensitivity
    );
  }, [
    state.settings.activationMode,
    state.settings.listeningEnabled,
    state.settings.micEnabled,
    state.settings.nightMode,
    activeDevice.assistantName,
    activeDevice.voice.presetId,
    activeDevice.voice.nightFirstVolume,
    activeDevice.voice.dayVolume,
    state.settings.wakeSensitivity,
  ]);

  // Подписка на события пробуждения из фоновой службы AlexWakeWordService
  useEffect(() => {
    return subscribeWakeEvents((type, command) => {
      recordNativeDiagnosticEvent('web.wake_event_' + type + '_len_' + (command?.length ?? 0));
      refreshWakeLog();
      if (type === 'command' && command.trim()) {
        recordNativeDiagnosticEvent('web.wake_command_forwarded');
        setNativeWakeCommandProcessing(true);
        void (settingsRef.current.qwenOnlyMode ? handleQwenOnlyQueryRef.current(command) : handleCommandRef.current(command)).finally(() => {
          recordNativeDiagnosticEvent('web.wake_command_processing_finished');
          setNativeWakeCommandProcessing(false);
        });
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
    (peer: WifiPeerDiscovered, paired = false) => {
      const ownAddr = getNativeWifiLocalAddress();
      const resolvedId = resolveRemotePeerId({
        peerId: peer.deviceId,
        peerIp: peer.ip,
        peerPort: peer.port,
        ownDeviceId: activeDevice.id,
        ownIp: ownAddr?.ip,
        ownPort: ownAddr?.port,
      });
      if (!resolvedId) return;
      const connectionKind: 'lan' | 'wifi_direct' =
        peer.connectionKind === 'wifi_direct' || isWifiDirectIp(peer.ip)
          ? 'wifi_direct'
          : 'lan';
      setState((prev) => {
        const idx = prev.peers.findIndex(
          (p) => p.id === resolvedId || (p.ip === peer.ip && p.port === peer.port)
        );
        if (idx >= 0) {
          const updated = prev.peers.slice();
          const current = updated[idx];
          const shouldUpgradeId =
            current.id.startsWith('peer-') && !resolvedId.startsWith('peer-');
          updated[idx] = {
            ...current,
            id: shouldUpgradeId ? resolvedId : current.id,
            assistantName: peer.assistantName || current.assistantName,
            ownerName: peer.ownerName || current.ownerName,
            ownerGreeting: peer.ownerGreeting ?? current.ownerGreeting,
            online: true,
            allowed: paired ? true : current.allowed,
            pairStatus: paired ? 'paired' : current.pairStatus,
            ip: peer.ip,
            port: peer.port,
            isNativePeer: true,
            connectionKind,
          };
          return { ...prev, peers: updated };
        }
        const created: DeviceProfile = {
          id: resolvedId,
          assistantName: peer.assistantName || 'Алекс',
          ownerName: peer.ownerName || '',
          ownerGreeting: peer.ownerGreeting || '',
          online: true,
          allowed: paired,
          avatarKind: 'robot',
          voice: activeDevice.voice,
          ip: peer.ip,
          port: peer.port,
          isNativePeer: true,
          connectionKind,
          pairStatus: paired ? 'paired' : undefined,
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
        if (showWifiStatusRef.current) {
          setScanStatusText(
            `Найден помощник: ${ev.peer.assistantName} (${ev.peer.connectionKind === 'wifi_direct' ? 'Wi-Fi Direct' : ev.peer.ip})`
          );
        }
        return;
      }
      if (ev.type === 'p2p_peers') {
        setP2pPeers(ev.peers);
        if (ev.peers.length > 0 && showWifiStatusRef.current) {
          setScanStatusText(
            `Рядом найдено устройств по Wi-Fi Direct: ${ev.peers.length}. Нажмите «Подключиться».`
          );
        }
        return;
      }
      if (ev.type === 'p2p_state') {
        setP2pConnected(ev.state.connected);
        if (ev.state.searching === true && showWifiStatusRef.current) {
          setIsWifiScanning(true);
        }
        return;
      }
      if (ev.type === 'p2p_connected') {
        setP2pConnected(true);
        setIsWifiScanning(false);
        return;
      }
      if (ev.type === 'status') {
        const refreshed = getNativeWifiLocalAddress();
        if (refreshed) setLocalWifiAddress(refreshed);
        if (showWifiStatusRef.current) {
          setScanStatusText(ev.text);
        }
        return;
      }
      if (ev.type === 'error') {
        if (showWifiStatusRef.current) {
          setScanStatusText(ev.text);
        }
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
        const ownAddr = getNativeWifiLocalAddress();
        const resolvedSenderId = info.senderId
          ? resolveRemotePeerId({
              peerId: info.senderId,
              peerIp: info.peerIp || '',
              ownDeviceId: activeDevice.id,
              ownIp: ownAddr?.ip,
              ownPort: ownAddr?.port,
            }) ?? info.senderId
          : `peer-${info.peerIp ?? 'wifi'}`;
        const matchedPeer = findPeerForIncomingPacket(
          peersRef.current,
          resolvedSenderId,
          info.peerIp
        );
        const canonicalSenderId = matchedPeer?.id ?? resolvedSenderId;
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
            const alreadyDone = Boolean(existing.attachment?.localPath) || existing.attachment?.transferState === 'done';
            const nextDone = isDone || alreadyDone;
            return {
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === info.transferId
                  ? {
                      ...m,
                      delivered: nextDone,
                      attachment: {
                        name: info.fileName,
                        mimeType: info.mimeType,
                        url: m.attachment?.url ?? '',
                        sizeBytes: info.size > 0 ? info.size : (m.attachment?.sizeBytes ?? 0),
                        localPath: info.localPath ?? m.attachment?.localPath,
                        transferId: info.transferId,
                        transferProgress: nextDone ? 100 : (m.attachment?.transferProgress ?? 0),
                        transferState: nextDone ? 'done' : 'receiving',
                      },
                    }
                  : m
              ),
            };
          }
          const msg: ChatMessage = {
            id: info.transferId,
            fromDeviceId: canonicalSenderId,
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
        if (isDone) {
          if (settingsRef.current.speakerEnabled) {
            playIncomingMessageChime();
          }
          const senderTitle = matchedPeer
            ? formatCallSpeakerName(matchedPeer)
            : info.senderName || 'Собеседник';
          const viewingThisThread =
            isNativeAppInForeground() &&
            activeTabRef.current === 'chat' &&
            openChatThreadIdRef.current === canonicalSenderId;
          if (!viewingThisThread) {
            showNativeChatNotification(
              senderTitle,
              `Получен файл: ${info.fileName}`,
              canonicalSenderId
            );
          }
        }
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
                            : progress.state === 'cancelled'
                              ? 'cancelled'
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
      if (ev.type === 'open_chat') {
        if (activeCallRef.current) {
          setInPipMode(false);
        }
        if (ev.peerId) {
          setChatOpenPeerId(ev.peerId);
          setActiveTab('chat');
        }
        return;
      }
      if (ev.type === 'pip_mode') {
        setInPipMode(ev.inPip);
        return;
      }
      if (ev.type === 'accept_call') {
        setInPipMode(false);
        handleAcceptCallRef.current?.();
        return;
      }
      if (ev.type === 'decline_call') {
        handleDeclineCallRef.current?.('вызов отклонён');
        return;
      }
      if (ev.type === 'end_call') {
        handleEndCallRef.current?.();
        return;
      }
      if (ev.type === 'native_call_state') {
        const callNow = activeCallRef.current;
        if (!callNow || (ev.callId && ev.callId !== callNow.id)) return;
        if (ev.state === 'connected') {
          if (nativeAudioFallbackTimerRef.current !== null) {
            window.clearTimeout(nativeAudioFallbackTimerRef.current);
            nativeAudioFallbackTimerRef.current = null;
          }
          if (nativeAudioRetryTimerRef.current !== null) {
            window.clearTimeout(nativeAudioRetryTimerRef.current);
            nativeAudioRetryTimerRef.current = null;
          }
          nativeAudioRetryCountRef.current = 0;
          // Освобождаем WebRTC-аудиотрек (если был), чтобы не было эха и конфликта за микрофон.
          rtcSessionRef.current?.releaseAudioTrack();
          nativeAudioConnectedRef.current = true;
          setNativeAudioConnected(true);
          rtcConnectionStateRef.current = 'connected';
          setRtcConnectionState('connected');
          setCallMediaError(null);
          setNativeCallMicMuted(callNow.micMuted);
          setNativeCallSpeakerMuted(callNow.speakerMuted);
          setNativeCallSpeakerphone(callNow.audioOutput !== 'earpiece');
        } else if (ev.state === 'stopped' || ev.state === 'error') {
          nativeAudioConnectedRef.current = false;
          setNativeAudioConnected(false);
          const isCaller = callNow.fromDeviceId === activeDevice.id;
          const peerId = isCaller ? callNow.toDeviceId : callNow.fromDeviceId;
          const peer = peersRef.current.find((d) => d.id === peerId);
          // Инициатор автоматически переподключается до 3 раз без показа ошибки на первой заминке.
          if (
            isCaller &&
            callNow.status === 'connected' &&
            peer?.ip &&
            peer?.port &&
            isNativeAudioCallAvailable() &&
            nativeAudioRetryCountRef.current < 3
          ) {
            const attempt = nativeAudioRetryCountRef.current;
            nativeAudioRetryCountRef.current = attempt + 1;
            const delayMs = attempt === 0 ? 450 : attempt === 1 ? 850 : 1300;
            if (nativeAudioRetryTimerRef.current !== null) {
              window.clearTimeout(nativeAudioRetryTimerRef.current);
            }
            const targetCallId = callNow.id;
            rtcConnectionStateRef.current = 'connecting';
            setRtcConnectionState('connecting');
            nativeAudioRetryTimerRef.current = window.setTimeout(() => {
              nativeAudioRetryTimerRef.current = null;
              const current = activeCallRef.current;
              if (!current || current.id !== targetCallId || nativeAudioConnectedRef.current) return;
              const latestPeer = peersRef.current.find((d) => d.id === peerId) ?? peer;
              if (latestPeer.ip && latestPeer.port) {
                startNativeAudioCall(
                  latestPeer.ip,
                  latestPeer.port,
                  targetCallId,
                  activeDevice.id,
                  current.audioOutput !== 'earpiece'
                );
              }
            }, delayMs);
          } else if (ev.state === 'error' && rtcConnectionStateRef.current !== 'connected') {
            rtcConnectionStateRef.current = 'failed';
            setRtcConnectionState('failed');
            if (ev.error) {
              setCallMediaError(ev.error);
            }
          }
        }
        return;
      }
      if (ev.type === 'native_video_state') {
        const callNow = activeCallRef.current;
        if (!callNow || (ev.callId && ev.callId !== callNow.id)) return;
        if (ev.state === 'connected') {
          if (nativeVideoRetryTimerRef.current !== null) {
            window.clearTimeout(nativeVideoRetryTimerRef.current);
            nativeVideoRetryTimerRef.current = null;
          }
          nativeVideoRetryCountRef.current = 0;
          nativeVideoConnectedRef.current = true;
          videoRelayRef.current?.setSendingEnabled(callNow.videoEnabled);
          if (callNow.videoEnabled && !videoRelayRef.current) {
            const relay = new WifiVideoRelay({
              onFrame: (b64) => sendNativeVideoFrame(b64),
              onLocalStream: (stream) => setLocalStream(stream),
              onError: (msg) => setCallMediaError(msg),
            });
            videoRelayRef.current = relay;
            relay.setSendingEnabled(true);
            void relay.start(callNow.cameraFacing);
          }
        } else if (ev.state === 'stopped' || ev.state === 'error') {
          nativeVideoConnectedRef.current = false;
          videoRelayRef.current?.setSendingEnabled(false);
          const isCaller = callNow.fromDeviceId === activeDevice.id;
          const peerId = isCaller ? callNow.toDeviceId : callNow.fromDeviceId;
          const peer = peersRef.current.find((d) => d.id === peerId);
          if (
            isCaller &&
            callNow.status === 'connected' &&
            callNow.videoEnabled &&
            peer?.ip &&
            peer?.port &&
            isNativeVideoCallAvailable() &&
            nativeVideoRetryCountRef.current < 2
          ) {
            const attempt = nativeVideoRetryCountRef.current;
            nativeVideoRetryCountRef.current = attempt + 1;
            const delayMs = attempt === 0 ? 600 : 1100;
            if (nativeVideoRetryTimerRef.current !== null) {
              window.clearTimeout(nativeVideoRetryTimerRef.current);
            }
            const targetCallId = callNow.id;
            nativeVideoRetryTimerRef.current = window.setTimeout(() => {
              nativeVideoRetryTimerRef.current = null;
              const current = activeCallRef.current;
              if (!current || current.id !== targetCallId || !current.videoEnabled || nativeVideoConnectedRef.current) {
                return;
              }
              const latestPeer = peersRef.current.find((d) => d.id === peerId) ?? peer;
              if (latestPeer.ip && latestPeer.port) {
                startNativeVideoCall(latestPeer.ip, latestPeer.port, targetCallId, activeDevice.id);
              }
            }, delayMs);
          }
        }
        return;
      }
      if (ev.type === 'native_video_frame') {
        const callNow = activeCallRef.current;
        if (!callNow || (ev.callId && ev.callId !== callNow.id)) return;
        setRemoteVideoFrame(`data:image/jpeg;base64,${ev.base64Jpeg}`);
        return;
      }
      if (ev.type === 'packet_result') {
        setState((prev) => ({
          ...prev,
          messages: prev.messages.map((m) =>
            m.id === ev.packetId
              ? ev.ok
                ? { ...m, delivered: true, deliveryError: undefined }
                : {
                    ...m,
                    delivered: false,
                    deliveryError: ev.error || 'Нет ответа от второго телефона',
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
        const ownAddr = getNativeWifiLocalAddress();
        const resolvedSenderId = resolveRemotePeerId({
          peerId: envelope.senderId,
          peerIp: String(envelope.payload.ip || ev.fromIp || ''),
          peerPort: Number(envelope.payload.port) || undefined,
          ownDeviceId: activeDevice.id,
          ownIp: ownAddr?.ip,
          ownPort: ownAddr?.port,
        });
        if (!resolvedSenderId) return;
        const matchedPeer = findPeerForIncomingPacket(
          peersRef.current,
          resolvedSenderId,
          ev.fromIp
        );
        const canonicalSenderId = matchedPeer?.id ?? resolvedSenderId;
        const controlPacket = ['hello', 'pair_request', 'pair_response', 'ping'].includes(envelope.type);
        if (!controlPacket) {
          if (!matchedPeer || !matchedPeer.allowed) return;
        }
        const p = envelope.payload;

        if (envelope.type === 'hello') {
          const peerIp = String(p.ip || ev.fromIp);
          upsertDiscoveredPeer({
            deviceId: String(p.deviceId || resolvedSenderId),
            assistantName: String(p.assistantName || envelope.senderName || 'Алекс'),
            ownerName: String(p.ownerName || ''),
            ownerGreeting: String(p.ownerGreeting || ''),
            ip: peerIp,
            port: Number(p.port || ALEX_WIFI_DEFAULT_PORT),
            connectionKind:
              p.connectionKind === 'wifi_direct' || isWifiDirectIp(peerIp)
                ? 'wifi_direct'
                : 'lan',
          });
          return;
        }

        if (envelope.type === 'pair_request') {
          const existingPeer = peersRef.current.find((peer) => peer.id === resolvedSenderId);
          if (existingPeer?.allowed && existingPeer.pairStatus === 'paired') return;
          const peerIp = String(p.ip || ev.fromIp || '').trim() || ev.fromIp;
          const rawPort = Number(p.port);
          const peerPort =
            Number.isFinite(rawPort) && rawPort > 0 ? Math.round(rawPort) : ALEX_WIFI_DEFAULT_PORT;
          const kind: 'lan' | 'wifi_direct' =
            p.connectionKind === 'wifi_direct' || isWifiDirectIp(peerIp)
              ? 'wifi_direct'
              : 'lan';
          const req = {
            deviceId: resolvedSenderId,
            assistantName: envelope.senderName || 'Алекс',
            ownerName: String(p.ownerName || ''),
            ip: peerIp,
            port: peerPort,
            connectionKind: kind,
            requestId: String(p.requestId || ''),
          };
          showWifiStatusRef.current = true;
          setActiveTab('chat');
          setIncomingPairRequest(req);
          setScanStatusText(`Запрос на подключение от ${req.assistantName} (${peerIp}).`);
          speakForDevice(
            activeDevice,
            `Поступил запрос на подключение от помощника ${req.assistantName}. Подтвердите в чате.`,
            false
          );
          return;
        }

        if (envelope.type === 'pair_response') {
          const matched = findMatchingPendingRequest(pendingPairRequestsRef.current, {
            senderId: resolvedSenderId,
            requestId: String(p.requestId || ''),
            senderIp: ev.fromIp,
          });
          if (!matched) return;
          pendingPairRequestsRef.current.delete(matched.requestId);
          const accepted = Boolean(p.accepted);
          const remoteName = String(p.ownerName || envelope.senderName || 'Помощник');
          const responseIp = String(p.ip || ev.fromIp || matched.ip).trim() || matched.ip;
          const rawResPort = Number(p.port);
          const responsePort =
            Number.isFinite(rawResPort) && rawResPort > 0 ? Math.round(rawResPort) : matched.port;
          const connectionKind: 'lan' | 'wifi_direct' =
            p.connectionKind === 'wifi_direct' || isWifiDirectIp(responseIp)
              ? 'wifi_direct'
              : 'lan';
          setState((prev) => ({
            ...prev,
            peers: applyPairResponseToPeers(prev.peers, matched, {
              senderId: resolvedSenderId,
              assistantName: envelope.senderName || 'Алекс',
              ownerName: String(p.ownerName || ''),
              accepted,
              ip: responseIp,
              port: responsePort,
              connectionKind,
              fallbackVoice: activeDevice.voice,
            }),
          }));
          if (accepted) {
            setChatOpenPeerId(resolvedSenderId);
            setActiveTab('chat');
          }
          showWifiStatusRef.current = true;
          setScanStatusText(
            accepted
              ? `${remoteName} принял запрос на подключение!`
              : `${remoteName} отклонил запрос на подключение.`
          );
          speakForDevice(
            activeDevice,
            accepted
              ? `${remoteName} принял запрос на подключение.`
              : `${remoteName} отклонил запрос на подключение.`,
            false
          );
          return;
        }

        if (envelope.type === 'chat_message') {
          if (seenIncomingIdsRef.current.has(envelope.packetId)) return;
          const cleanText = String(p.rawText || p.spokenText || '').trim();
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: canonicalSenderId,
            toDeviceId: activeDevice.id,
            kind: 'text',
            rawText: cleanText,
            spokenText: cleanText,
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
          if (settingsRef.current.speakerEnabled) {
            playIncomingMessageChime();
          }
          const senderTitle = matchedPeer
            ? formatCallSpeakerName(matchedPeer)
            : envelope.senderName || 'Собеседник';
          const viewingThisThread =
            isNativeAppInForeground() &&
            activeTabRef.current === 'chat' &&
            openChatThreadIdRef.current === canonicalSenderId;
          if (!viewingThisThread) {
            showNativeChatNotification(senderTitle, cleanText || 'Новое сообщение', canonicalSenderId);
          }
          return;
        }

        if (envelope.type === 'delete_message') {
          const rawIds = Array.isArray(p.messageIds) ? p.messageIds : [];
          const ids = rawIds.map((item) => String(item || '').trim()).filter(Boolean);
          if (ids.length > 0) {
            const idSet = new Set(ids);
            setState((prev) => ({
              ...prev,
              // Собеседник может удалить у вас только свои собственные отправленные сообщения.
              messages: prev.messages.filter(
                (m) => !(idSet.has(m.id) && m.fromDeviceId === canonicalSenderId)
              ),
            }));
          }
          return;
        }

        if (envelope.type === 'timer_escalation') {
          const escalationId = String(p.escalationId || envelope.packetId);
          const label = String(p.label || 'Таймер');
          const senderOwner = String(
            p.senderOwnerName || envelope.senderName || 'Помощник'
          );
          const ringDurationSec = Number(p.ringDurationSec) > 0 ? Number(p.ringDurationSec) : 300;
          const repeatIntervalSec =
            Number(p.repeatIntervalSec) > 0 ? Number(p.repeatIntervalSec) : 30;
          const now = Date.now();
          const newTimer: TimerItem = {
            id: `remote-timer-${escalationId}`,
            escalationId,
            label,
            durationSec: 0,
            remainingSec: 0,
            status: 'ringing',
            repeatStep: 0,
            nextRepeatInSec: repeatIntervalSec,
            createdAt: now,
            ringStartedAt: now,
            ringDurationSec,
            repeatIntervalSec,
            source: 'remote',
            alertType: 'timer',
            fromDeviceId: resolvedSenderId,
            fromOwnerName: senderOwner,
          };
          const chatText = `Таймер от ${senderOwner}: «${label}» (ответа нет). Пожалуйста, подтвердите — нажмите «Услышал».`;
          const chatMsg: ChatMessage = {
            id: `esc-msg-${escalationId}`,
            fromDeviceId: resolvedSenderId,
            toDeviceId: activeDevice.id,
            kind: 'text',
            rawText: chatText,
            spokenText: chatText,
            politeness: 'polite',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: true,
            protocolVersion: envelope.protocolVersion,
          };
          seenIncomingIdsRef.current.add(chatMsg.id);
          setState((prev) => ({
            ...prev,
            timers: prev.timers.some((t) => t.id === newTimer.id)
              ? prev.timers
              : [newTimer, ...prev.timers],
            messages: prev.messages.some((m) => m.id === chatMsg.id)
              ? prev.messages
              : [...prev.messages, chatMsg],
          }));
          const myGreet = activeDevice.ownerGreeting.trim()
            ? `${activeDevice.ownerGreeting.trim()}, `
            : '';
          // Игнорирует autoReadIncoming: срочный таймер ВСЕГДА озвучивается сразу!
          speakForDevice(
            activeDevice,
            `Внимание, ${myGreet}помощник пользователя ${senderOwner} передаёт: прозвенел таймер «${label}», ответа нет. Пожалуйста, подтвердите — скажите «услышал».`,
            true
          );
          return;
        }

        if (envelope.type === 'timer_ack') {
          const escalationId = String(p.escalationId || '');
          const ackBy = String(p.acknowledgedBy || envelope.senderName || 'Получатель');
          const label = String(p.label || 'таймер');
          setState((prev) => ({
            ...prev,
            timers: prev.timers.map((t) =>
              escalationId && (t.escalationId === escalationId || t.id === escalationId)
                ? {
                    ...t,
                    status: 'done',
                    remainingSec: 0,
                    remoteAcknowledgedBy: ackBy,
                  }
                : t
            ),
          }));
          speakForDevice(
            activeDevice,
            `${ackBy} подтвердил, что принял сигнал «${label}».`,
            true
          );
          return;
        }

        if (envelope.type === 'sos_alert') {
          const sosId = String(p.sosId || envelope.packetId);
          const initialText = String(p.initialText || 'Тревога! Нужна помощь');
          const senderOwner = String(
            p.senderOwnerName || envelope.senderName || 'Пользователь'
          );
          const now = Date.now();
          const sosTimer: TimerItem = {
            id: `remote-sos-${sosId}`,
            escalationId: sosId,
            label: initialText,
            durationSec: 0,
            remainingSec: 0,
            status: 'ringing',
            repeatStep: 0,
            nextRepeatInSec: 30,
            createdAt: now,
            ringStartedAt: now,
            ringDurationSec: 300,
            repeatIntervalSec: 30,
            source: 'remote',
            alertType: 'sos',
            fromDeviceId: resolvedSenderId,
            fromOwnerName: senderOwner,
          };
          const sosText = `ТРЕВОГА SOS от ${senderOwner}: ${initialText}`;
          const chatMsg: ChatMessage = {
            id: `sos-msg-${sosId}`,
            fromDeviceId: resolvedSenderId,
            toDeviceId: activeDevice.id,
            kind: 'text',
            rawText: sosText,
            spokenText: sosText,
            politeness: 'short',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: true,
            protocolVersion: envelope.protocolVersion,
          };
          seenIncomingIdsRef.current.add(chatMsg.id);
          setState((prev) => ({
            ...prev,
            timers: prev.timers.some((t) => t.id === sosTimer.id)
              ? prev.timers
              : [sosTimer, ...prev.timers],
            messages: prev.messages.some((m) => m.id === chatMsg.id)
              ? prev.messages
              : [...prev.messages, chatMsg],
          }));
          speakForDevice(
            activeDevice,
            `Внимание! Тревога СОС от ${senderOwner}! ${initialText}. Проверьте срочно и скажите «услышал».`,
            true
          );
          return;
        }

        if (envelope.type === 'sos_followup') {
          const sosId = String(p.sosId || '');
          const fullText = String(p.fullText || '').trim();
          const senderOwner = String(
            p.senderOwnerName || envelope.senderName || 'Пользователь'
          );
          if (!fullText) return;
          const chatMsg: ChatMessage = {
            id: `sos-follow-${sosId}-${Date.now()}`,
            fromDeviceId: resolvedSenderId,
            toDeviceId: activeDevice.id,
            kind: 'text',
            rawText: `Продолжение SOS от ${senderOwner}: ${fullText}`,
            spokenText: `Продолжение SOS от ${senderOwner}: ${fullText}`,
            politeness: 'short',
            timestamp: envelope.timestamp,
            delivered: true,
            announced: true,
            protocolVersion: envelope.protocolVersion,
          };
          seenIncomingIdsRef.current.add(chatMsg.id);
          setState((prev) => ({
            ...prev,
            timers: prev.timers.map((t) =>
              t.escalationId === sosId || t.id === `remote-sos-${sosId}`
                ? { ...t, sosFollowupText: fullText }
                : t
            ),
            messages: [...prev.messages, chatMsg],
          }));
          speakForDevice(
            activeDevice,
            `Продолжение СОС от ${senderOwner}: ${fullText}`,
            true
          );
          return;
        }

        if (envelope.type === 'file_transfer') {
          if (seenIncomingIdsRef.current.has(envelope.packetId)) return;
          const base64 = typeof p.base64 === 'string' ? p.base64 : '';
          const mimeType =
            typeof p.mimeType === 'string' ? p.mimeType : 'application/octet-stream';
          const kind = (p.kind as ChatMessage['kind']) || 'file';
          let url = '';
          if (base64) {
            if (kind === 'voice_note' && base64.length < 2_000_000) {
              // Небольшие голосовые храним как data URL, чтобы они не пропадали при сохранении.
              url = `data:${mimeType};base64,${base64}`;
            } else {
              try {
                const blob = base64ToBlob(base64, mimeType);
                url = URL.createObjectURL(blob);
                wifiObjectUrlsRef.current.add(url);
              } catch {
                url = `data:${mimeType};base64,${base64}`;
              }
            }
          }
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: canonicalSenderId,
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
          if (settingsRef.current.speakerEnabled) {
            playIncomingMessageChime();
          }
          const senderTitle = matchedPeer
            ? formatCallSpeakerName(matchedPeer)
            : envelope.senderName || 'Собеседник';
          const viewingThisThread =
            isNativeAppInForeground() &&
            activeTabRef.current === 'chat' &&
            openChatThreadIdRef.current === canonicalSenderId;
          if (!viewingThisThread) {
            showNativeChatNotification(
              senderTitle,
              kind === 'voice_note' ? 'Голосовое сообщение' : `Файл: ${String(p.name || 'вложение')}`,
              canonicalSenderId
            );
          }
          return;
        }

        if (envelope.type === 'library_share') {
          const bundleJson = typeof p.bundleJson === 'string' ? p.bundleJson : '';
          const entryCount = typeof p.entryCount === 'number' ? p.entryCount : 0;
          if (!bundleJson) return;
          const msg: ChatMessage = {
            id: envelope.packetId,
            fromDeviceId: canonicalSenderId,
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
          if (activeCallRef.current?.id === callId) {
            return;
          }
          const callType: CallType = p.callType === 'video' ? 'video' : 'audio';
          const callerOwner =
            String(p.ownerName || '').trim() ||
            (matchedPeer ? formatCallSpeakerName(matchedPeer) : envelope.senderName || 'Собеседник');
          const incomingCall: ActiveCall = {
            id: callId,
            fromDeviceId: canonicalSenderId,
            toDeviceId: activeDevice.id,
            type: callType,
            status: 'ringing_incoming',
            startedAt: Date.now(),
            micMuted: false,
            speakerMuted: false,
            audioOutput: 'speaker',
            cameraFacing: 'user',
            videoEnabled: callType === 'video',
          };
          setCallMediaError(null);
          nativeAudioConnectedRef.current = false;
          setNativeAudioConnected(false);
          nativeAudioStartRequestedRef.current = false;
          nativeVideoConnectedRef.current = false;
          setRemoteVideoFrame(null);
          nativeAudioRetryCountRef.current = 0;
          nativeVideoRetryCountRef.current = 0;
          rtcConnectionStateRef.current = null;
          setRtcConnectionState(null);
          setNativeAudioCallTarget(callId);
          setNativeVideoCallTarget(callId);
          setInPipMode(false);
          activeCallRef.current = incomingCall;
          setActiveCall(incomingCall);
          speakForDevice(
            activeDevice,
            `${callerOwner} звонит вам${callType === 'video' ? ' по видеосвязи' : ''}. Ответить?`,
            true
          );
          return;
        }

        if (envelope.type === 'call_answer') {
          const callNow = activeCallRef.current;
          if (!shouldAcceptCallControlPacket(callNow?.id, p.callId)) return;
          const accepted = Boolean(p.accepted);
          const peer = matchedPeer ?? peersRef.current.find((d) => d.id === canonicalSenderId);
          const peerIp = ev.fromIp || peer?.ip;
          const peerPort = peer?.port;
          const peerSpeakerName =
            String(p.ownerName || '').trim() ||
            (peer ? formatCallSpeakerName(peer) : envelope.senderName || 'Собеседник');
          if (accepted) {
            stopSpeaking();
            setCallMediaError(null);
            rtcConnectionStateRef.current = 'connecting';
            setRtcConnectionState('connecting');
            setNativeMediaActive(true);
            if (callNow) {
              setNativeAudioCallTarget(callNow.id);
              setNativeVideoCallTarget(callNow.id);
              setNativeCallAudioRoute(true, callNow.audioOutput !== 'earpiece');
            }
            setActiveCall((prev) =>
              prev ? { ...prev, status: 'connected', connectedAt: prev.connectedAt ?? Date.now() } : null
            );
            if (peerIp && peerPort && callNow) {
              const targetCallId = callNow.id;
              const speakerOn = callNow.audioOutput !== 'earpiece';

              if (isNativeAudioCallAvailable()) {
                // Повторный call_answer не должен перезапускать уже запрошенный ALEXCALL:
                // startNativeAudioCall останавливает предыдущую сессию перед новым запуском.
                if (!nativeAudioStartRequestedRef.current) {
                  nativeAudioStartRequestedRef.current = true;
                  if (nativeAudioFallbackTimerRef.current !== null) {
                    window.clearTimeout(nativeAudioFallbackTimerRef.current);
                  }
                  nativeAudioRetryCountRef.current = 0;
                  nativeAudioFallbackTimerRef.current = window.setTimeout(() => {
                    nativeAudioFallbackTimerRef.current = null;
                    const current = activeCallRef.current;
                    if (!current || current.id !== targetCallId || nativeAudioConnectedRef.current) return;
                    const latestPeer = peersRef.current.find((d) => d.id === canonicalSenderId);
                    const outIp = latestPeer?.ip || peerIp;
                    const outPort = latestPeer?.port || peerPort;
                    startNativeAudioCall(outIp, outPort, targetCallId, activeDevice.id, speakerOn);
                  }, 180);
                }
                nativeVideoRetryCountRef.current = 0;

                if (callNow.videoEnabled && isNativeVideoCallAvailable()) {
                  if (!videoRelayRef.current) {
                    const relay = new WifiVideoRelay({
                      onFrame: (b64) => sendNativeVideoFrame(b64),
                      onLocalStream: (stream) => setLocalStream(stream),
                      onError: (msg) => setCallMediaError(msg),
                    });
                    videoRelayRef.current = relay;
                    void relay.start(callNow.cameraFacing);
                  }
                  if (nativeVideoRetryTimerRef.current !== null) {
                    window.clearTimeout(nativeVideoRetryTimerRef.current);
                  }
                  nativeVideoRetryTimerRef.current = window.setTimeout(() => {
                    nativeVideoRetryTimerRef.current = null;
                    const current = activeCallRef.current;
                    if (!current || current.id !== targetCallId || !current.videoEnabled || nativeVideoConnectedRef.current) {
                      return;
                    }
                    const latestPeer = peersRef.current.find((d) => d.id === canonicalSenderId);
                    const outIp = latestPeer?.ip || peerIp;
                    const outPort = latestPeer?.port || peerPort;
                    startNativeVideoCall(outIp, outPort, targetCallId, activeDevice.id);
                  }, 260);
                }
              } else if (!rtcSessionRef.current) {
                const session = new LocalWifiRtcSession(callNow.id, {
                  onSignal: (signal) => {
                    const latestPeer = peersRef.current.find((d) => d.id === canonicalSenderId);
                    const outIp = latestPeer?.ip || peerIp;
                    const outPort = latestPeer?.port || peerPort;
                    const pkt = wrapWifiPacket(
                      'call_signal',
                      activeDevice.id,
                      activeDevice.ownerName.trim() || activeDevice.assistantName,
                      signal as unknown as Record<string, unknown>
                    );
                    sendNativeWifiPacket(outIp, outPort, JSON.stringify(pkt));
                  },
                  onLocalStream: (stream) => setLocalStream(stream),
                  onRemoteStream: (stream) => setRemoteStream(stream),
                  onConnectionStateChange: (st) => {
                    rtcConnectionStateRef.current = st;
                    setRtcConnectionState(st);
                  },
                  onError: (err) => setCallMediaError(err),
                  waitBeforeAudioCaptureMs: 100,
                  iceGatherTimeoutMs: 950,
                  localIp: localWifiAddressRef.current?.ip,
                  getLocalIp: () => getNativeWifiLocalAddress()?.ip || localWifiAddressRef.current?.ip,
                  remoteIp: peerIp,
                });
                rtcSessionRef.current = session;
                session.setMicMuted(callNow.micMuted);
                void session.createOffer(callNow.videoEnabled, callNow.cameraFacing);
              }
            }
          } else {
            const reason = String(p.reason || 'вызов отклонён');
            if (nativeAudioFallbackTimerRef.current !== null) {
              window.clearTimeout(nativeAudioFallbackTimerRef.current);
              nativeAudioFallbackTimerRef.current = null;
            }
            if (nativeAudioRetryTimerRef.current !== null) {
              window.clearTimeout(nativeAudioRetryTimerRef.current);
              nativeAudioRetryTimerRef.current = null;
            }
            if (nativeVideoRetryTimerRef.current !== null) {
              window.clearTimeout(nativeVideoRetryTimerRef.current);
              nativeVideoRetryTimerRef.current = null;
            }
            nativeAudioRetryCountRef.current = 0;
            nativeAudioStartRequestedRef.current = false;
            nativeVideoRetryCountRef.current = 0;
            stopNativeAudioCall();
            stopNativeVideoCall();
            setNativeAudioCallTarget('');
            setNativeVideoCallTarget('');
            setNativeCallAudioRoute(false, false);
            nativeAudioConnectedRef.current = false;
            nativeVideoConnectedRef.current = false;
            setNativeAudioConnected(false);
            setRemoteVideoFrame(null);
            videoRelayRef.current?.stop();
            videoRelayRef.current = null;
            rtcSessionRef.current?.close();
            rtcSessionRef.current = null;
            setLocalStream(null);
            setRemoteStream(null);
            setNativeMediaActive(false);
            setCallMediaError(null);
            rtcConnectionStateRef.current = null;
            setRtcConnectionState(null);
            setInPipMode(false);
            activeCallRef.current = null;
            setActiveCall(null);
            stopSpeaking();
            if (settingsRef.current.speakerEnabled) playCallEndTone();
            speakForDevice(activeDevice, `${peerSpeakerName} отклонил звонок: ${reason}.`);
          }
          return;
        }

        if (envelope.type === 'call_end') {
          if (!shouldAcceptCallControlPacket(activeCallRef.current?.id, p.callId)) return;
          if (nativeAudioFallbackTimerRef.current !== null) {
            window.clearTimeout(nativeAudioFallbackTimerRef.current);
            nativeAudioFallbackTimerRef.current = null;
          }
          if (nativeAudioRetryTimerRef.current !== null) {
            window.clearTimeout(nativeAudioRetryTimerRef.current);
            nativeAudioRetryTimerRef.current = null;
          }
          if (nativeVideoRetryTimerRef.current !== null) {
            window.clearTimeout(nativeVideoRetryTimerRef.current);
            nativeVideoRetryTimerRef.current = null;
          }
          nativeAudioRetryCountRef.current = 0;
          nativeAudioStartRequestedRef.current = false;
          nativeVideoRetryCountRef.current = 0;
          stopNativeAudioCall();
          stopNativeVideoCall();
          setNativeAudioCallTarget('');
          setNativeVideoCallTarget('');
          setNativeCallAudioRoute(false, false);
          nativeAudioConnectedRef.current = false;
          nativeVideoConnectedRef.current = false;
          setNativeAudioConnected(false);
          setRemoteVideoFrame(null);
          videoRelayRef.current?.stop();
          videoRelayRef.current = null;
          rtcSessionRef.current?.close();
          rtcSessionRef.current = null;
          setLocalStream(null);
          setRemoteStream(null);
          rtcConnectionStateRef.current = null;
          setRtcConnectionState(null);
          setCallMediaError(null);
          setInPipMode(false);
          setNativeMediaActive(false);
          activeCallRef.current = null;
          setActiveCall(null);
          stopSpeaking();
          if (settingsRef.current.speakerEnabled) playCallEndTone();
          return;
        }

        if (envelope.type === 'call_signal') {
          const signal = p as unknown as RtcSignalPayload;
          const callNow = activeCallRef.current;
          if (!shouldAcceptCallControlPacket(callNow?.id, signal.callId)) return;
          const peer = matchedPeer ?? peersRef.current.find((d) => d.id === canonicalSenderId);
          const peerIp = ev.fromIp || peer?.ip;
          const peerPort = peer?.port;
          if (!rtcSessionRef.current && peerIp && peerPort && signal.callId) {
            stopSpeaking();
            setNativeMediaActive(true);
            setNativeAudioCallTarget(signal.callId);
            setNativeCallAudioRoute(true, (callNow?.audioOutput ?? 'speaker') !== 'earpiece');
            rtcConnectionStateRef.current = 'connecting';
            setRtcConnectionState('connecting');
            rtcSessionRef.current = new LocalWifiRtcSession(signal.callId, {
              onSignal: (outSignal) => {
                const latestPeer = peersRef.current.find((d) => d.id === canonicalSenderId);
                const outIp = latestPeer?.ip || peerIp;
                const outPort = latestPeer?.port || peerPort;
                const pkt = wrapWifiPacket(
                  'call_signal',
                  activeDevice.id,
                  activeDevice.ownerName.trim() || activeDevice.assistantName,
                  outSignal as unknown as Record<string, unknown>
                );
                sendNativeWifiPacket(outIp, outPort, JSON.stringify(pkt));
              },
              onLocalStream: (stream) => setLocalStream(stream),
              onRemoteStream: (stream) => setRemoteStream(stream),
              onConnectionStateChange: (st) => {
                rtcConnectionStateRef.current = st;
                setRtcConnectionState(st);
              },
              onError: (err) => setCallMediaError(err),
              waitBeforeAudioCaptureMs: 100,
              iceGatherTimeoutMs: 950,
              localIp: localWifiAddressRef.current?.ip,
              getLocalIp: () => getNativeWifiLocalAddress()?.ip || localWifiAddressRef.current?.ip,
              remoteIp: peerIp,
            });
            if (callNow) {
              rtcSessionRef.current.setMicMuted(callNow.micMuted);
            }
          }
          void rtcSessionRef.current?.handleSignal(
            signal,
            activeCallRef.current?.cameraFacing ?? 'user',
            peerIp
          );
        }
      }
    });

    const pendingCallAction = consumePendingNativeCallAction();
    if (pendingCallAction) {
      window.setTimeout(() => {
        if (pendingCallAction.action === 'accept_call') {
          setInPipMode(false);
          handleAcceptCallRef.current?.();
        } else if (pendingCallAction.action === 'decline_call') {
          handleDeclineCallRef.current?.('вызов отклонён');
        } else if (pendingCallAction.action === 'end_call') {
          handleEndCallRef.current?.();
        }
      }, 60);
    }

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

  const handleToggleWifiListening = useCallback(() => {
    const nextEnabled = !state.settings.wifiListening;
    showWifiStatusRef.current = false;
    setIsWifiScanning(false);
    setScanStatusText(null);
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (!nextEnabled) {
      stopNativeWifiServer();
      setLocalWifiAddress(null);
    }
    setState((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        wifiListening: nextEnabled,
      },
    }));
  }, [state.settings.wifiListening]);

  const handleScanWifi = useCallback(() => {
    if (!state.settings.wifiListening) {
      showWifiStatusRef.current = true;
      setScanStatusText('Сначала включите Wi-Fi кнопкой в шапке чата.');
      return;
    }
    showWifiStatusRef.current = true;
    if (!isNativeWifiAvailable()) {
      setScanStatusText(
        'В браузере Wi-Fi Direct и поиск телефонов рядом ограничены. Полный поиск без роутера работает в Android APK.'
      );
      return;
    }
    startNativeWifiServer(activeDevice);
    const addr = getNativeWifiLocalAddress();
    if (addr) setLocalWifiAddress(addr);
    setIsWifiScanning(true);
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
    }
    scanTimerRef.current = window.setTimeout(() => {
      setIsWifiScanning(false);
      scanTimerRef.current = null;
    }, 12000);
    const p2pStarted = startNativeWifiDirectDiscovery();
    const ok = discoverNativeWifiPeers();
    setScanStatusText(
      p2pStarted || ok
        ? 'Ищу помощника рядом (напрямую по Wi-Fi Direct и в домашней сети)… Включите тот же поиск на втором телефоне.'
        : 'Не удалось запустить поиск в Wi-Fi. Проверьте разрешения и включённый Wi-Fi.'
    );
  }, [state.settings.wifiListening, activeDevice]);

  const handleConnectDirectPeer = useCallback((deviceAddress: string) => {
    showWifiStatusRef.current = true;
    const ok = connectNativeWifiDirectPeer(deviceAddress);
    setScanStatusText(
      ok
        ? 'Отправляю запрос на прямое подключение — нажмите «Принять» на втором телефоне.'
        : 'Не удалось отправить запрос по Wi-Fi Direct. Проверьте разрешения Wi-Fi и геолокации.'
    );
  }, []);

  const handleDisconnectDirect = useCallback(() => {
    showWifiStatusRef.current = true;
    disconnectNativeWifiDirect();
    setP2pConnected(false);
    setScanStatusText('Прямое соединение Wi-Fi Direct отключено.');
  }, []);

  const handleLeavePeer = useCallback((peerId: string) => {
    const target = peersRef.current.find((p) => p.id === peerId);
    for (const [reqId, entry] of Array.from(pendingPairRequestsRef.current.entries())) {
      if (
        entry.peerId === peerId ||
        (target?.ip && entry.ip === target.ip && entry.port === target.port)
      ) {
        pendingPairRequestsRef.current.delete(reqId);
      }
    }
    setIncomingPairRequest((prev) => (prev?.deviceId === peerId ? null : prev));
    setChatOpenPeerId((prev) => (prev === peerId ? null : prev));
    if (target?.connectionKind === 'wifi_direct' && isNativeWifiAvailable()) {
      disconnectNativeWifiDirect();
      setP2pConnected(false);
    }
    setState((prev) => ({
      ...prev,
      peers: prev.peers.filter((p) => p.id !== peerId),
    }));
    showWifiStatusRef.current = true;
    setScanStatusText(
      `Вы покинули чат${target?.assistantName ? ` с ${target.assistantName}` : ''}. Wi-Fi соединение с ним отключено.`
    );
  }, []);

  const handleRequestPair = useCallback(
    (peerId: string) => {
      const target = state.peers.find((p) => p.id === peerId);
      if (!target || !target.ip || !target.port) return;
      let existingPending: PendingPairRequest | undefined;
      for (const item of pendingPairRequestsRef.current.values()) {
        if (item.peerId === peerId || (item.ip === target.ip && item.port === target.port)) {
          existingPending = item;
          break;
        }
      }
      if (!canSendPairRequest(target, existingPending)) return;
      if (existingPending) {
        pendingPairRequestsRef.current.delete(existingPending.requestId);
      }
      showWifiStatusRef.current = true;
      const requestId = `pair-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const pendingEntry: PendingPairRequest = {
        requestId,
        peerId,
        ip: target.ip,
        port: target.port,
        createdAt: Date.now(),
      };
      pendingPairRequestsRef.current.set(requestId, pendingEntry);
      const addr = getNativeWifiLocalAddress();
      const pkt = wrapWifiPacket('pair_request', activeDevice.id, activeDevice.assistantName, {
        requestId,
        ownerName: activeDevice.ownerName,
        ip: addr?.ip ?? '',
        port: addr?.port ?? ALEX_WIFI_DEFAULT_PORT,
        connectionKind: target.connectionKind ?? (isWifiDirectIp(target.ip) ? 'wifi_direct' : 'lan'),
      });
      const ok = sendNativeWifiPacket(target.ip, target.port, JSON.stringify(pkt));
      if (ok) {
        setState((prev) => ({
          ...prev,
          peers: prev.peers.map((p) =>
            p.id === peerId ? { ...p, pairStatus: 'pending_out' } : p
          ),
        }));
        setScanStatusText(`Запрос на подключение отправлен помощнику ${target.assistantName}.`);
      } else {
        pendingPairRequestsRef.current.delete(requestId);
        setScanStatusText(`Не удалось отправить запрос помощнику ${target.assistantName}. Проверьте связь и повторите поиск.`);
      }
    },
    [state.peers, activeDevice]
  );

  const handleRespondPairRequest = useCallback(
    (accepted: boolean) => {
      if (!incomingPairRequest) return;
      showWifiStatusRef.current = true;
      const req = incomingPairRequest;
      const addr = getNativeWifiLocalAddress();
      const pkt = wrapWifiPacket('pair_response', activeDevice.id, activeDevice.assistantName, {
        accepted,
        requestId: req.requestId,
        ownerName: activeDevice.ownerName || activeDevice.assistantName,
        ip: addr?.ip ?? '',
        port: addr?.port ?? ALEX_WIFI_DEFAULT_PORT,
        connectionKind: req.connectionKind,
      });
      const sent = sendNativeWifiPacket(req.ip, req.port, JSON.stringify(pkt));
      if (!sent) {
        setScanStatusText(`Не удалось отправить ответ помощнику ${req.assistantName}. Повторите попытку.`);
        return;
      }
      if (accepted) {
        upsertDiscoveredPeer({
          deviceId: req.deviceId,
          assistantName: req.assistantName,
          ownerName: req.ownerName,
          ip: req.ip,
          port: req.port,
          connectionKind: req.connectionKind,
        }, true);
        setChatOpenPeerId(req.deviceId);
        setActiveTab('chat');
        setScanStatusText(`Подключено к ${req.assistantName} (${req.connectionKind === 'wifi_direct' ? 'Wi-Fi Direct' : 'домашний Wi-Fi'}).`);
      } else {
        setScanStatusText(`Запрос от ${req.assistantName} отклонён.`);
      }
      setIncomingPairRequest(null);
    },
    [incomingPairRequest, activeDevice, upsertDiscoveredPeer]
  );

  const handleConnectManualIp = useCallback(
    (ip: string, port: number) => {
      showWifiStatusRef.current = true;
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

  const handleProbeManualIp = useCallback((ip: string, port: number) => {
    showWifiStatusRef.current = true;
    if (!isNativeWifiAvailable()) {
      setScanStatusText('Проверка связи по IP работает в установленном Android APK.');
      return;
    }
    setScanStatusText(`Проверяю связь с ${ip}:${port}…`);
    const ok = probeNativeWifiPeer(ip, port);
    if (!ok) {
      setScanStatusText('Укажите корректный IP-адрес второго телефона.');
    }
  }, []);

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
      rawBlob?: Blob,
      spokenOverride?: string
    ) => {
      const target = state.peers.find((d) => d.id === toDeviceId);
      if (!target || !target.allowed) return;

      const cleanRawText = rawText.trim();
      const spokenText =
        explicitKind === 'voice_note'
          ? 'Голосовое сообщение'
          : (spokenOverride?.trim() || cleanRawText);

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

      const hasNetworkPeer = Boolean(target.ip && target.port && isNativeWifiAvailable());
      const outgoingPkt = hasNetworkPeer
        ? wrapWifiPacket(
            rawBlob && attachment ? 'file_transfer' : 'chat_message',
            activeDevice.id,
            activeDevice.ownerName.trim() || activeDevice.assistantName,
            { rawText: cleanRawText, spokenText, politeness }
          )
        : null;
      const msgId = outgoingPkt?.packetId ?? `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      const msg: ChatMessage = {
        id: msgId,
        fromDeviceId: activeDevice.id,
        toDeviceId: target.id,
        kind,
        rawText: cleanRawText,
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

      // Отправка по Wi-Fi (текст и голосовые/мелкие вложения через пакеты с реальным подтверждением packet_result)
      if (hasNetworkPeer && target.ip && target.port && outgoingPkt) {
        const peerIp = target.ip;
        const peerPort = target.port;
        if (rawBlob && attachment) {
          void blobToBase64(rawBlob)
            .then((base64) => {
              if (base64.length > 7_500_000) {
                setState((prev) => ({
                  ...prev,
                  messages: prev.messages.map((m) =>
                    m.id === msgId
                      ? {
                          ...m,
                          delivered: false,
                          deliveryError: 'Файл слишком велик для быстрого пакета — отправьте через скрепку.',
                        }
                      : m
                  ),
                }));
                return;
              }
              const filePkt = {
                ...outgoingPkt,
                type: 'file_transfer' as const,
                payload: {
                  kind,
                  name: attachment.name,
                  mimeType: attachment.mimeType,
                  sizeBytes: attachment.sizeBytes,
                  durationSec: attachment.durationSec,
                  rawText: cleanRawText,
                  spokenText,
                  base64,
                },
              };
              const started = sendNativeWifiPacket(peerIp, peerPort, JSON.stringify(filePkt));
              if (!started) {
                setState((prev) => ({
                  ...prev,
                  messages: prev.messages.map((m) =>
                    m.id === msgId
                      ? { ...m, delivered: false, deliveryError: 'Не удалось начать отправку' }
                      : m
                  ),
                }));
              }
            })
            .catch(() => {
              setState((prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  m.id === msgId
                    ? { ...m, delivered: false, deliveryError: 'Ошибка подготовки аудио или файла' }
                    : m
                ),
              }));
            });
        } else {
          const started = sendNativeWifiPacket(peerIp, peerPort, JSON.stringify(outgoingPkt));
          if (!started) {
            setState((prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === msgId
                  ? { ...m, delivered: false, deliveryError: 'Нет активного Wi-Fi соединения' }
                  : m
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
      const hasNetworkPeer = Boolean(target.ip && target.port && isNativeWifiAvailable());
      const pkt = hasNetworkPeer
        ? wrapWifiPacket(
            'library_share',
            activeDevice.id,
            activeDevice.ownerName.trim() || activeDevice.assistantName,
            {
              bundleJson: json,
              entryCount: bundle.entryCount,
            }
          )
        : null;
      const msgId = pkt?.packetId ?? `msg-lib-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const serialized = pkt ? JSON.stringify(pkt) : '';
      const tooLarge = Boolean(pkt && serialized.length > 7_500_000);
      const msg: ChatMessage = {
        id: msgId,
        fromDeviceId: activeDevice.id,
        toDeviceId: target.id,
        kind: 'library_share',
        rawText: `Общая библиотека знаний (${bundle.entryCount} записей)`,
        spokenText: `Отправил общую библиотеку знаний (${bundle.entryCount} записей).`,
        politeness: 'polite',
        timestamp: Date.now(),
        delivered: !hasNetworkPeer,
        deliveryError: tooLarge
          ? 'Библиотека слишком большая для отправки одним пакетом по Wi-Fi.'
          : undefined,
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

      if (hasNetworkPeer && target.ip && target.port && pkt && !tooLarge) {
        const started = sendNativeWifiPacket(target.ip, target.port, serialized);
        if (!started) {
          setState((prev) => ({
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === msgId
                ? { ...m, delivered: false, deliveryError: 'Нет активного Wi-Fi соединения' }
                : m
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
        micMuted: isRemotePeer ? false : !state.settings.micEnabled,
        speakerMuted: isRemotePeer ? false : !state.settings.speakerEnabled,
        audioOutput: 'speaker',
        cameraFacing: 'user',
        videoEnabled: type === 'video',
      };

      nativeAudioConnectedRef.current = false;
      nativeAudioStartRequestedRef.current = false;
      nativeVideoConnectedRef.current = false;
      setNativeAudioConnected(false);
      setRemoteVideoFrame(null);
      nativeAudioRetryCountRef.current = 0;
      nativeVideoRetryCountRef.current = 0;
      rtcConnectionStateRef.current = null;
      setNativeAudioCallTarget(callId);
      setNativeVideoCallTarget(callId);
      activeCallRef.current = call;
      setActiveCall(call);

      if (isRemotePeer && callee.ip && callee.port) {
        const callerOwner = activeDevice.ownerName.trim() || activeDevice.assistantName;
        const pkt = wrapWifiPacket(
          'call_invite',
          activeDevice.id,
          callerOwner,
          { callId, callType: type, ownerName: callerOwner }
        );
        sendNativeWifiPacket(callee.ip, callee.port, JSON.stringify(pkt));
        speakForDevice(activeDevice, `Звоню ${formatCallSpeakerName(callee)}.`, false);
        return;
      }

      const callerLabel = activeDevice.ownerName.trim() || activeDevice.assistantName;
      const greet = callee.ownerGreeting.trim()
        ? `${callee.ownerGreeting.trim()}, `
        : '';
      const announceText =
        type === 'video'
          ? `${greet}${callerLabel} звонит вам по видеосвязи. Ответить?`
          : `${greet}${callerLabel} звонит вам. Ответить?`;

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
    if (!callNow) return;
    stopSpeaking();
    setInPipMode(false);
    setActiveCall((prev) =>
      prev
        ? {
            ...prev,
            status: 'connected',
            connectedAt: prev.connectedAt ?? Date.now(),
            micMuted: false,
            speakerMuted: false,
          }
        : null
    );
    setState((prev) => ({
      ...prev,
      settings: { ...prev.settings, nightReplied: true },
    }));
    setCallMediaError(null);
    nativeAudioConnectedRef.current = false;
    nativeAudioStartRequestedRef.current = false;
    nativeVideoConnectedRef.current = false;
    setNativeAudioConnected(false);
    setRemoteVideoFrame(null);
    nativeAudioRetryCountRef.current = 0;
    nativeVideoRetryCountRef.current = 0;
    setNativeAudioCallTarget(callNow.id);
    setNativeVideoCallTarget(callNow.id);
    setNativeCallAudioRoute(true, callNow.audioOutput !== 'earpiece');
    rtcConnectionStateRef.current = 'connecting';
    setRtcConnectionState('connecting');
    setNativeMediaActive(true);
    if (callNow.videoEnabled && isNativeVideoCallAvailable() && !videoRelayRef.current) {
      const relay = new WifiVideoRelay({
        onFrame: (b64) => sendNativeVideoFrame(b64),
        onLocalStream: (stream) => setLocalStream(stream),
        onError: (msg) => setCallMediaError(msg),
      });
      videoRelayRef.current = relay;
      void relay.start(callNow.cameraFacing);
    }
    const peerId =
      callNow.fromDeviceId === activeDevice.id
        ? callNow.toDeviceId
        : callNow.fromDeviceId;
    const peer = peersRef.current.find((d) => d.id === peerId);
    if (peer?.ip && peer?.port && isNativeWifiAvailable()) {
      const myOwner = activeDevice.ownerName.trim() || activeDevice.assistantName;
      const pktJson = JSON.stringify(
        wrapWifiPacket('call_answer', activeDevice.id, myOwner, {
          callId: callNow.id,
          accepted: true,
          ownerName: myOwner,
        })
      );
      sendNativeWifiPacket(peer.ip, peer.port, pktJson);
      window.setTimeout(() => {
        if (
          activeCallRef.current?.id === callNow.id &&
          !nativeAudioConnectedRef.current &&
          !rtcSessionRef.current
        ) {
          const retryPeer = peersRef.current.find((d) => d.id === peerId) ?? peer;
          if (retryPeer.ip && retryPeer.port) {
            sendNativeWifiPacket(retryPeer.ip, retryPeer.port, pktJson);
          }
        }
      }, 650);
    }
  }, [activeDevice.id, activeDevice.ownerName, activeDevice.assistantName]);

  const handleDeclineCall = useCallback(
    (reason: string) => {
      const callNow = activeCallRef.current;
      if (!callNow) return;
      activeCallRef.current = null;
      const caller = activeDevice;
      const peerId =
        callNow.fromDeviceId === activeDevice.id
          ? callNow.toDeviceId
          : callNow.fromDeviceId;
      const callee = peersRef.current.find((d) => d.id === peerId);
      if (callee?.ip && callee?.port && isNativeWifiAvailable()) {
        const pktJson = JSON.stringify(
          wrapWifiPacket(
            'call_answer',
            activeDevice.id,
            activeDevice.ownerName.trim() || activeDevice.assistantName,
            { callId: callNow.id, accepted: false, reason }
          )
        );
        sendNativeWifiPacket(callee.ip, callee.port, pktJson);
        window.setTimeout(() => {
          sendNativeWifiPacket(callee.ip!, callee.port!, pktJson);
        }, 450);
      }
      if (callee) {
        const calleeLabel = callee.ownerName.trim() || callee.assistantName;
        const feedback = `${calleeLabel} отклонил ${
          callNow.type === 'video' ? 'видеозвонок' : 'звонок'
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
      }
      if (nativeAudioFallbackTimerRef.current !== null) {
        window.clearTimeout(nativeAudioFallbackTimerRef.current);
        nativeAudioFallbackTimerRef.current = null;
      }
      if (nativeAudioRetryTimerRef.current !== null) {
        window.clearTimeout(nativeAudioRetryTimerRef.current);
        nativeAudioRetryTimerRef.current = null;
      }
      if (nativeVideoRetryTimerRef.current !== null) {
        window.clearTimeout(nativeVideoRetryTimerRef.current);
        nativeVideoRetryTimerRef.current = null;
      }
      nativeAudioRetryCountRef.current = 0;
      nativeAudioStartRequestedRef.current = false;
      nativeVideoRetryCountRef.current = 0;
      stopNativeAudioCall();
      stopNativeVideoCall();
      setNativeAudioCallTarget('');
      setNativeVideoCallTarget('');
      setNativeCallAudioRoute(false, false);
      nativeAudioConnectedRef.current = false;
      nativeVideoConnectedRef.current = false;
      setNativeAudioConnected(false);
      setRemoteVideoFrame(null);
      videoRelayRef.current?.stop();
      videoRelayRef.current = null;
      rtcSessionRef.current?.close();
      rtcSessionRef.current = null;
      setLocalStream(null);
      setRemoteStream(null);
      rtcConnectionStateRef.current = null;
      setRtcConnectionState(null);
      setCallMediaError(null);
      setInPipMode(false);
      setNativeMediaActive(false);
      setActiveCall(null);
      stopSpeaking();
      if (settingsRef.current.speakerEnabled) playCallEndTone();
    },
    [activeDevice]
  );

  const handleEndCall = useCallback(() => {
    const callNow = activeCallRef.current;
    if (!callNow) return;
    activeCallRef.current = null;
    const peerId =
      callNow.fromDeviceId === activeDevice.id
        ? callNow.toDeviceId
        : callNow.fromDeviceId;
    const callee = peersRef.current.find((d) => d.id === peerId);
    if (callee?.ip && callee?.port && isNativeWifiAvailable()) {
      const pktJson = JSON.stringify(
        wrapWifiPacket('call_end', activeDevice.id, activeDevice.assistantName, {
          callId: callNow.id,
        })
      );
      sendNativeWifiPacket(callee.ip, callee.port, pktJson);
      window.setTimeout(() => {
        sendNativeWifiPacket(callee.ip!, callee.port!, pktJson);
      }, 450);
    }
    if (callee) {
      const text = `${callNow.type === 'video' ? 'Видеозвонок' : 'Звонок'} завершён.`;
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
    if (nativeAudioFallbackTimerRef.current !== null) {
      window.clearTimeout(nativeAudioFallbackTimerRef.current);
      nativeAudioFallbackTimerRef.current = null;
    }
    if (nativeAudioRetryTimerRef.current !== null) {
      window.clearTimeout(nativeAudioRetryTimerRef.current);
      nativeAudioRetryTimerRef.current = null;
    }
    if (nativeVideoRetryTimerRef.current !== null) {
      window.clearTimeout(nativeVideoRetryTimerRef.current);
      nativeVideoRetryTimerRef.current = null;
    }
    nativeAudioRetryCountRef.current = 0;
    nativeAudioStartRequestedRef.current = false;
    nativeVideoRetryCountRef.current = 0;
    stopNativeAudioCall();
    stopNativeVideoCall();
    setNativeAudioCallTarget('');
    setNativeVideoCallTarget('');
    setNativeCallAudioRoute(false, false);
    nativeAudioConnectedRef.current = false;
    nativeVideoConnectedRef.current = false;
    setNativeAudioConnected(false);
    setRemoteVideoFrame(null);
    videoRelayRef.current?.stop();
    videoRelayRef.current = null;
    rtcSessionRef.current?.close();
    rtcSessionRef.current = null;
    setLocalStream(null);
    setRemoteStream(null);
    rtcConnectionStateRef.current = null;
    setRtcConnectionState(null);
    setCallMediaError(null);
    setInPipMode(false);
    setNativeMediaActive(false);
    setActiveCall(null);
    stopSpeaking();
    if (settingsRef.current.speakerEnabled) playCallEndTone();
  }, [activeDevice.id, activeDevice.assistantName]);

  useEffect(() => {
    handleAcceptCallRef.current = handleAcceptCall;
    handleDeclineCallRef.current = handleDeclineCall;
    handleEndCallRef.current = handleEndCall;
  }, [handleAcceptCall, handleDeclineCall, handleEndCall]);

  useEffect(() => {
    if (!activeCall) {
      updateNativeCallNotification(false, '', '', false, '', 'none');
      setInPipMode(false);
      return;
    }
    const peerId =
      activeCall.fromDeviceId === activeDevice.id
        ? activeCall.toDeviceId
        : activeCall.fromDeviceId;
    const peer = state.peers.find((d) => d.id === peerId);
    const peerLabel = peer ? formatCallSpeakerName(peer) : 'Собеседник';
    const isVideo = activeCall.type === 'video' || activeCall.videoEnabled;
    const callState =
      activeCall.status === 'connected'
        ? 'connected'
        : activeCall.status === 'outgoing'
          ? 'outgoing'
          : 'incoming';
    const statusText =
      activeCall.status === 'connected'
        ? activeCall.videoEnabled
          ? 'Идёт видеозвонок — нажмите, чтобы вернуться'
          : 'Идёт аудиозвонок — нажмите, чтобы вернуться'
        : activeCall.status === 'outgoing'
          ? 'Исходящий вызов…'
          : isVideo
            ? 'Входящий видеозвонок'
            : 'Входящий аудиозвонок';
    updateNativeCallNotification(true, peerLabel, statusText, isVideo, peerId, callState);
  }, [activeCall, activeDevice.id, state.peers]);

  useEffect(() => {
    handleSendMessageRef.current = (toDeviceId, rawText, politeness) => {
      handleSendMessage(toDeviceId, rawText, politeness);
    };
  }, [handleSendMessage]);

  const resolveTimerTargetPeers = useCallback(
    (timer: { fallbackTargetDeviceId?: string; fallbackTargetName?: string }): DeviceProfile[] => {
      const peerList = peersRef.current.filter((p) => p.allowed);
      const found: DeviceProfile[] = [];
      const addUnique = (p?: DeviceProfile | null) => {
        if (p && !found.some((x) => x.id === p.id)) found.push(p);
      };
      if (timer.fallbackTargetDeviceId) {
        addUnique(peerList.find((p) => p.id === timer.fallbackTargetDeviceId));
      }
      if (timer.fallbackTargetName) {
        addUnique(findTargetDevice(timer.fallbackTargetName, peerList, activeDevice.id));
      }
      const s = settingsRef.current;
      if (found.length === 0 && s.timerForwardEnabled && s.timerForwardPeerIds?.length) {
        for (const id of s.timerForwardPeerIds) {
          addUnique(peerList.find((p) => p.id === id));
        }
      }
      return found;
    },
    [activeDevice.id]
  );

  const sendTimerEscalation = useCallback(
    (timer: TimerItem): DeviceProfile[] => {
      const targets = resolveTimerTargetPeers(timer);
      if (targets.length === 0) return [];
      const senderOwner = activeDevice.ownerName.trim() || activeDevice.assistantName;
      const escalationId = timer.escalationId || timer.id;
      const msgText = `Таймер от ${senderOwner}: «${timer.label}» — ответа нет. Пожалуйста, подтвердите!`;

      for (const peer of targets) {
        const msgId = `esc-out-${escalationId}-${peer.id}`;
        const localMsg: ChatMessage = {
          id: msgId,
          fromDeviceId: activeDevice.id,
          toDeviceId: peer.id,
          kind: 'text',
          rawText: msgText,
          spokenText: msgText,
          politeness: 'polite',
          timestamp: Date.now(),
          delivered: !peer.ip,
          announced: true,
          protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
        };
        seenIncomingIdsRef.current.add(msgId);
        setState((prev) => ({
          ...prev,
          messages: prev.messages.some((m) => m.id === msgId)
            ? prev.messages
            : [...prev.messages, localMsg],
        }));

        if (peer.ip && peer.port && isNativeWifiAvailable()) {
          const pkt = wrapWifiPacket(
            'timer_escalation',
            activeDevice.id,
            senderOwner,
            {
              escalationId,
              label: timer.label,
              senderOwnerName: senderOwner,
              senderAssistantName: activeDevice.assistantName,
              ringDurationSec: 300,
              repeatIntervalSec: 30,
            }
          );
          const sent = sendNativeWifiPacket(peer.ip, peer.port, JSON.stringify(pkt));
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
      return targets;
    },
    [activeDevice, resolveTimerTargetPeers]
  );

  const handleForwardTimerNow = useCallback(
    (timerId: string) => {
      const timer = timersRef.current.find((t) => t.id === timerId);
      if (!timer) return;
      const sentTo = sendTimerEscalation(timer);
      if (sentTo.length > 0) {
        setState((prev) => ({
          ...prev,
          timers: prev.timers.map((t) =>
            t.id === timerId ? { ...t, fallbackSent: true } : t
          ),
        }));
        const names = sentTo.map((p) => p.ownerName.trim() || p.assistantName).join(', ');
        speakForDevice(activeDevice, `Переслал таймер «${timer.label}» помощнику: ${names}.`, true);
      } else {
        speakForDevice(activeDevice, 'Не найдены подключённые помощники в разделе «Чаты».', true);
      }
    },
    [activeDevice, sendTimerEscalation, speakForDevice]
  );

  const finishSosCapture = useCallback(() => {
    const session = sosSessionRef.current;
    if (!session || session.finished) return;
    session.finished = true;
    if (sosIntervalRef.current !== null) {
      window.clearInterval(sosIntervalRef.current);
      sosIntervalRef.current = null;
    }
    if (sosRestartTimerRef.current !== null) {
      window.clearTimeout(sosRestartTimerRef.current);
      sosRestartTimerRef.current = null;
    }
    stopDictationRef.current();
    sosSessionRef.current = null;
    setActiveSosCapture(null);

    const fullText = [...session.chunks, session.partial]
      .map((s) => s.trim())
      .filter(Boolean)
      .join('. ');
    const senderOwner = activeDevice.ownerName.trim() || activeDevice.assistantName;
    const summaryText = fullText || 'Дополнительных слов за минуту не прозвучало.';

    for (const peer of session.targetPeers) {
      const msgId = `sos-follow-out-${session.sosId}-${peer.id}`;
      const localMsg: ChatMessage = {
        id: msgId,
        fromDeviceId: activeDevice.id,
        toDeviceId: peer.id,
        kind: 'text',
        rawText: `Продолжение SOS (60 сек): ${summaryText}`,
        spokenText: summaryText,
        politeness: 'short',
        timestamp: Date.now(),
        delivered: !peer.ip,
        announced: true,
        protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
      };
      seenIncomingIdsRef.current.add(msgId);
      setState((prev) => ({
        ...prev,
        messages: [...prev.messages, localMsg],
      }));
      if (peer.ip && peer.port && isNativeWifiAvailable()) {
        const pkt = wrapWifiPacket('sos_followup', activeDevice.id, senderOwner, {
          sosId: session.sosId,
          fullText: summaryText,
          senderOwnerName: senderOwner,
        });
        sendNativeWifiPacket(peer.ip, peer.port, JSON.stringify(pkt));
      }
    }
    speakForDevice(activeDevice, 'Запись СОС отправлена выбранным помощникам.', true);
  }, [activeDevice, speakForDevice]);

  const startSosEmergency = useCallback(
    (initialText: string) => {
      const s = settingsRef.current;
      const peerList = peersRef.current.filter((p) => p.allowed);
      const selectedIds =
        s.sosPeerIds && s.sosPeerIds.length > 0
          ? s.sosPeerIds
          : s.timerForwardPeerIds ?? [];
      const targets = selectedIds
        .map((id) => peerList.find((p) => p.id === id))
        .filter((p): p is DeviceProfile => Boolean(p));

      if (targets.length === 0) {
        speakForDevice(
          activeDevice,
          'Команда СОС получена, но в настройках не выбраны подключённые помощники. Откройте Настройки, раздел Пересылка по Wi-Fi: таймер и SOS.',
          true
        );
        return;
      }

      if (sosSessionRef.current && !sosSessionRef.current.finished) {
        finishSosCapture();
      }

      const sosId = `sos-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const senderOwner = activeDevice.ownerName.trim() || activeDevice.assistantName;
      const endsAt = Date.now() + 60_000;

      // 1. НЕМЕДЛЕННО отправляем срочный сигнал тревоги всем фиксированным SOS-помощникам
      for (const peer of targets) {
        const msgId = `sos-out-${sosId}-${peer.id}`;
        const localMsg: ChatMessage = {
          id: msgId,
          fromDeviceId: activeDevice.id,
          toDeviceId: peer.id,
          kind: 'text',
          rawText: `ТРЕВОГА SOS: ${initialText}`,
          spokenText: `Тревога SOS: ${initialText}`,
          politeness: 'short',
          timestamp: Date.now(),
          delivered: !peer.ip,
          announced: true,
          protocolVersion: ALEX_WIFI_PROTOCOL_VERSION,
        };
        seenIncomingIdsRef.current.add(msgId);
        setState((prev) => ({
          ...prev,
          messages: [...prev.messages, localMsg],
        }));

        if (peer.ip && peer.port && isNativeWifiAvailable()) {
          const pkt = wrapWifiPacket('sos_alert', activeDevice.id, senderOwner, {
            sosId,
            initialText,
            senderOwnerName: senderOwner,
            senderAssistantName: activeDevice.assistantName,
          });
          const sent = sendNativeWifiPacket(peer.ip, peer.port, JSON.stringify(pkt));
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

      // 2. НЕ выключаем микрофон: слушаем всё сказанное в течение 60 секунд и досылаем продолжение
      sosSessionRef.current = {
        sosId,
        targetPeers: targets,
        initialText,
        chunks: initialText ? [initialText] : [],
        partial: '',
        endsAt,
        finished: false,
      };
      setActiveSosCapture({
        remainingSec: 60,
        transcript: initialText,
        targetCount: targets.length,
      });

      const listenLoop = () => {
        const sess = sosSessionRef.current;
        if (!sess || sess.finished) return;
        if (Date.now() >= sess.endsAt) {
          finishSosCapture();
          return;
        }
        startDictationRef.current(
          (finalText) => {
            const cur = sosSessionRef.current;
            if (!cur || cur.finished) return;
            const cleanedChunk = finalText.trim();
            if (cleanedChunk) {
              cur.chunks.push(cleanedChunk);
            }
            cur.partial = '';
            setActiveSosCapture({
              remainingSec: Math.max(0, Math.ceil((cur.endsAt - Date.now()) / 1000)),
              transcript: cur.chunks.join('. '),
              targetCount: cur.targetPeers.length,
            });
            if (Date.now() < cur.endsAt) {
              sosRestartTimerRef.current = window.setTimeout(listenLoop, 260);
            } else {
              finishSosCapture();
            }
          },
          (partialText) => {
            const cur = sosSessionRef.current;
            if (!cur || cur.finished) return;
            cur.partial = partialText.trim();
            setActiveSosCapture({
              remainingSec: Math.max(0, Math.ceil((cur.endsAt - Date.now()) / 1000)),
              transcript: [...cur.chunks, cur.partial].filter(Boolean).join('. '),
              targetCount: cur.targetPeers.length,
            });
          }
        );
      };

      listenLoop();

      if (sosIntervalRef.current !== null) window.clearInterval(sosIntervalRef.current);
      sosIntervalRef.current = window.setInterval(() => {
        const cur = sosSessionRef.current;
        if (!cur || cur.finished) return;
        const left = Math.max(0, Math.ceil((cur.endsAt - Date.now()) / 1000));
        setActiveSosCapture({
          remainingSec: left,
          transcript: [...cur.chunks, cur.partial].filter(Boolean).join('. '),
          targetCount: cur.targetPeers.length,
        });
        if (left <= 0) {
          finishSosCapture();
        }
      }, 1000);
    },
    [activeDevice, finishSosCapture, speakForDevice]
  );

  // Таймеры с голосовым повтором каждые 30 сек в течение выбранного времени до подтверждения
  // и срочной пересылкой другому помощнику (пакет timer_escalation), если пользователь не откликнулся.
  useEffect(() => {
    const intervalId = window.setInterval(() => {
      const currentTimers = timersRef.current;
      if (currentTimers.length === 0) return;

      let speechToTrigger: string | null = null;
      let changed = false;
      const timersToEscalate: TimerItem[] = [];
      const greet = activeDevice.ownerGreeting.trim()
        ? `${activeDevice.ownerGreeting.trim()}, `
        : '';
      const defaultForwardDelay = settingsRef.current.timerForwardDelaySec ?? 300;
      const defaultRingDuration = settingsRef.current.timerRingDurationSec ?? 300;
      const now = Date.now();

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
              repeatIntervalSec: timer.repeatIntervalSec ?? 30,
              ringDurationSec: timer.ringDurationSec ?? defaultRingDuration,
              forwardDelaySec: timer.forwardDelaySec ?? defaultForwardDelay,
              ringStartedAt: now,
              nextRepeatInSec: timer.repeatIntervalSec ?? 30,
            };
          }
          return { ...timer, remainingSec: timer.remainingSec - 1 };
        }
        if (timer.status === 'ringing') {
          changed = true;
          const startedAt = timer.ringStartedAt ?? now;
          const maxDuration = timer.ringDurationSec ?? 300;
          const forwardDelay = timer.forwardDelaySec ?? defaultForwardDelay;
          const intervalSec = timer.repeatIntervalSec ?? 30;
          const elapsedSec = Math.floor((now - startedAt) / 1000);

          const hasTarget =
            Boolean(timer.fallbackTargetName) ||
            Boolean(timer.fallbackTargetDeviceId) ||
            (Boolean(settingsRef.current.timerForwardEnabled) &&
              (settingsRef.current.timerForwardPeerIds?.length ?? 0) > 0);

          if (
            timer.source !== 'remote' &&
            timer.alertType !== 'sos' &&
            hasTarget &&
            !timer.fallbackSent &&
            elapsedSec >= forwardDelay
          ) {
            timersToEscalate.push(timer);
            return {
              ...timer,
              fallbackSent: true,
              status: elapsedSec >= maxDuration ? 'done' : 'ringing',
              remainingSec: 0,
              nextRepeatInSec: intervalSec,
              ringStartedAt: startedAt,
            };
          }

          if (timer.source === 'remote' && elapsedSec >= maxDuration) {
            return { ...timer, status: 'done', remainingSec: 0 };
          }

          if (timer.source !== 'remote' && timer.alertType !== 'sos' && elapsedSec >= maxDuration) {
            if (hasTarget && !timer.fallbackSent && elapsedSec < forwardDelay) {
              return timer;
            }
            return { ...timer, status: 'done', remainingSec: 0 };
          }

          if (timer.nextRepeatInSec <= 1) {
            if (!speechToTrigger) {
              speechToTrigger =
                timer.alertType === 'sos'
                  ? `Повторяю тревогу СОС от ${timer.fromOwnerName || 'пользователя'}: ${timer.label}. Скажите «услышал».`
                  : timer.source === 'remote'
                    ? `Повторяю срочный таймер от ${timer.fromOwnerName || 'пользователя'}: ${timer.label}. Скажите «услышал».`
                    : `Повторяю: ${timer.label}. Пожалуйста, подтвердите — скажите «услышал».`;
            }
            return {
              ...timer,
              repeatStep: timer.repeatStep + 1,
              nextRepeatInSec: intervalSec,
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

      if (timersToEscalate.length > 0) {
        for (const t of timersToEscalate) {
          const sentTo = sendTimerEscalation(t);
          if (sentTo.length > 0) {
            const names = sentTo.map((p) => p.ownerName.trim() || p.assistantName).join(', ');
            speechToTrigger = `Вы не откликнулись. Пересылаю срочный таймер «${t.label}» помощнику: ${names}.`;
          } else if (t.fallbackTargetName) {
            speechToTrigger = `Вы не откликнулись на таймер «${t.label}», но устройство «${t.fallbackTargetName}» не найдено в списке чатов по Wi-Fi.`;
          }
        }
      }

      if (speechToTrigger) {
        speakForDevice(activeDevice, speechToTrigger, true);
      }
    }, 1000);

    return () => window.clearInterval(intervalId);
  }, [activeDevice, sendTimerEscalation, speakForDevice]);

  const handleAckTimer = useCallback(
    (timerId: string) => {
      const targetTimer = timersRef.current.find((t) => t.id === timerId);
      if (targetTimer?.source === 'remote' && targetTimer.fromDeviceId) {
        const senderPeer = peersRef.current.find((p) => p.id === targetTimer.fromDeviceId);
        if (senderPeer?.ip && senderPeer?.port && isNativeWifiAvailable()) {
          const ackBy = activeDevice.ownerName.trim() || activeDevice.assistantName;
          const pkt = wrapWifiPacket('timer_ack', activeDevice.id, ackBy, {
            escalationId: targetTimer.escalationId || targetTimer.id,
            label: targetTimer.label,
            acknowledgedBy: ackBy,
          });
          sendNativeWifiPacket(senderPeer.ip, senderPeer.port, JSON.stringify(pkt));
        }
      }
      setState((prev) => ({
        ...prev,
        timers: prev.timers.map((t) =>
          t.id === timerId ? { ...t, status: 'done', remainingSec: 0 } : t
        ),
        settings: { ...prev.settings, nightReplied: true },
      }));
      speakForDevice(activeDevice, 'Хорошо, подтвердил. Повторять больше не буду.');
    },
    [activeDevice, speakForDevice]
  );

  // Прямой голосовой запрос в Qwen без библиотеки знаний и обработчиков команд.
  const handleQwenOnlyQuery = useCallback(async (rawInput: string) => {
    const query = rawInput.trim();
    if (!query) return;
    setLastUserQuery(query);
    const previousTurns = conversationHistoryRef.current.slice(0, 8).reverse().map((entry) => ({ role: entry.role, content: entry.text }));
    appendHistory({ role: 'user', speakerName: activeDevice.ownerName.trim() || 'Вы', text: query, source: 'local' });
    setIsThinking(true);
    try {
      const knowledgeMatches = await findKnowledgeMatches(query, { limit: 5, minScore: 0.3 }).catch(() => []);
      const result = await generateLocalReply({
        prompt: query,
        assistantName: activeDevice.assistantName,
        ragContext: knowledgeMatches.map((match) => ({
          query: match.entry.query,
          answer: match.entry.answer,
          scope: match.entry.scope,
        })),
        history: previousTurns,
        thinkingSeconds: state.settings.qwenThinkingSeconds ?? 35,
        cpuThreads: state.settings.qwenCpuThreads ?? 3,
        maxTokens: 240,
      });
      const answer = result.status === 'success'
        ? result.text
        : result.status === 'not_available'
          ? 'Локальная модель Qwen не установлена. Откройте «Настройки» → «Локальная модель Qwen» и установите GGUF-файл.'
          : result.status === 'timeout'
            ? `Qwen не успела ответить за ${state.settings.qwenThinkingSeconds ?? 35} секунд. Можно увеличить время обдумывания в настройках.`
            : result.message || 'Не удалось получить ответ от Qwen.';
      appendHistory({ role: 'assistant', speakerName: activeDevice.assistantName, text: answer, source: 'local', nightPhase: state.settings.nightMode ? 'quiet_reply' : 'day' });
      if (state.settings.speakerEnabled) speakForDevice(activeDevice, answer);
    } finally {
      setIsThinking(false);
    }
  }, [activeDevice, appendHistory, speakForDevice, state.settings.qwenThinkingSeconds, state.settings.qwenCpuThreads, state.settings.nightMode, state.settings.speakerEnabled]);

  useEffect(() => {
    handleQwenOnlyQueryRef.current = handleQwenOnlyQuery;
  }, [handleQwenOnlyQuery]);

  // Обработка команд голосом и текстом через AssistantEngine
  const handleCommand = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      recordNativeDiagnosticEvent('web.command_received_len_' + trimmed.length);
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
        recordNativeDiagnosticEvent('web.command_reply_len_' + text.length + '_source_' + source);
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
          void videoRelayRef.current?.switchFacing('environment');
          void rtcSessionRef.current?.switchCameraFacing('environment');
          reply('Включил заднюю камеру.');
          return;
        }
        if (lower.includes('передняя камера') || lower.includes('фронтальная камера')) {
          setActiveCall((p) => (p ? { ...p, cameraFacing: 'user' } : null));
          void videoRelayRef.current?.switchFacing('user');
          void rtcSessionRef.current?.switchCameraFacing('user');
          reply('Включил переднюю камеру.');
          return;
        }
        if (lower.includes('переключи камеру')) {
          setActiveCall((p) => {
            if (!p) return null;
            const nextFacing = p.cameraFacing === 'user' ? 'environment' : 'user';
            void videoRelayRef.current?.switchFacing(nextFacing);
            void rtcSessionRef.current?.switchCameraFacing(nextFacing);
            return { ...p, cameraFacing: nextFacing };
          });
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

      // Передача сообщения в чат другому помощнику (понимает падежи имён, латиницу Jarvis <-> Джарвис и фразы «отправить в чат сообщение...»)
      const peerMsgCmd = parsePeerMessageCommand(
        cleaned,
        state.peers,
        activeDevice.id,
        activeDevice.assistantName
      );
      if (peerMsgCmd) {
        const { target, messageBody } = peerMsgCmd;
        const ownerSpoken = formatPoliteMessage(
          activeDevice,
          target,
          messageBody,
          state.settings.politenessDefault
        );
        handleSendMessage(
          target.id,
          messageBody,
          state.settings.politenessDefault,
          undefined,
          undefined,
          undefined,
          ownerSpoken
        );
        setActiveTab('chat');
        const targetLabel = target.ownerName.trim() || target.assistantName;
        reply(`Передал для ${targetLabel}: «${messageBody}».`);
        return;
      }

      // Не пускаем явные команды отправки сообщений в Qwen (чтобы не было выдумок и таймаута 35 сек)
      const unmatchedPeerMsg = detectUnmatchedPeerMessageIntent(
        cleaned,
        state.peers,
        activeDevice.id,
        activeDevice.assistantName
      );
      if (unmatchedPeerMsg) {
        if (unmatchedPeerMsg.kind === 'disabled_target') {
          reply(
            `Контакт «${unmatchedPeerMsg.disabledName || 'помощник'}» сейчас отключён. Включите его в разделе «Собеседники», и я отправлю сообщение.`
          );
        } else if (unmatchedPeerMsg.kind === 'empty_body') {
          reply('Что именно передать? Скажите, например: «Отправь Джарвису купить хлеб».');
        } else if (unmatchedPeerMsg.availableTargets.length > 0) {
          reply(
            `Не понял получателя для сообщения. Доступны: ${unmatchedPeerMsg.availableTargets.join(', ')}. Скажите, например: «Отправь сообщение ${unmatchedPeerMsg.availableTargets[0]}: купить хлеб».`
          );
        } else {
          reply(
            'Сейчас нет подключённых помощников по Wi-Fi. Сначала соедините телефоны в разделе «Собеседники», затем повторите отправку.'
          );
        }
        return;
      }

      // Экстренная команда SOS: сразу шлём тревогу выбранным помощникам и не выключаем микрофон 60 сек
      if (state.settings.sosEnabled !== false) {
        const sosCmd = parseSosCommand(cleaned);
        if (sosCmd) {
          startSosEmergency(sosCmd.initialText);
          return;
        }
      }

      // Таймер с независимым временем голосовых повторов и пересылки по Wi-Fi
      const parsedTimer = parseTimerCommand(cleaned);
      if (parsedTimer) {
        const matchedFallbackPeer = parsedTimer.fallbackTargetName
          ? findTargetDevice(parsedTimer.fallbackTargetName, state.peers, activeDevice.id)
          : null;
        const defaultForwardIds = state.settings.timerForwardEnabled
          ? state.settings.timerForwardPeerIds ?? []
          : [];
        const delaySec = state.settings.timerForwardDelaySec ?? 300;
        const ringDurationSec = state.settings.timerRingDurationSec ?? 300;
        const repeatIntervalSec = state.settings.timerRepeatIntervalSec ?? 30;
        const durationLabel = formatRussianDuration(parsedTimer.durationSec);
        const timer: TimerItem = {
          id: `timer-${Date.now()}`,
          label: parsedTimer.label,
          durationSec: parsedTimer.durationSec,
          remainingSec: parsedTimer.durationSec,
          status: 'running',
          repeatStep: 0,
          repeatIntervalSec,
          ringDurationSec,
          forwardDelaySec: delaySec,
          nextRepeatInSec: repeatIntervalSec,
          createdAt: Date.now(),
          ...(parsedTimer.fallbackTargetName
            ? {
                fallbackTargetName: parsedTimer.fallbackTargetName,
                ...(matchedFallbackPeer
                  ? { fallbackTargetDeviceId: matchedFallbackPeer.id }
                  : {}),
                fallbackSent: false,
              }
            : defaultForwardIds.length > 0
              ? {
                  fallbackTargetDeviceId: defaultForwardIds[0],
                  fallbackSent: false,
                }
              : {}),
        };
        setState((prev) => ({ ...prev, timers: [timer, ...prev.timers] }));
        if (parsedTimer.fallbackTargetName) {
          reply(
            matchedFallbackPeer
              ? `Поставил таймер на ${durationLabel}: ${parsedTimer.label}. Если не откликнетесь за ${formatRussianDuration(delaySec)}, отправлю срочный таймер помощнику «${
                  matchedFallbackPeer.ownerName ||
                  matchedFallbackPeer.assistantName ||
                  parsedTimer.fallbackTargetName
                }».`
              : `Поставил таймер на ${durationLabel}: ${parsedTimer.label}. Внимание: контакт «${parsedTimer.fallbackTargetName}» пока не добавлен в список устройств по домашнему Wi-Fi.`
          );
        } else if (defaultForwardIds.length > 0) {
          reply(
            `Поставил таймер на ${durationLabel}: ${parsedTimer.label}. Если не откликнетесь за ${formatRussianDuration(delaySec)}, перешлю его помощникам по умолчанию.`
          );
        } else {
          reply(`Поставил таймер на ${durationLabel}: ${parsedTimer.label}. Озвучу голосом.`);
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

        const lookupKnowledgeMatches = (query: string, limit: number, minScore: number) =>
          Promise.race([
            findKnowledgeMatches(query, { limit, minScore }).catch(() => []),
            new Promise<never[]>((resolve) => window.setTimeout(() => resolve([]), 1500)),
          ]);

        const previousUserTurn = previousConversation.find((entry) => entry.role === 'user');
        const [directRagMatches, contextualRagMatches] = await Promise.all([
          lookupKnowledgeMatches(cleaned, 3, 0.36),
          previousUserTurn
            ? lookupKnowledgeMatches(`${previousUserTurn.text} ${cleaned}`, 2, 0.42)
            : Promise.resolve([]),
        ]);

        const mergedRagMap = new Map<string, typeof directRagMatches[number]>();
        for (const match of [...directRagMatches, ...contextualRagMatches]) {
          const prev = mergedRagMap.get(match.entry.id);
          if (!prev || match.score > prev.score) {
            mergedRagMap.set(match.entry.id, match);
          }
        }
        const topRagMatches = Array.from(mergedRagMap.values())
          .sort((a, b) => b.score - a.score)
          .slice(0, 3);

        const recentTurns = previousConversation
          .slice(0, 2)
          .reverse()
          .map((entry) => ({ role: entry.role, content: entry.text }));
        const llmResult = await generateLocalReply({
          prompt: cleaned,
          assistantName: activeDevice.assistantName,
          ragContext: topRagMatches.map((match) => ({
            query: match.entry.query,
            answer: match.entry.answer,
            scope: match.entry.scope,
          })),
          history: recentTurns,
          thinkingSeconds: state.settings.qwenThinkingSeconds ?? 35,
          cpuThreads: state.settings.qwenCpuThreads ?? 3,
          maxTokens: 240,
        }).catch(() => ({ status: 'error' as const }));
        if (llmResult.status === 'success') {
          reply(llmResult.text, 'local');
          return;
        }
        if (topRagMatches[0] && topRagMatches[0].rawScore >= 0.48) {
          reply(topRagMatches[0].entry.answer, 'local');
          return;
        }

        const llmNotice = llmResult.status === 'not_available'
          ? 'Локальная модель Qwen не установлена. Откройте «Настройки» → «Локальная модель Qwen» и скачайте или импортируйте GGUF-файл.'
          : llmResult.status === 'timeout'
            ? `Qwen не успела ответить за ${state.settings.qwenThinkingSeconds ?? 35} секунд. Попробуйте повторить запрос.`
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
      state.settings.sosEnabled,
      state.settings.timerForwardEnabled,
      state.settings.timerForwardPeerIds,
      state.settings.timerForwardDelaySec,
      state.settings.timerRingDurationSec,
      state.settings.timerRepeatIntervalSec,
      state.settings.qwenThinkingSeconds,
      state.settings.qwenCpuThreads,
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
      startSosEmergency,
      resetAllSpeech,
    ]
  );

  useEffect(() => {
    handleCommandRef.current = handleCommand;
  }, [handleCommand]);

  const handleStartVoice = useCallback(() => {
    recordNativeDiagnosticEvent('web.manual_voice_start_requested');
    if (!state.settings.listeningEnabled || !state.settings.micEnabled) {
      recordNativeDiagnosticEvent('web.manual_voice_blocked_by_settings');
      return;
    }
    stopSpeaking();
    const nativeReady = isNativeSpeechReady();
    // При переключении на нативный SpeechRecognizer не шлём отдельный cancel(),
    // чтобы старый асинхронный event="end" не сбрасывал только что запущенную запись.
    resetAllSpeech(!nativeReady);
    setSpeechNotice(null);

    // В Android APK используем нативный SpeechRecognizer (с системным запросом разрешения микрофона)
    if (nativeReady) {
      speechModeRef.current = state.settings.qwenOnlyMode ? 'qwen-only' : 'command';
      setIsRecognizing(true);
      if (state.settings.qwenOnlyMode) {
        speakForDevice(activeDevice, 'Я вас слушаю.', true, () => {
          const started = startNativeSpeech('command');
          recordNativeDiagnosticEvent('web.native_speech_start_result_' + started);
          if (!started) {
            speechModeRef.current = null;
            setIsRecognizing(false);
            showSpeechNotice('Не удалось запустить микрофон. Проверьте разрешение.');
            return;
          }
          clearSpeechTimeout();
          speechTimeoutRef.current = window.setTimeout(() => resetAllSpeech(true), 20000);
        });
        return;
      }
      const started = startNativeSpeech('command');
      recordNativeDiagnosticEvent('web.native_speech_start_result_' + started);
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
        if (state.settings.qwenOnlyMode) void handleQwenOnlyQueryRef.current(transcript);
        else handleCommand(transcript);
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
    state.settings.qwenOnlyMode,
    state.settings.qwenThinkingSeconds,
    resetAllSpeech,
    clearSpeechTimeout,
    showSpeechNotice,
    handleCommand,
    speakForDevice,
    activeDevice,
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

  useEffect(() => {
    startDictationRef.current = handleStartDictation;
    stopDictationRef.current = handleStopDictation;
  }, [handleStartDictation, handleStopDictation]);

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

  const handleAiChatAsk = useCallback(async (prompt: string, history: Array<{ role: 'user' | 'assistant'; content: string }>) => {
    setIsThinking(true);
    try {
      const knowledgeMatches = await findKnowledgeMatches(prompt, { limit: 5, minScore: 0.3 }).catch(() => []);
      const sharedHistory = conversationHistoryRef.current.slice(0, 8).reverse().map((entry) => ({ role: entry.role, content: entry.text }));
      const result = await generateLocalReply({
        prompt,
        assistantName: activeDevice.assistantName,
        ragContext: knowledgeMatches.map((match) => ({
          query: match.entry.query,
          answer: match.entry.answer,
          scope: match.entry.scope,
        })),
        history: sharedHistory.length ? sharedHistory : history.slice(-8),
        thinkingSeconds: state.settings.qwenThinkingSeconds ?? 35,
        cpuThreads: state.settings.qwenCpuThreads ?? 3,
        maxTokens: 240,
      });
      if (result.status === 'success') return result.text;
      if (result.status === 'not_available') return 'Локальная модель Qwen не установлена. Откройте Настройки → Локальная модель Qwen и импортируйте GGUF.';
      if (result.status === 'timeout') return 'Qwen не успела ответить. Увеличьте время обдумывания в настройках.';
      return result.message || 'Ошибка генерации ответа Qwen.';
    } finally {
      setIsThinking(false);
    }
  }, [activeDevice.assistantName, state.settings.qwenThinkingSeconds, state.settings.qwenCpuThreads]);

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

  const callCaller = activeCall
    ? activeCall.fromDeviceId === activeDevice.id
      ? activeDevice
      : state.peers.find((d) => d.id === activeCall.fromDeviceId) ?? activeDevice
    : null;
  const callCallee = activeCall
    ? activeCall.toDeviceId === activeDevice.id
      ? activeDevice
      : state.peers.find((d) => d.id === activeCall.toDeviceId) ?? activeDevice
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
            qwenOnlyMode={Boolean(state.settings.qwenOnlyMode)}
            onToggleQwenOnlyMode={(enabled) => handleUpdateSettings({ qwenOnlyMode: enabled })}
            onStartDictation={handleStartDictation}
            onStopDictation={handleStopDictation}
            onSubmitCommand={(text) => state.settings.qwenOnlyMode ? void handleQwenOnlyQueryRef.current(text) : void handleCommand(text)}
            onAckTimer={handleAckTimer}
            onForwardTimerNow={handleForwardTimerNow}
            activeSosCapture={activeSosCapture}
            onFinishSosCaptureNow={finishSosCapture}
            onSpeakText={(text) => speakForDevice(activeDevice, text)}
            onStopSpeak={stopSpeaking}
            onOpenInfo={() => setShowInfo(true)}
            onSaveKnowledge={handleSaveKnowledge}
          />
        )}

        {activeTab === 'ai-chat' && (
          <QwenChatView
            isThinking={isThinking}
            onAsk={handleAiChatAsk}
            onSpeak={(text, onEnd) => speakForDevice(activeDevice, text, true, onEnd)}
            onDictate={(onResult) => handleStartDictation(onResult)}
            onStopDictate={handleStopDictation}
            onStopSpeak={stopSpeaking}
            onSaveKnowledge={(query, answer) => handleSaveKnowledge(query, answer, 'private')}
            onConversationTurn={(role, text) => appendHistory({
              role,
              speakerName: role === 'user' ? activeDevice.ownerName.trim() || 'Вы' : activeDevice.assistantName,
              text,
              source: 'local',
            })}
          />
        )}

        {activeTab === 'chat' && (
          <ChatView
            activeDevice={activeDevice}
            peers={state.peers}
            messages={state.messages}
            wifiListening={state.settings.wifiListening}
            onToggleWifiListening={handleToggleWifiListening}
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
            onProbeManualIp={handleProbeManualIp}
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
            isScanning={isWifiScanning}
            p2pPeers={p2pPeers}
            p2pConnected={p2pConnected}
            onConnectDirectPeer={handleConnectDirectPeer}
            onDisconnectDirect={handleDisconnectDirect}
            incomingPairRequest={incomingPairRequest}
            onRespondPairRequest={handleRespondPairRequest}
            onRequestPair={handleRequestPair}
            onLeavePeer={handleLeavePeer}
            onDeleteMessages={(peerId, messageIds, forEveryone) => {
              if (messageIds.length === 0) return;
              const targetPeer = state.peers.find((p) => p.id === peerId);
              const activeTransfers = state.messages.filter(
                (m) => messageIds.includes(m.id) &&
                  (m.attachment?.transferState === 'sending' || m.attachment?.transferState === 'receiving')
              );
              activeTransfers.forEach((message) => {
                const transferId = message.attachment?.transferId || message.id;
                cancelNativeWifiFileTransfer(transferId);
                if (targetPeer?.ip && targetPeer.port && isNativeWifiAvailable()) {
                  const cancelPacket = wrapWifiPacket(
                    'file_transfer_cancel',
                    activeDevice.id,
                    activeDevice.ownerName.trim() || activeDevice.assistantName,
                    { transferId, reason: 'deleted_from_chat' }
                  );
                  sendNativeWifiPacket(targetPeer.ip, targetPeer.port, JSON.stringify(cancelPacket));
                }
              });
              const eligibleForEveryone = forEveryone
                ? state.messages
                    .filter((m) => messageIds.includes(m.id) && m.fromDeviceId === activeDevice.id)
                    .map((m) => m.id)
                : [];
              setState((prev) => ({
                ...prev,
                messages: removeMessagesByIds(prev.messages, messageIds),
              }));
              if (
                eligibleForEveryone.length > 0 &&
                targetPeer?.ip &&
                targetPeer?.port &&
                isNativeWifiAvailable()
              ) {
                const pkt = wrapWifiPacket(
                  'delete_message',
                  activeDevice.id,
                  activeDevice.ownerName.trim() || activeDevice.assistantName,
                  { messageIds: eligibleForEveryone }
                );
                sendNativeWifiPacket(targetPeer.ip, targetPeer.port, JSON.stringify(pkt));
              }
            }}
            onForwardMessages={(targetPeerId, msgs) => {
              msgs.forEach((m) => {
                const text = (m.rawText || m.spokenText || '').trim();
                if (!text) return;
                handleSendMessage(
                  targetPeerId,
                  text,
                  state.settings.politenessDefault,
                  undefined,
                  'text'
                );
              });
            }}
            scanStatusText={scanStatusText}
            openPeerId={chatOpenPeerId}
            onPeerOpened={() => setChatOpenPeerId(null)}
            onActiveThreadChange={(peerId) => {
              openChatThreadIdRef.current = peerId;
            }}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            devices={state.devices}
            peers={state.peers}
            settings={state.settings}
            onSelectActiveDevice={(deviceId) =>
              handleUpdateSettings({ activeDeviceId: deviceId })
            }
            onUpdateDevice={handleUpdateDevice}
            onUpdateSettings={handleUpdateSettings}
            onOpenChatTab={() => setActiveTab('chat')}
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
      {activeCall && callCaller && callCallee && (
        <CallOverlay
          call={activeCall}
          caller={callCaller}
          callee={callCallee}
          localStream={localStream}
          remoteStream={remoteStream}
          remoteVideoFrame={remoteVideoFrame}
          connectionState={rtcConnectionState}
          nativeAudioConnected={nativeAudioConnected}
          mediaError={callMediaError}
          onAccept={handleAcceptCall}
          onDecline={handleDeclineCall}
          onEnd={handleEndCall}
          onToggleMic={() =>
            setActiveCall((p) => {
              if (!p) return null;
              const nextMuted = !p.micMuted;
              rtcSessionRef.current?.setMicMuted(nextMuted);
              setNativeCallMicMuted(nextMuted);
              return { ...p, micMuted: nextMuted };
            })
          }
          onToggleSpeakerMute={() =>
            setActiveCall((p) => {
              if (!p) return null;
              const nextMuted = !p.speakerMuted;
              setNativeCallSpeakerMuted(nextMuted);
              return { ...p, speakerMuted: nextMuted };
            })
          }
          onToggleAudioOutput={() =>
            setActiveCall((p) => {
              if (!p) return null;
              const nextOutput = p.audioOutput === 'earpiece' ? 'speaker' : 'earpiece';
              setNativeCallSpeakerphone(nextOutput === 'speaker');
              return { ...p, audioOutput: nextOutput };
            })
          }
          onToggleCameraFacing={() =>
            setActiveCall((p) => {
              if (!p) return null;
              const nextFacing = p.cameraFacing === 'user' ? 'environment' : 'user';
              if (videoRelayRef.current) {
                void videoRelayRef.current.switchFacing(nextFacing);
              } else {
                void rtcSessionRef.current?.switchCameraFacing(nextFacing);
              }
              return { ...p, cameraFacing: nextFacing };
            })
          }
          onToggleVideo={() =>
            setActiveCall((p) => {
              if (!p) return null;
              const nextVideo = !p.videoEnabled;
              if (isNativeVideoCallAvailable()) {
                if (nextVideo) {
                  if (!videoRelayRef.current) {
                    const relay = new WifiVideoRelay({
                      onFrame: (b64) => sendNativeVideoFrame(b64),
                      onLocalStream: (stream) => setLocalStream(stream),
                      onError: (msg) => setCallMediaError(msg),
                    });
                    videoRelayRef.current = relay;
                    relay.setSendingEnabled(nativeVideoConnectedRef.current);
                    void relay.start(p.cameraFacing);
                  } else {
                    videoRelayRef.current.setSendingEnabled(nativeVideoConnectedRef.current);
                    void videoRelayRef.current.start(p.cameraFacing);
                  }
                  const peerId =
                    p.fromDeviceId === activeDevice.id ? p.toDeviceId : p.fromDeviceId;
                  const peer = peersRef.current.find((d) => d.id === peerId);
                  if (peer?.ip && peer?.port && !nativeVideoConnectedRef.current) {
                    startNativeVideoCall(peer.ip, peer.port, p.id, activeDevice.id);
                  }
                } else {
                  videoRelayRef.current?.stop();
                  videoRelayRef.current = null;
                  setLocalStream(null);
                }
              } else {
                void rtcSessionRef.current?.setVideoEnabled(nextVideo, p.cameraFacing);
              }
              return { ...p, videoEnabled: nextVideo };
            })
          }
          onRetryConnection={() => {
            const callNow = activeCallRef.current;
            if (!callNow) return;
            setCallMediaError(null);
            nativeAudioRetryCountRef.current = 0;
            nativeVideoRetryCountRef.current = 0;
            rtcConnectionStateRef.current = 'connecting';
            setRtcConnectionState('connecting');
            const peerId =
              callNow.fromDeviceId === activeDevice.id
                ? callNow.toDeviceId
                : callNow.fromDeviceId;
            const peer = peersRef.current.find((d) => d.id === peerId);
            if (isNativeAudioCallAvailable()) {
              if (peer?.ip && peer?.port) {
                startNativeAudioCall(
                  peer.ip,
                  peer.port,
                  callNow.id,
                  activeDevice.id,
                  callNow.audioOutput !== 'earpiece'
                );
                if (callNow.videoEnabled && isNativeVideoCallAvailable()) {
                  startNativeVideoCall(peer.ip, peer.port, callNow.id, activeDevice.id);
                }
              }
            } else if (rtcSessionRef.current) {
              void rtcSessionRef.current.restartIce(
                callNow.videoEnabled,
                callNow.cameraFacing
              );
            }
          }}
          inPipMode={inPipMode}
        />
      )}
    </div>
  );
}

export default App;
