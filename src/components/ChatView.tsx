import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCheck,
  ChevronLeft,
  Copy,
  Download,
  FileText,
  Forward,
  Home,
  Loader2,
  LogOut,
  Mic,
  MoreVertical,
  Paperclip,
  Phone,
  Play,
  PlugZap,
  Radio,
  Search,
  Send,
  Square,
  Trash2,
  Video,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CallType,
  ChatMessage,
  DeviceProfile,
  MediaAttachment,
  PolitenessLevel,
} from '../types';
import { formatBytes, formatDuration, formatTimeShort } from '../utils/storage';
import { ALEX_WIFI_DEFAULT_PORT, ALEX_WIFI_FALLBACK_PORT, buildBrowserCheckUrl } from '../utils/wifiProtocol';
import {
  PAIR_REQUEST_RETRY_MS,
  buildCopyTextForMessages,
  canDeleteMessagesForEveryone,
  formatChatPeerTitle,
  partitionChatPeers,
} from '../utils/wifiPairing';
import { setNativeMediaActive, type WifiP2pPeerInfo } from '../utils/nativeWifi';
import { RobotMascot } from './RobotMascot';
import { ToggleSwitch } from './ToggleSwitch';

interface ChatViewProps {
  activeDevice: DeviceProfile;
  peers: DeviceProfile[];
  messages: ChatMessage[];
  wifiListening: boolean;
  onToggleWifiListening?: () => void;
  politenessDefault: PolitenessLevel;
  onScanWifi: () => void;
  onAddDemoPeer: () => void;
  onTogglePeerAllowed: (peerId: string) => void;
  onChangePoliteness: (level: PolitenessLevel) => void;
  onSendMessage: (
    toDeviceId: string,
    rawText: string,
    politeness: PolitenessLevel,
    attachment?: MediaAttachment,
    explicitKind?: ChatMessage['kind'],
    rawBlob?: Blob
  ) => void;
  onStartCall: (toDeviceId: string, type: CallType) => void;
  onSpeakAsDevice: (deviceId: string, text: string) => void;
  onConnectManualIp?: (ip: string, port: number) => void;
  onProbeManualIp?: (ip: string, port: number) => void;
  onShareLibrary?: (peerId: string) => Promise<void>;
  onAcceptLibraryShare?: (messageId: string) => Promise<void>;
  onPickAndSendNativeFile?: (peerId: string) => void;
  onOpenReceivedFile?: (localPath: string, mimeType: string) => void;
  localAddress?: { ip: string; port: number } | null;
  isNativeWifi?: boolean;
  isNativeFileStream?: boolean;
  isScanning?: boolean;
  p2pPeers?: WifiP2pPeerInfo[];
  p2pConnected?: boolean;
  onConnectDirectPeer?: (deviceAddress: string) => void;
  onDisconnectDirect?: () => void;
  incomingPairRequest?: {
    deviceId: string;
    assistantName: string;
    ownerName: string;
    ip: string;
    port: number;
    connectionKind: 'lan' | 'wifi_direct';
  } | null;
  onRespondPairRequest?: (accepted: boolean) => void;
  onRequestPair?: (peerId: string) => void;
  onLeavePeer?: (peerId: string) => void;
  onDeleteMessages?: (peerId: string, messageIds: string[], forEveryone: boolean) => void;
  onForwardMessages?: (targetPeerId: string, messages: ChatMessage[]) => void;
  scanStatusText: string | null;
  openPeerId?: string | null;
  onPeerOpened?: () => void;
  onActiveThreadChange?: (peerId: string | null) => void;
}

const POLITENESS_OPTIONS: { id: PolitenessLevel; label: string }[] = [
  { id: 'short', label: 'Коротко' },
  { id: 'polite', label: 'Вежливо' },
  { id: 'formal', label: 'Официально' },
];

const MAX_VOICE_SECONDS = 60;
const VOICE_START_DELAY_MS = 280;
const MIN_VOICE_HOLD_MS = 850;
const LONG_PRESS_SELECT_MS = 420;

function pickSupportedAudioMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  return candidates.find((mime) => MediaRecorder.isTypeSupported(mime)) ?? '';
}

export function ChatView({
  activeDevice,
  peers,
  messages,
  wifiListening,
  onToggleWifiListening,
  politenessDefault,
  onScanWifi,
  onAddDemoPeer,
  onTogglePeerAllowed,
  onChangePoliteness,
  onSendMessage,
  onStartCall,
  onSpeakAsDevice,
  onConnectManualIp,
  onProbeManualIp,
  onShareLibrary,
  onAcceptLibraryShare,
  onPickAndSendNativeFile,
  onOpenReceivedFile,
  localAddress = null,
  isNativeWifi = false,
  isNativeFileStream = false,
  isScanning = false,
  p2pPeers = [],
  p2pConnected = false,
  onConnectDirectPeer,
  onDisconnectDirect,
  incomingPairRequest = null,
  onRespondPairRequest,
  onRequestPair,
  onLeavePeer,
  onDeleteMessages,
  onForwardMessages,
  scanStatusText,
  openPeerId = null,
  onPeerOpened,
  onActiveThreadChange,
}: ChatViewProps) {
  const [selectedPeerId, setSelectedPeerId] = useState<string>(peers[0]?.id ?? '');
  const [mobileShowThread, setMobileShowThread] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [leaveConfirmPeer, setLeaveConfirmPeer] = useState<DeviceProfile | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualIp, setManualIp] = useState('');
  const [manualPort, setManualPort] = useState(String(ALEX_WIFI_DEFAULT_PORT));
  const [sharingLib, setSharingLib] = useState(false);
  const [acceptingLibId, setAcceptingLibId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const [selectedMessageIds, setSelectedMessageIds] = useState<Set<string>>(() => new Set());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [forwardDialogOpen, setForwardDialogOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const voiceStartDelayRef = useRef<number | null>(null);
  const voiceNoticeTimerRef = useRef<number | null>(null);
  const voiceStartedAtRef = useRef<number>(0);
  const isHoldingRef = useRef<boolean>(false);
  const discardOnStopRef = useRef<boolean>(false);
  const activePointerIdRef = useRef<number | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const createdObjectUrlsRef = useRef<Set<string>>(new Set());
  const audioCacheRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastPlayTapRef = useRef<{ id: string; at: number }>({ id: '', at: 0 });
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number; triggered: boolean } | null>(null);
  const suppressClickMsgRef = useRef<string | null>(null);

  const showVoiceNotice = useCallback((text: string) => {
    setVoiceNotice(text);
    if (voiceNoticeTimerRef.current !== null) {
      window.clearTimeout(voiceNoticeTimerRef.current);
    }
    voiceNoticeTimerRef.current = window.setTimeout(() => {
      setVoiceNotice(null);
      voiceNoticeTimerRef.current = null;
    }, 3500);
  }, []);

  const preloadAudio = useCallback((url: string): HTMLAudioElement => {
    const cached = audioCacheRef.current.get(url);
    if (cached) return cached;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.src = url;
    audio.load();
    audioCacheRef.current.set(url, audio);
    return audio;
  }, []);

  useEffect(() => {
    const urls = createdObjectUrlsRef.current;
    const audioCache = audioCacheRef.current;
    return () => {
      isHoldingRef.current = false;
      discardOnStopRef.current = true;
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
      if (voiceStartDelayRef.current !== null) {
        window.clearTimeout(voiceStartDelayRef.current);
        voiceStartDelayRef.current = null;
      }
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (voiceNoticeTimerRef.current !== null) {
        window.clearTimeout(voiceNoticeTimerRef.current);
        voiceNoticeTimerRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // уже остановлен
        }
      }
      if (activeAudioRef.current) {
        activeAudioRef.current.pause();
        activeAudioRef.current = null;
      }
      audioCache.forEach((audio) => {
        audio.pause();
        audio.src = '';
      });
      audioCache.clear();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
      setNativeMediaActive(false);
    };
  }, []);

  useEffect(() => {
    setSelectedMessageIds(new Set());
    setDeleteDialogOpen(false);
    setForwardDialogOpen(false);
  }, [selectedPeerId]);

  useEffect(() => {
    if (selectedMessageIds.size === 0) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSelectedMessageIds(new Set());
        setDeleteDialogOpen(false);
        setForwardDialogOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedMessageIds.size]);

  useEffect(() => {
    if (!openPeerId) return;
    const peer = peers.find((item) => item.id === openPeerId);
    if (!peer?.allowed || peer.pairStatus !== 'paired') return;
    setSelectedPeerId(peer.id);
    setMobileShowThread(true);
    onPeerOpened?.();
  }, [openPeerId, peers, onPeerOpened]);

  const selectedPeer = peers.find((d) => d.id === selectedPeerId) ?? peers[0];

  const filteredPeers = peers.filter((peer) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      peer.assistantName.toLowerCase().includes(q) ||
      peer.ownerName.toLowerCase().includes(q)
    );
  });

  const { discoveredPeers, pairedPeers } = partitionChatPeers(filteredPeers);
  const [retryUnlockedIds, setRetryUnlockedIds] = useState<Record<string, boolean>>({});
  const pendingSinceRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const pendingIds = discoveredPeers
      .filter((p) => p.pairStatus === 'pending_out')
      .map((p) => p.id);
    const activeSet = new Set(pendingIds);
    for (const id of Array.from(pendingSinceRef.current.keys())) {
      if (!activeSet.has(id)) {
        pendingSinceRef.current.delete(id);
      }
    }
    const timers: number[] = [];
    for (const id of pendingIds) {
      if (!pendingSinceRef.current.has(id)) {
        pendingSinceRef.current.set(id, Date.now());
        setRetryUnlockedIds((prev) => ({ ...prev, [id]: false }));
      }
      const elapsed = Date.now() - (pendingSinceRef.current.get(id) ?? Date.now());
      const remaining = Math.max(0, PAIR_REQUEST_RETRY_MS - elapsed);
      const t = window.setTimeout(() => {
        setRetryUnlockedIds((prev) => ({ ...prev, [id]: true }));
      }, remaining);
      timers.push(t);
    }
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [discoveredPeers]);

  const threadMessages = selectedPeer
    ? messages
        .filter(
          (m) =>
            (m.fromDeviceId === activeDevice.id && m.toDeviceId === selectedPeer.id) ||
            (m.fromDeviceId === selectedPeer.id && m.toDeviceId === activeDevice.id)
        )
        .sort((a, b) => a.timestamp - b.timestamp)
    : [];

  useEffect(() => {
    threadMessages.forEach((msg) => {
      if (msg.kind === 'voice_note' && msg.attachment?.url) {
        preloadAudio(msg.attachment.url);
      }
    });
  }, [threadMessages, preloadAudio]);

  useEffect(() => {
    if (!onActiveThreadChange) return;
    const isThreadVisible =
      Boolean(selectedPeer?.id) &&
      (mobileShowThread || (typeof window !== 'undefined' && window.innerWidth >= 1024));
    onActiveThreadChange(isThreadVisible ? (selectedPeer?.id ?? null) : null);
    return () => {
      onActiveThreadChange(null);
    };
  }, [onActiveThreadChange, selectedPeer?.id, mobileShowThread]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [selectedPeer?.id, threadMessages.length, mobileShowThread]);

  const handleOpenPeer = (peerId: string) => {
    setSelectedPeerId(peerId);
    setMobileShowThread(true);
    setMenuOpen(false);
  };

  const handleSendText = (e: FormEvent) => {
    e.preventDefault();
    if (!selectedPeer || !draft.trim() || !selectedPeer.allowed) return;
    onSendMessage(selectedPeer.id, draft.trim(), politenessDefault);
    setDraft('');
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedPeer) return;
    // Ограничений на размер файла нет: на Android APK файлы передаются потоком 64 КБ напрямую с диска.
    const url = URL.createObjectURL(file);
    createdObjectUrlsRef.current.add(url);
    const kind: ChatMessage['kind'] = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : file.type.startsWith('audio/')
          ? 'audio'
          : 'file';
    const label =
      kind === 'image'
        ? `Фото: ${file.name}`
        : kind === 'video'
          ? `Видео: ${file.name}`
          : kind === 'audio'
            ? `Аудио: ${file.name}`
            : `Файл: ${file.name}`;

    onSendMessage(
      selectedPeer.id,
      label,
      politenessDefault,
      {
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        url,
        sizeBytes: file.size,
      },
      kind,
      file
    );
    e.target.value = '';
  };

  const stopVoiceNote = useCallback(
    (discard = false) => {
      isHoldingRef.current = false;
      activePointerIdRef.current = null;

      if (voiceStartDelayRef.current !== null) {
        window.clearTimeout(voiceStartDelayRef.current);
        voiceStartDelayRef.current = null;
      }

      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }

      const elapsedMs =
        voiceStartedAtRef.current > 0 ? Date.now() - voiceStartedAtRef.current : 0;
      const shouldDiscard =
        discard || voiceStartedAtRef.current === 0 || (elapsedMs > 0 && elapsedMs < MIN_VOICE_HOLD_MS);
      discardOnStopRef.current = shouldDiscard;

      setIsRecordingVoice(false);
      setVoiceSeconds(0);

      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          setNativeMediaActive(false);
        }
        if (shouldDiscard && !discard) {
          showVoiceNotice('Удерживайте микрофон дольше (минимум 1 сек), чтобы записать голосовое.');
        }
        return;
      }

      setNativeMediaActive(false);
      if (shouldDiscard && !discard) {
        showVoiceNotice('Удерживайте микрофон дольше (минимум 1 сек), чтобы записать голосовое.');
      }
    },
    [showVoiceNotice]
  );

  const startVoiceNote = useCallback(async () => {
    if (!selectedPeer || !selectedPeer.allowed) return;
    if (isRecordingVoice || mediaRecorderRef.current) return;

    // Если сейчас играет голосовое — остановим перед новой записью.
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
      setPlayingMessageId(null);
    }

    const peerId = selectedPeer.id;
    setVoiceNotice(null);
    discardOnStopRef.current = false;
    setIsRecordingVoice(true);
    setVoiceSeconds(0);
    voiceStartedAtRef.current = Date.now();
    audioChunksRef.current = [];

    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
    }
    recordTimerRef.current = window.setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - voiceStartedAtRef.current) / 1000);
      setVoiceSeconds(Math.min(MAX_VOICE_SECONDS, elapsedSec));
      if (elapsedSec >= MAX_VOICE_SECONDS) {
        stopVoiceNote(false);
      }
    }, 250);

    try {
      setNativeMediaActive(true);
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Запись недоступна');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // Пользователь мог отпустить кнопку, пока открывался микрофон.
      if (!isHoldingRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        setNativeMediaActive(false);
        if (recordTimerRef.current !== null) {
          window.clearInterval(recordTimerRef.current);
          recordTimerRef.current = null;
        }
        setIsRecordingVoice(false);
        setVoiceSeconds(0);
        return;
      }

      const preferredMime = pickSupportedAudioMime();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        setNativeMediaActive(false);
        const elapsedSec = Math.min(
          MAX_VOICE_SECONDS,
          Math.max(1, Math.round((Date.now() - voiceStartedAtRef.current) / 1000))
        );
        if (discardOnStopRef.current) {
          audioChunksRef.current = [];
          return;
        }
        const mimeType = recorder.mimeType || preferredMime || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        audioChunksRef.current = [];
        if (blob.size === 0) {
          showVoiceNotice('Не удалось сохранить запись — проверьте доступ к микрофону.');
          return;
        }
        const url = URL.createObjectURL(blob);
        createdObjectUrlsRef.current.add(url);
        // Предзагружаем сразу, чтобы при нажатии Play звук стартовал мгновенно.
        preloadAudio(url);
        onSendMessage(
          peerId,
          'Голосовое сообщение',
          politenessDefault,
          {
            name: 'Голосовое сообщение',
            mimeType,
            url,
            sizeBytes: blob.size,
            durationSec: elapsedSec,
          },
          'voice_note',
          blob
        );
      };

      voiceStartedAtRef.current = Date.now();
      recorder.start(250);
      mediaRecorderRef.current = recorder;
    } catch {
      setNativeMediaActive(false);
      mediaRecorderRef.current = null;
      isHoldingRef.current = false;
      activePointerIdRef.current = null;
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
      setIsRecordingVoice(false);
      setVoiceSeconds(0);
      showVoiceNotice('Нет доступа к микрофону для записи голосового.');
    }
  }, [
    selectedPeer,
    isRecordingVoice,
    onSendMessage,
    politenessDefault,
    preloadAudio,
    showVoiceNotice,
    stopVoiceNote,
  ]);

  const handleVoicePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!selectedPeer || !selectedPeer.allowed) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    isHoldingRef.current = true;
    voiceStartedAtRef.current = 0;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // старые браузеры могут не поддерживать pointer capture
    }
    if (voiceStartDelayRef.current !== null) {
      window.clearTimeout(voiceStartDelayRef.current);
    }
    // Небольшая пауза защищает от случайных коротких касаний.
    voiceStartDelayRef.current = window.setTimeout(() => {
      voiceStartDelayRef.current = null;
      if (isHoldingRef.current) {
        void startVoiceNote();
      }
    }, VOICE_START_DELAY_MS);
  };

  const handleVoicePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!isHoldingRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // игнорируем
    }
    stopVoiceNote(false);
  };

  const handleVoicePointerCancel = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!isHoldingRef.current) return;
    if (activePointerIdRef.current !== null && e.pointerId !== activePointerIdRef.current) {
      return;
    }
    stopVoiceNote(true);
  };

  const selectedMessagesList = threadMessages.filter((m) => selectedMessageIds.has(m.id));
  const selectionMode = selectedMessageIds.size > 0;
  const canDeleteSelectedForEveryone = canDeleteMessagesForEveryone(
    selectedMessagesList,
    activeDevice.id
  );
  const forwardTargets = pairedPeers.filter((p) => p.allowed && p.id !== selectedPeer?.id);

  const toggleMessageSelected = (msgId: string) => {
    setSelectedMessageIds((prev) => {
      const next = new Set(prev);
      if (next.has(msgId)) next.delete(msgId);
      else next.add(msgId);
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedMessageIds(new Set());
    setDeleteDialogOpen(false);
    setForwardDialogOpen(false);
  };

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  };

  const handleMsgPointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    msg: ChatMessage
  ) => {
    if (msg.kind === 'call_event') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (selectionMode) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, audio, video, input')) return;
    cancelLongPress();
    longPressStartRef.current = { x: e.clientX, y: e.clientY, triggered: false };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTimerRef.current = null;
      if (longPressStartRef.current) {
        longPressStartRef.current.triggered = true;
      }
      suppressClickMsgRef.current = msg.id;
      try {
        navigator.vibrate?.(15);
      } catch {
        // вибрация необязательна
      }
      setSelectedMessageIds(new Set([msg.id]));
    }, LONG_PRESS_SELECT_MS);
  };

  const handleMsgPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const start = longPressStartRef.current;
    if (!start || start.triggered) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) {
      cancelLongPress();
    }
  };

  const handleCopySelected = async () => {
    const text = buildCopyTextForMessages(selectedMessagesList);
    if (!text) {
      showVoiceNotice('Нет текста для копирования.');
      return;
    }
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showVoiceNotice(
        selectedMessagesList.length > 1
          ? `Скопировано сообщений: ${selectedMessagesList.length}`
          : 'Сообщение скопировано'
      );
      clearSelection();
    } catch {
      showVoiceNotice('Не удалось скопировать текст.');
    }
  };

  const playVoiceNote = (msg: ChatMessage) => {
    const now = Date.now();
    // Защита от двойного срабатывания одного касания (touch + synthetic click)
    if (
      lastPlayTapRef.current.id === msg.id &&
      now - lastPlayTapRef.current.at < 450
    ) {
      return;
    }
    lastPlayTapRef.current = { id: msg.id, at: now };

    if (playingMessageId === msg.id && activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
      setPlayingMessageId(null);
      return;
    }

    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
      setPlayingMessageId(null);
    }

    if (msg.attachment?.url) {
      const audio = preloadAudio(msg.attachment.url);
      audio.onended = () => {
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
          setPlayingMessageId(null);
        }
      };
      audio.onerror = () => {
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
          setPlayingMessageId(null);
        }
        showVoiceNotice('Не удалось воспроизвести голосовую запись.');
      };
      audio.currentTime = 0;
      activeAudioRef.current = audio;
      setPlayingMessageId(msg.id);
      void audio.play().catch(() => {
        if (activeAudioRef.current === audio) {
          activeAudioRef.current = null;
          setPlayingMessageId(null);
        }
        showVoiceNotice('Не удалось воспроизвести голосовую запись.');
      });
      return;
    }

    if (msg.spokenText && msg.spokenText.trim() !== 'Голосовое сообщение') {
      onSpeakAsDevice(msg.fromDeviceId, msg.spokenText);
      return;
    }

    showVoiceNotice('Аудиозапись недоступна — запишите сообщение заново.');
  };

  return (
    <div className="mx-auto flex h-[calc(100dvh-72px)] max-w-6xl flex-col lg:grid lg:h-[calc(100dvh-112px)] lg:grid-cols-12 lg:gap-4 lg:py-4">
      {/* Левая колонка: поиск в Wi-Fi и список найденных устройств */}
      <section
        className={`flex h-full flex-col overflow-hidden bg-white lg:col-span-4 lg:rounded-[1.75rem] lg:border lg:border-[#DCEBFF] lg:shadow-[0_10px_32px_rgba(14,96,204,0.07)] ${
          mobileShowThread ? 'hidden lg:flex' : 'flex'
        }`}
      >
        <header className="flex items-center justify-between gap-2 border-b border-[#EAF2FD] px-4 py-3.5 sm:px-5">
          <h1 className="text-xl font-bold text-[#0B2242]">Чат</h1>
          <div className="flex items-center gap-1.5">
            {onToggleWifiListening && (
              <div className="flex items-center gap-1.5 rounded-full bg-[#F5F9FF] py-0.5 pl-2 pr-0.5">
                {wifiListening ? (
                  <Wifi className="h-4 w-4 shrink-0 text-[#1DA955]" />
                ) : (
                  <WifiOff className="h-4 w-4 shrink-0 text-[#8B9BB0]" />
                )}
                <ToggleSwitch
                  size="sm"
                  checked={wifiListening}
                  ariaLabel={wifiListening ? 'Выключить Wi-Fi приём' : 'Включить Wi-Fi приём'}
                  title={
                    wifiListening
                      ? 'Wi-Fi приём включён'
                      : 'Wi-Fi приём выключен'
                  }
                  onChange={(next) => {
                    if (next !== wifiListening) onToggleWifiListening();
                  }}
                />
              </div>
            )}
            <button
              type="button"
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="Поиск"
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[#0E7BFF] hover:bg-[#EAF3FF]"
            >
              <Search className="h-5 w-5" />
            </button>
          </div>
        </header>

        {searchOpen && (
          <div className="px-4 pt-3">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Найти устройство…"
              className="min-h-[42px] w-full rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-3.5 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none"
            />
          </div>
        )}

        {/* Кнопка поиска (Wi-Fi Direct как Bluetooth + домашний Wi-Fi) + ручное подключение по IP */}
        <div className="space-y-2 p-4">
          <button
            type="button"
            onClick={onScanWifi}
            className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white shadow-[0_6px_18px_rgba(14,123,255,0.28)] transition-colors hover:bg-[#0066E6]"
          >
            {isScanning ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Radio className="h-5 w-5" />
            )}
            {isScanning ? 'Ищу помощника рядом…' : 'Найти помощника рядом'}
          </button>

          {p2pConnected && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#99D6B5] bg-[#EFFAF4] px-3 py-2 text-xs text-[#0B5D35]">
              <span className="font-semibold">Канал Wi-Fi Direct активен · сопряжение отдельно</span>
              {onDisconnectDirect && (
                <button
                  type="button"
                  onClick={onDisconnectDirect}
                  className="shrink-0 font-semibold underline"
                >
                  Отключить
                </button>
              )}
            </div>
          )}

          {p2pPeers.length > 0 && onConnectDirectPeer && (
            <div className="space-y-1.5 rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] p-2.5">
              <p className="px-1 text-[11px] font-bold text-[#31527A]">
                Найдены рядом без роутера (Wi-Fi Direct)
              </p>
              {p2pPeers.map((dev) => (
                <div
                  key={dev.deviceAddress}
                  className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-bold text-[#0B2242]">
                      {dev.deviceName}
                    </p>
                    <p className="font-mono text-[10px] text-[#6B85A6]">
                      {dev.status === 0
                        ? 'Подключено'
                        : dev.status === 1
                          ? 'Ожидает ответа…'
                          : 'Готов к подключению'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={dev.status === 0}
                    onClick={() => onConnectDirectPeer(dev.deviceAddress)}
                    className="min-h-[34px] shrink-0 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-45"
                  >
                    {dev.status === 0 ? 'В сети' : 'Подключиться'}
                  </button>
                </div>
              ))}
            </div>
          )}

          {localAddress && (
            <p className="rounded-xl bg-[#F5F9FF] px-3 py-1.5 text-center font-mono text-[11px] font-medium text-[#31527A] tabular-nums">
              Ваш адрес: {localAddress.ip}:{localAddress.port}
            </p>
          )}

          {onConnectManualIp && (
            <div>
              <button
                type="button"
                onClick={() => setManualOpen((v) => !v)}
                className="flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-3 text-xs font-semibold text-[#31527A] hover:bg-[#EAF3FF]"
              >
                <PlugZap className="h-3.5 w-3.5 text-[#0E7BFF]" />
                {manualOpen ? 'Скрыть подключение по IP' : 'Запасной вход по IP'}
              </button>
              {manualOpen && (
                <div className="mt-2 space-y-2 rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] p-3">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={manualIp}
                      onChange={(e) => setManualIp(e.target.value)}
                      placeholder={
                        localAddress?.ip
                          ? `${localAddress.ip.split('.').slice(0, 3).join('.')}.100`
                          : '192.168.0.100'
                      }
                      aria-label="IP-адрес второго телефона"
                      className="min-w-0 flex-1 rounded-xl border border-[#C9E0FF] bg-white px-2.5 py-2 font-mono text-xs text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                    />
                    <input
                      type="number"
                      value={manualPort}
                      onChange={(e) => setManualPort(e.target.value)}
                      placeholder={String(ALEX_WIFI_DEFAULT_PORT)}
                      aria-label="Порт второго телефона"
                      className="w-20 rounded-xl border border-[#C9E0FF] bg-white px-2 py-2 font-mono text-xs text-[#0B2242] focus:border-[#0E7BFF] focus:outline-none"
                    />
                  </div>
                  <p className="text-[11px] leading-snug text-[#6B85A6]">
                    Основной порт <strong>{ALEX_WIFI_DEFAULT_PORT}</strong> (резервный{' '}
                    <strong>{ALEX_WIFI_FALLBACK_PORT}</strong>). Чтобы проверить роутер как FTP,
                    откройте в Chrome на втором телефоне:{' '}
                    <span className="font-mono font-semibold text-[#31527A]">
                      {buildBrowserCheckUrl(
                        manualIp.trim() || localAddress?.ip || '192.168.0.102',
                        Number(manualPort) || ALEX_WIFI_DEFAULT_PORT
                      )}
                    </span>
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={!manualIp.trim()}
                      onClick={() => {
                        const portNum = Number(manualPort) || ALEX_WIFI_DEFAULT_PORT;
                        onConnectManualIp(manualIp.trim(), portNum);
                      }}
                      className="min-h-[38px] flex-1 rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-45"
                    >
                      Подключиться
                    </button>
                    {onProbeManualIp && (
                      <button
                        type="button"
                        disabled={!manualIp.trim()}
                        onClick={() => {
                          const portNum = Number(manualPort) || ALEX_WIFI_DEFAULT_PORT;
                          onProbeManualIp(manualIp.trim(), portNum);
                        }}
                        className="min-h-[38px] shrink-0 rounded-xl border border-[#C9E0FF] bg-white px-3 text-xs font-semibold text-[#31527A] hover:bg-[#EAF3FF] disabled:opacity-45"
                      >
                        Проверить связь
                      </button>
                    )}
                  </div>
                  {!isNativeWifi && (
                    <p className="text-[11px] text-[#6B85A6]">
                      Прямое соединение по IP и Wi-Fi Direct работают в Android APK на двух телефонах.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {scanStatusText && (
            <p className="rounded-xl bg-[#F5F9FF] px-3 py-2 text-xs leading-relaxed text-[#31527A]">
              {scanStatusText}
            </p>
          )}
        </div>

        {/* Раздельные секции по макету: «Найден помощник» и «Собеседники (N)» */}
        <div className="flex-1 space-y-4 overflow-y-auto px-4 pb-4">
          {discoveredPeers.length === 0 && pairedPeers.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] px-5 py-10 text-center">
              {wifiListening ? (
                <Wifi className="h-9 w-9 text-[#8AB7F5]" />
              ) : (
                <WifiOff className="h-9 w-9 text-[#9AB0C9]" />
              )}
              <p className="mt-3 text-base font-bold text-[#0B2242]">
                {wifiListening ? 'Помощники не найдены' : 'Приём по Wi-Fi выключен'}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
                {wifiListening
                  ? 'Нажмите «Найти помощника рядом» для поиска телефонов.'
                  : 'Нажмите значок Wi-Fi вверху, чтобы включить приём.'}
              </p>
              {!isNativeWifi && (
                <button
                  type="button"
                  onClick={onAddDemoPeer}
                  className="mt-4 min-h-[40px] rounded-xl border border-[#C9E0FF] bg-white px-4 text-xs font-semibold text-[#0E7BFF] hover:bg-[#EAF3FF]"
                >
                  Открыть тестовый чат для проверки
                </button>
              )}
            </div>
          ) : (
            <>
              {discoveredPeers.length > 0 && (
                <div className="space-y-2">
                  <p className="px-1 text-xs font-semibold text-[#4A6B94]">
                    {discoveredPeers.length === 1 && discoveredPeers[0].ip
                      ? `Найден помощник: ${discoveredPeers[0].assistantName} (${discoveredPeers[0].ip})`
                      : `Найденные помощники (${discoveredPeers.length})`}
                  </p>
                  {discoveredPeers.map((peer) => {
                    const isPending = peer.pairStatus === 'pending_out';
                    const canRetry = !isPending || Boolean(retryUnlockedIds[peer.id]);
                    return (
                      <div
                        key={peer.id}
                        className="flex items-center gap-3 rounded-2xl border border-[#DCEBFF] bg-white p-3 shadow-[0_4px_14px_rgba(14,96,204,0.06)]"
                      >
                        <button
                          type="button"
                          disabled={!canRetry}
                          onClick={() => onRequestPair?.(peer.id)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left disabled:cursor-wait"
                        >
                          <RobotMascot size="sm" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-bold text-[#0B2242]">
                              {peer.assistantName}
                              {peer.ip ? ` (${peer.ip})` : ''}
                            </p>
                            <p className="mt-0.5 truncate text-xs text-[#6B85A6]">
                              {isPending && !canRetry
                                ? 'Ожидает ответа…'
                                : isPending && canRetry
                                  ? 'Нет ответа — нажмите для повтора'
                                  : 'Запросить подключение?'}
                            </p>
                          </div>
                        </button>
                        <button
                          type="button"
                          disabled={!canRetry}
                          onClick={() => onRequestPair?.(peer.id)}
                          className="min-h-[36px] shrink-0 rounded-xl bg-[#0E7BFF] px-3.5 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-50"
                        >
                          {isPending && !canRetry
                            ? 'Ожидание'
                            : isPending && canRetry
                              ? 'Повторить'
                              : 'Запросить'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {pairedPeers.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <p className="text-xs font-semibold text-[#4A6B94]">
                      Собеседники ({pairedPeers.length})
                    </p>
                  </div>
                  {pairedPeers.map((peer) => {
                    const isSelected = selectedPeer?.id === peer.id;
                    const peerMsgs = messages
                      .filter(
                        (m) =>
                          (m.fromDeviceId === activeDevice.id && m.toDeviceId === peer.id) ||
                          (m.fromDeviceId === peer.id && m.toDeviceId === activeDevice.id)
                      )
                      .sort((a, b) => b.timestamp - a.timestamp);
                    const lastMsg = peerMsgs[0];

                    return (
                      <div
                        key={peer.id}
                        className={`flex items-center gap-3 rounded-2xl p-3 transition-colors ${
                          isSelected
                            ? 'bg-[#E1EFFF]'
                            : 'bg-[#EEF5FF] hover:bg-[#E4F0FF]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleOpenPeer(peer.id)}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          {peer.avatarKind === 'robot' ? (
                            <RobotMascot size="sm" />
                          ) : (
                            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#D8E9FF] text-[#0E7BFF]">
                              <Home className="h-5 w-5" />
                            </span>
                          )}

                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline justify-between gap-2">
                              <p className="truncate text-base font-bold text-[#0B2242]">
                                {formatChatPeerTitle(peer)}
                              </p>
                              {lastMsg && (
                                <span className="shrink-0 font-mono text-xs text-[#4A6B94] tabular-nums">
                                  {formatTimeShort(lastMsg.timestamp)}
                                </span>
                              )}
                            </div>
                            {peer.allowed ? (
                              <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[#1D8F4B]">
                                <span
                                  className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                                    peer.online ? 'bg-[#1DA955]' : 'bg-[#6BA3EB]'
                                  }`}
                                />
                                <span className="truncate font-medium">
                                  {peer.online ? 'Подключен' : 'Готов к связи'}
                                  {lastMsg ? ` · ${lastMsg.rawText || lastMsg.spokenText}` : ''}
                                </span>
                              </p>
                            ) : (
                              <p className="mt-0.5 truncate text-xs text-[#6B85A6]">
                                Отключён
                              </p>
                            )}
                            {peer.isNativePeer && peer.ip && (
                              <p className="mt-0.5 truncate font-mono text-[10px] text-[#7890AE]">
                                {peer.ip}:{peer.port}
                              </p>
                            )}
                          </div>
                        </button>

                        <ToggleSwitch
                          size="md"
                          checked={peer.allowed}
                          ariaLabel={`Подключение собеседника ${peer.assistantName}`}
                          onChange={(next) => {
                            if (next !== peer.allowed) onTogglePeerAllowed(peer.id);
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </section>

      {/* Правая колонка: чистый Telegram-чат, нижняя строка прижата вплотную к панели Главная/Чат/Настройки */}
      <section
        className={`relative flex h-full min-h-0 flex-col overflow-hidden bg-white lg:col-span-8 lg:rounded-[1.75rem] lg:border lg:border-[#DCEBFF] lg:shadow-[0_10px_32px_rgba(14,96,204,0.07)] ${
          mobileShowThread ? 'flex' : 'hidden lg:flex'
        }`}
      >
        {selectedPeer ? (
          <>
            {/* Шапка чата: в режиме выделения превращается в панель действий как в Telegram */}
            {selectionMode ? (
              <header className="relative z-10 flex shrink-0 items-center justify-between gap-2 border-b border-[#B8D7FF] bg-[#EAF3FF] px-3 py-2.5 sm:px-4">
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={clearSelection}
                    aria-label="Снять выделение"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#0B2242] hover:bg-white/70"
                  >
                    <X className="h-5 w-5" />
                  </button>
                  <p className="truncate text-base font-bold text-[#0B2242]">
                    Выбрано: {selectedMessageIds.size}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => void handleCopySelected()}
                    aria-label="Копировать"
                    title="Копировать"
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#0E7BFF] hover:bg-white/80"
                  >
                    <Copy className="h-5 w-5" />
                  </button>
                  {onForwardMessages && (
                    <button
                      type="button"
                      onClick={() => setForwardDialogOpen(true)}
                      aria-label="Переслать"
                      title="Переслать другому помощнику"
                      className="flex h-10 w-10 items-center justify-center rounded-full text-[#0E7BFF] hover:bg-white/80"
                    >
                      <Forward className="h-5 w-5" />
                    </button>
                  )}
                  {onDeleteMessages && (
                    <button
                      type="button"
                      onClick={() => setDeleteDialogOpen(true)}
                      aria-label="Удалить"
                      title="Удалить"
                      className="flex h-10 w-10 items-center justify-center rounded-full text-[#D93F3F] hover:bg-[#FDECEC]"
                    >
                      <Trash2 className="h-5 w-5" />
                    </button>
                  )}
                </div>
              </header>
            ) : (
            <header className="relative z-10 flex shrink-0 items-center justify-between gap-2 border-b border-[#DCEBFF] bg-white px-3 py-2.5 sm:px-4">
              <div className="flex min-w-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMobileShowThread(false)}
                  aria-label="Назад к списку"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-[#0E7BFF] hover:bg-[#EAF3FF] lg:hidden"
                >
                  <ChevronLeft className="h-6 w-6" />
                </button>
                <RobotMascot size="sm" />
                <div className="min-w-0">
                  <p className="truncate text-base font-bold text-[#0B2242]">
                    {formatChatPeerTitle(selectedPeer)}
                  </p>
                  <p className="text-xs font-medium text-[#0E7BFF]">
                    {selectedPeer.online && selectedPeer.allowed
                      ? selectedPeer.connectionKind === 'wifi_direct'
                        ? 'онлайн · Wi-Fi Direct'
                        : 'онлайн · Wi-Fi'
                      : selectedPeer.pairStatus === 'pending_out'
                        ? 'ожидает ответа…'
                        : selectedPeer.isNativePeer
                          ? 'найден · не подключён'
                          : 'не в сети'}
                  </p>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={!selectedPeer.allowed}
                  onClick={() => onStartCall(selectedPeer.id, 'audio')}
                  aria-label="Аудиозвонок"
                  title="Аудиозвонок"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-[#0E7BFF] transition-colors hover:bg-[#EAF3FF] disabled:opacity-40"
                >
                  <Phone className="h-5 w-5" />
                </button>
                <button
                  type="button"
                  disabled={!selectedPeer.allowed}
                  onClick={() => onStartCall(selectedPeer.id, 'video')}
                  aria-label="Видеозвонок"
                  title="Видеозвонок"
                  className="flex h-11 w-11 items-center justify-center rounded-full text-[#0E7BFF] transition-colors hover:bg-[#EAF3FF] disabled:opacity-40"
                >
                  <Video className="h-5 w-5" />
                </button>
                {onShareLibrary && (
                  <button
                    type="button"
                    disabled={!selectedPeer.allowed || sharingLib}
                    onClick={async () => {
                      setSharingLib(true);
                      try {
                        await onShareLibrary(selectedPeer.id);
                      } finally {
                        setSharingLib(false);
                      }
                    }}
                    aria-label="Поделиться библиотекой в чате"
                    title="Поделиться общей библиотекой знаний"
                    className="flex h-11 w-11 items-center justify-center rounded-full text-[#0E7BFF] transition-colors hover:bg-[#EAF3FF] disabled:opacity-40"
                  >
                    <BookOpen className="h-5 w-5" />
                  </button>
                )}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setMenuOpen((v) => !v)}
                    aria-label="Настройки пересылки"
                    className="flex h-10 w-10 items-center justify-center rounded-full text-[#0E7BFF] hover:bg-[#EAF3FF]"
                  >
                    <MoreVertical className="h-5 w-5" />
                  </button>
                  {menuOpen && (
                    <div className="absolute top-12 right-0 z-20 w-56 rounded-2xl border border-[#DCEBFF] bg-white p-2 shadow-xl">
                      {onRequestPair && selectedPeer.isNativePeer && selectedPeer.ip && selectedPeer.port && (
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onRequestPair(selectedPeer.id);
                          }}
                          className="mb-1 flex min-h-[40px] w-full items-center gap-2 rounded-xl bg-[#F5F9FF] px-2.5 text-xs font-semibold text-[#31527A] hover:bg-[#EAF3FF]"
                        >
                          <Radio className="h-4 w-4 shrink-0 text-[#0E7BFF]" />
                          Отправить запрос на пару
                        </button>
                      )}
                      {onShareLibrary && (
                        <>
                          <button
                            type="button"
                            disabled={!selectedPeer.allowed || sharingLib}
                            onClick={async () => {
                              setMenuOpen(false);
                              setSharingLib(true);
                              try {
                                await onShareLibrary(selectedPeer.id);
                              } finally {
                                setSharingLib(false);
                              }
                            }}
                            className="mb-1 flex min-h-[40px] w-full items-center gap-2 rounded-xl bg-[#EEF5FF] px-2.5 text-xs font-semibold text-[#0E7BFF] hover:bg-[#DCEBFF] disabled:opacity-45"
                          >
                            <BookOpen className="h-4 w-4 shrink-0" />
                            Поделиться библиотекой
                          </button>
                          <div className="my-1 border-t border-[#EAF2FF]" />
                        </>
                      )}
                      <p className="px-2.5 py-1.5 text-xs font-semibold text-[#4A6B94]">
                        Стиль пересылки
                      </p>
                      {POLITENESS_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            onChangePoliteness(opt.id);
                            setMenuOpen(false);
                          }}
                          className={`flex min-h-[38px] w-full items-center justify-between rounded-xl px-2.5 text-sm font-medium ${
                            politenessDefault === opt.id
                              ? 'bg-[#EAF3FF] text-[#0E7BFF]'
                              : 'text-[#0B2242] hover:bg-[#F5F9FF]'
                          }`}
                        >
                          {opt.label}
                          {politenessDefault === opt.id && <Check className="h-4 w-4" />}
                        </button>
                      ))}
                      {onLeavePeer && (
                        <>
                          <div className="my-1.5 border-t border-[#EAF2FF]" />
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              setLeaveConfirmPeer(selectedPeer);
                            }}
                            className="flex min-h-[40px] w-full items-center gap-2 rounded-xl px-2.5 text-xs font-semibold text-[#C63838] hover:bg-[#FDECEC]"
                          >
                            <LogOut className="h-4 w-4 shrink-0" />
                            Покинуть чат
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </header>
            )}

            {/* Область сообщений */}
            <div className="telegram-chat-bg min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
              {threadMessages.length === 0 ? (
                <p className="py-12 text-center text-sm text-[#4A6B94]">
                  Напишите сообщение, прикрепите файл или удерживайте микрофон для голосовой записи.
                </p>
              ) : (
                threadMessages.map((msg) => {
                  const isMine = msg.fromDeviceId === activeDevice.id;
                  const isSelected = selectedMessageIds.has(msg.id);
                  const isSelectable = msg.kind !== 'call_event';
                  return (
                    <div
                      key={msg.id}
                      data-message-id={msg.id}
                      aria-selected={isSelected || undefined}
                      onPointerDown={(e) => handleMsgPointerDown(e, msg)}
                      onPointerMove={handleMsgPointerMove}
                      onPointerUp={cancelLongPress}
                      onPointerCancel={cancelLongPress}
                      onContextMenu={(e) => {
                        if (!isSelectable) return;
                        e.preventDefault();
                        setSelectedMessageIds((prev) => {
                          const next = new Set(prev);
                          next.add(msg.id);
                          return next;
                        });
                      }}
                      onClick={() => {
                        if (suppressClickMsgRef.current === msg.id) {
                          suppressClickMsgRef.current = null;
                          return;
                        }
                        if (selectionMode && isSelectable) {
                          toggleMessageSelected(msg.id);
                        }
                      }}
                      className={`-mx-2 flex items-center gap-2 rounded-xl px-2 py-0.5 transition-colors select-none ${
                        isSelected ? 'bg-[#0E7BFF]/14' : ''
                      } ${isMine ? 'justify-end' : 'justify-start'} ${
                        selectionMode && isSelectable ? 'cursor-pointer' : ''
                      }`}
                    >
                      {selectionMode && isSelectable && !isMine && (
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                            isSelected
                              ? 'border-[#0E7BFF] bg-[#0E7BFF] text-white'
                              : 'border-[#9BBCE6] bg-white'
                          }`}
                        >
                          {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                        </span>
                      )}
                      <div
                        className={`max-w-[82%] px-3.5 py-2.5 text-[15px] shadow-[0_1px_2px_rgba(11,34,66,0.06)] sm:max-w-[74%] ${
                          msg.kind === 'call_event'
                            ? 'rounded-2xl border border-[#DCEBFF] bg-white/90 text-xs text-[#4A6B94]'
                            : isMine
                              ? 'rounded-2xl rounded-br-sm border border-[#B8D7FF] bg-[#CBE3FF] text-[#0B2242]'
                              : 'rounded-2xl rounded-bl-sm bg-white text-[#0B2242]'
                        } ${isSelected ? 'ring-2 ring-[#0E7BFF]/70' : ''}`}
                      >
                        {msg.kind === 'library_share' && msg.libraryShare ? (
                          <div className="min-w-[210px] space-y-2">
                            <div className="flex items-start gap-2.5">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/80 text-[#0E7BFF]">
                                <BookOpen className="h-5 w-5" />
                              </span>
                              <div className="min-w-0">
                                <p className="text-sm font-bold leading-tight text-[#0B2242]">
                                  Общая библиотека знаний
                                </p>
                                <p className="mt-0.5 text-xs text-[#4A6B94]">
                                  Записей: {msg.libraryShare.entryCount} · от {msg.libraryShare.senderName}
                                </p>
                              </div>
                            </div>
                            {msg.libraryShare.accepted ? (
                              <p className="inline-flex items-center gap-1 text-xs font-semibold text-[#059669]">
                                <Check className="h-3.5 w-3.5" />
                                {msg.libraryShare.acceptedSummary || 'Принято в библиотеку'}
                              </p>
                            ) : (
                              !isMine &&
                              onAcceptLibraryShare && (
                                <button
                                  type="button"
                                  disabled={acceptingLibId === msg.id}
                                  onClick={async () => {
                                    setAcceptingLibId(msg.id);
                                    try {
                                      await onAcceptLibraryShare(msg.id);
                                    } finally {
                                      setAcceptingLibId(null);
                                    }
                                  }}
                                  className="min-h-[38px] w-full rounded-xl bg-[#0E7BFF] px-3 text-xs font-semibold text-white hover:bg-[#0066E6] disabled:opacity-50"
                                >
                                  {acceptingLibId === msg.id
                                    ? 'Добавляю…'
                                    : 'Принять в библиотеку'}
                                </button>
                              )
                            )}
                          </div>
                        ) : msg.kind === 'voice_note' ? (
                          <div className="flex min-w-[190px] items-center gap-3">
                            <button
                              type="button"
                              onClick={() => playVoiceNote(msg)}
                              aria-label={
                                playingMessageId === msg.id
                                  ? 'Остановить голосовое сообщение'
                                  : 'Прослушать голосовое сообщение'
                              }
                              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0E7BFF] text-white"
                            >
                              {playingMessageId === msg.id ? (
                                <Square className="h-3.5 w-3.5 fill-current" />
                              ) : (
                                <Play className="ml-0.5 h-4 w-4 fill-current" />
                              )}
                            </button>
                            <div className="flex flex-1 items-center gap-1">
                              {[10, 18, 12, 24, 14, 22, 16, 24, 12, 18, 10].map(
                                (h, i) => (
                                  <span
                                    key={i}
                                    className="w-1 rounded-full bg-[#2E8EFF]"
                                    style={{ height: `${h}px` }}
                                  />
                                )
                              )}
                            </div>
                          </div>
                        ) : msg.kind === 'file' && msg.attachment ? (
                          <div className="min-w-[200px] space-y-1.5">
                            <div className="flex items-center gap-2.5">
                              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/80 text-[#0E7BFF]">
                                <FileText className="h-5 w-5" />
                              </span>
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-sm font-semibold text-[#0B2242]">
                                  {msg.attachment.name}
                                </p>
                                <p className="text-xs text-[#4A6B94]">
                                  {msg.attachment.sizeBytes > 0
                                    ? formatBytes(msg.attachment.sizeBytes)
                                    : 'Файл'}
                                  {msg.attachment.transferState === 'sending' &&
                                    ` · отправка ${msg.attachment.transferProgress ?? 0}%`}
                                  {msg.attachment.transferState === 'receiving' &&
                                    ` · приём ${msg.attachment.transferProgress ?? 0}%`}
                                  {msg.attachment.transferState === 'error' && ' · ошибка'}
                                  {msg.attachment.transferState === 'cancelled' && ' · отменено'}
                                </p>
                              </div>
                              {msg.attachment.localPath && onOpenReceivedFile ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onOpenReceivedFile(
                                      msg.attachment!.localPath!,
                                      msg.attachment!.mimeType
                                    )
                                  }
                                  aria-label={`Открыть ${msg.attachment.name}`}
                                  title="Открыть файл"
                                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/80 text-[#0E7BFF] hover:bg-white"
                                >
                                  <Download className="h-4 w-4" />
                                </button>
                              ) : (
                                msg.attachment.url && (
                                  <a
                                    href={msg.attachment.url}
                                    download={msg.attachment.name}
                                    aria-label={`Скачать ${msg.attachment.name}`}
                                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/80 text-[#0E7BFF] hover:bg-white"
                                  >
                                    <Download className="h-4 w-4" />
                                  </a>
                                )
                              )}
                            </div>
                            {(msg.attachment.transferState === 'sending' ||
                              msg.attachment.transferState === 'receiving') && (
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/70">
                                <div
                                  className="h-full rounded-full bg-[#0E7BFF] transition-all"
                                  style={{
                                    width: `${Math.max(4, Math.min(100, msg.attachment.transferProgress ?? 0))}%`,
                                  }}
                                />
                              </div>
                            )}
                            {msg.attachment.transferState === 'error' &&
                              msg.attachment.transferError && (
                                <p className="text-[11px] font-medium text-[#DC2626]">
                                  {msg.attachment.transferError}
                                </p>
                              )}
                          </div>
                        ) : (
                          <>
                            {msg.attachment?.url && msg.kind === 'image' && (
                              <img
                                src={msg.attachment.url}
                                alt={msg.attachment.name}
                                referrerPolicy="no-referrer"
                                className="mb-1.5 max-h-56 rounded-xl object-cover"
                              />
                            )}
                            {msg.attachment?.url && msg.kind === 'video' && (
                              <video
                                src={msg.attachment.url}
                                controls
                                className="mb-1.5 max-h-56 w-full rounded-xl bg-black"
                              />
                            )}
                            {msg.attachment?.url && msg.kind === 'audio' && (
                              <audio
                                src={msg.attachment.url}
                                controls
                                className="mb-1.5 w-full min-w-[220px]"
                              />
                            )}
                            <p className="leading-snug whitespace-pre-wrap break-words">
                              {msg.rawText || msg.spokenText}
                            </p>
                            {msg.attachment && (
                              <div className="mt-1 space-y-1">
                                <div className="flex items-center justify-between gap-2 text-xs text-[#4A6B94]">
                                  <span className="truncate">
                                    {msg.attachment.name}
                                    {msg.attachment.sizeBytes > 0
                                      ? ` · ${formatBytes(msg.attachment.sizeBytes)}`
                                      : ''}
                                    {msg.attachment.transferState === 'sending' &&
                                      ` · отправка ${msg.attachment.transferProgress ?? 0}%`}
                                    {msg.attachment.transferState === 'receiving' &&
                                      ` · приём ${msg.attachment.transferProgress ?? 0}%`}
                                  </span>
                                  {msg.attachment.localPath && onOpenReceivedFile && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        onOpenReceivedFile(
                                          msg.attachment!.localPath!,
                                          msg.attachment!.mimeType
                                        )
                                      }
                                      className="shrink-0 font-semibold text-[#0E7BFF] hover:underline"
                                    >
                                      Открыть
                                    </button>
                                  )}
                                </div>
                                {(msg.attachment.transferState === 'sending' ||
                                  msg.attachment.transferState === 'receiving') && (
                                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/70">
                                    <div
                                      className="h-full rounded-full bg-[#0E7BFF] transition-all"
                                      style={{
                                        width: `${Math.max(4, Math.min(100, msg.attachment.transferProgress ?? 0))}%`,
                                      }}
                                    />
                                  </div>
                                )}
                              </div>
                            )}
                          </>
                        )}

                        <div className="mt-1 flex items-center justify-end gap-1.5 font-mono text-[11px] text-[#4A6B94] tabular-nums">
                          {msg.kind === 'voice_note' && (
                            <span className="mr-auto">
                              {formatDuration(msg.attachment?.durationSec ?? 5)}
                            </span>
                          )}
                          <span>{formatTimeShort(msg.timestamp)}</span>
                          {isMine && msg.deliveryError ? (
                            <span
                              title={msg.deliveryError}
                              className="inline-flex items-center gap-0.5 text-[#DC2626]"
                            >
                              <AlertCircle className="h-3.5 w-3.5" />
                            </span>
                          ) : isMine && msg.delivered ? (
                            <CheckCheck className="h-3.5 w-3.5 text-[#0E7BFF]" />
                          ) : (
                            isMine && <Check className="h-3.5 w-3.5 text-[#7890AE]" />
                          )}
                        </div>
                        {isMine && msg.deliveryError && (
                          <p className="mt-1 text-[11px] font-medium text-[#DC2626]">
                            Не доставлено: {msg.deliveryError}
                          </p>
                        )}
                      </div>
                      {selectionMode && isSelectable && isMine && (
                        <span
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                            isSelected
                              ? 'border-[#0E7BFF] bg-[#0E7BFF] text-white'
                              : 'border-[#9BBCE6] bg-white'
                          }`}
                        >
                          {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                        </span>
                      )}
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>

            {voiceNotice && (
              <div className="shrink-0 border-t border-[#DCEBFF] bg-[#FEF3C7] px-4 py-1.5 text-center text-xs font-medium text-[#92400E]">
                {voiceNotice}
              </div>
            )}

            {/* Единственная компактная строка ввода, ровно над линией Главная / Чат / Настройки */}
            <form
              onSubmit={handleSendText}
              className="flex shrink-0 items-center gap-2 border-t border-[#DCEBFF] bg-white px-3 py-2"
            >
              <button
                type="button"
                disabled={!selectedPeer.allowed}
                onClick={() => {
                  if (
                    isNativeFileStream &&
                    selectedPeer.ip &&
                    selectedPeer.port &&
                    onPickAndSendNativeFile
                  ) {
                    onPickAndSendNativeFile(selectedPeer.id);
                    return;
                  }
                  fileInputRef.current?.click();
                }}
                aria-label="Прикрепить любой файл без ограничения размера"
                title="Прикрепить любой файл (фото, видео, документы — без лимита)"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#4A6B94] hover:bg-[#EAF3FF] hover:text-[#0E7BFF] disabled:opacity-40"
              >
                <Paperclip className="h-5 w-5" />
              </button>

              <input
                type="text"
                value={draft}
                disabled={!selectedPeer.allowed || isRecordingVoice}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  isRecordingVoice
                    ? `Запись… ${formatDuration(voiceSeconds)} / 1:00`
                    : 'Сообщение…'
                }
                className={`min-h-[44px] min-w-0 flex-1 rounded-full border px-4 text-sm text-[#0B2242] focus:border-[#0E7BFF] focus:bg-white focus:outline-none disabled:opacity-90 ${
                  isRecordingVoice
                    ? 'border-[#FCA5A5] bg-[#FEF2F2] font-medium placeholder:text-[#DC2626]'
                    : 'border-[#D4E6FF] bg-[#F5F9FF]'
                }`}
              />

              {draft.trim() ? (
                <button
                  type="submit"
                  aria-label="Отправить сообщение"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#0E7BFF] text-white hover:bg-[#0066E6]"
                >
                  <Send className="h-5 w-5" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!selectedPeer.allowed}
                  onPointerDown={handleVoicePointerDown}
                  onPointerUp={handleVoicePointerUp}
                  onPointerCancel={handleVoicePointerCancel}
                  onContextMenu={(e) => e.preventDefault()}
                  aria-label="Удерживайте для записи голосового (до 60 сек)"
                  title="Удерживайте для записи голосового (до 60 сек)"
                  className={`flex h-11 w-11 shrink-0 select-none touch-none items-center justify-center rounded-full text-white transition-transform [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] ${
                    isRecordingVoice
                      ? 'scale-110 animate-pulse bg-[#DC2626]'
                      : 'bg-[#0E7BFF] hover:bg-[#0066E6]'
                  }`}
                >
                  {isRecordingVoice ? (
                    <Square className="pointer-events-none h-4 w-4 fill-current" />
                  ) : (
                    <Mic className="pointer-events-none h-5 w-5" />
                  )}
                </button>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="*/*"
                onChange={handleFileChange}
                className="hidden"
              />
            </form>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <Wifi className="h-10 w-10 text-[#8AB7F5]" />
            <p className="mt-3 text-base font-bold text-[#0B2242]">
              Выберите устройство из списка слева
            </p>
            <p className="mt-1 max-w-xs text-sm text-[#4A6B94]">
              Нажмите «Найти помощника рядом» или откройте тестовый чат для проверки переписки и звонков.
            </p>
          </div>
        )}
      </section>

      {incomingPairRequest && onRespondPairRequest && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pair-request-title"
        >
          <div className="w-full max-w-sm rounded-3xl border border-[#DCEBFF] bg-white p-6 text-center shadow-[0_24px_64px_rgba(11,34,66,0.28)]">
            <div className="mx-auto flex justify-center">
              <RobotMascot size="md" />
            </div>
            <h2
              id="pair-request-title"
              className="mt-4 text-lg font-bold leading-snug text-[#0B2242]"
            >
              {incomingPairRequest.assistantName} хочет подключиться
            </h2>
            <p className="mt-1.5 text-sm text-[#4A6B94]">
              Разрешить подключение к вашему устройству?
            </p>
            <p className="mt-2 font-mono text-[11px] text-[#7890AE]">
              {incomingPairRequest.connectionKind === 'wifi_direct'
                ? 'Wi-Fi Direct'
                : 'Домашний Wi-Fi'}{' '}
              · {incomingPairRequest.ip}
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => onRespondPairRequest(true)}
                className="flex min-h-[46px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-[#1DA955] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#178F47]"
              >
                <Check className="h-4 w-4" />
                Разрешить
              </button>
              <button
                type="button"
                onClick={() => onRespondPairRequest(false)}
                className="flex min-h-[46px] flex-1 items-center justify-center gap-1.5 rounded-2xl bg-[#FDECEC] px-4 text-sm font-semibold text-[#C63838] transition-colors hover:bg-[#FAD6D6]"
              >
                <X className="h-4 w-4" />
                Отклонить
              </button>
            </div>
          </div>
        </div>
      )}

      {leaveConfirmPeer && onLeavePeer && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-chat-title"
        >
          <div className="w-full max-w-sm rounded-3xl border border-[#DCEBFF] bg-white p-6 text-center shadow-[0_24px_64px_rgba(11,34,66,0.28)]">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FDECEC] text-[#C63838]">
              <LogOut className="h-6 w-6" />
            </div>
            <h2
              id="leave-chat-title"
              className="mt-4 text-lg font-bold leading-snug text-[#0B2242]"
            >
              Покинуть чат с {leaveConfirmPeer.assistantName}?
            </h2>
            <p className="mt-1.5 text-sm text-[#4A6B94]">
              Собеседник будет удалён из списка, а Wi-Fi соединение с ним отключится. История сообщений сохранится.
            </p>
            <div className="mt-5 flex gap-3">
              <button
                type="button"
                onClick={() => setLeaveConfirmPeer(null)}
                className="flex min-h-[44px] flex-1 items-center justify-center rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#31527A] hover:bg-[#EAF3FF]"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={() => {
                  const id = leaveConfirmPeer.id;
                  setLeaveConfirmPeer(null);
                  setMobileShowThread(false);
                  onLeavePeer(id);
                }}
                className="flex min-h-[44px] flex-1 items-center justify-center rounded-2xl bg-[#D93F3F] px-4 text-sm font-semibold text-white hover:bg-[#BF2F2F]"
              >
                Покинуть чат
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteDialogOpen && selectedPeer && onDeleteMessages && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-messages-title"
          onClick={() => setDeleteDialogOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl border border-[#DCEBFF] bg-white p-6 text-center shadow-[0_24px_64px_rgba(11,34,66,0.28)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#FDECEC] text-[#C63838]">
              <Trash2 className="h-6 w-6" />
            </div>
            <h2
              id="delete-messages-title"
              className="mt-4 text-lg font-bold leading-snug text-[#0B2242]"
            >
              Удалить {selectedMessagesList.length === 1 ? 'сообщение' : `сообщения (${selectedMessagesList.length})`}?
            </h2>
            <p className="mt-1.5 text-sm text-[#4A6B94]">
              {canDeleteSelectedForEveryone
                ? 'Вы можете удалить только у себя или у себя и у собеседника.'
                : 'Входящие сообщения можно удалить только в вашем чате.'}
            </p>
            <div className="mt-5 flex flex-col gap-2.5">
              {canDeleteSelectedForEveryone && (
                <button
                  type="button"
                  onClick={() => {
                    onDeleteMessages(
                      selectedPeer.id,
                      Array.from(selectedMessageIds),
                      true
                    );
                    clearSelection();
                  }}
                  className="flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-[#D93F3F] px-4 text-sm font-semibold text-white hover:bg-[#BF2F2F]"
                >
                  Удалить у меня и у собеседника
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  onDeleteMessages(
                    selectedPeer.id,
                    Array.from(selectedMessageIds),
                    false
                  );
                  clearSelection();
                }}
                className="flex min-h-[44px] w-full items-center justify-center rounded-2xl border border-[#F5BDBD] bg-[#FDECEC] px-4 text-sm font-semibold text-[#C63838] hover:bg-[#FAD6D6]"
              >
                Удалить у меня
              </button>
              <button
                type="button"
                onClick={() => setDeleteDialogOpen(false)}
                className="flex min-h-[44px] w-full items-center justify-center rounded-2xl border border-[#C9E0FF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#31527A] hover:bg-[#EAF3FF]"
              >
                Отмена
              </button>
            </div>
          </div>
        </div>
      )}

      {forwardDialogOpen && onForwardMessages && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0B2242]/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="forward-messages-title"
          onClick={() => setForwardDialogOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-3xl border border-[#DCEBFF] bg-white p-6 shadow-[0_24px_64px_rgba(11,34,66,0.28)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                id="forward-messages-title"
                className="text-lg font-bold text-[#0B2242]"
              >
                Переслать ({selectedMessagesList.length})
              </h2>
              <button
                type="button"
                onClick={() => setForwardDialogOpen(false)}
                aria-label="Закрыть"
                className="flex h-9 w-9 items-center justify-center rounded-full text-[#4A6B94] hover:bg-[#EAF3FF]"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {forwardTargets.length === 0 ? (
              <p className="mt-4 text-center text-sm text-[#4A6B94]">
                Нет других подключённых помощников для пересылки.
              </p>
            ) : (
              <div className="mt-4 max-h-64 space-y-2 overflow-y-auto">
                {forwardTargets.map((target) => (
                  <button
                    key={target.id}
                    type="button"
                    onClick={() => {
                      const list = selectedMessagesList.slice();
                      clearSelection();
                      onForwardMessages(target.id, list);
                      setSelectedPeerId(target.id);
                      setMobileShowThread(true);
                    }}
                    className="flex w-full items-center gap-3 rounded-2xl border border-[#DCEBFF] bg-[#F5F9FF] px-3 py-2.5 text-left transition-colors hover:bg-[#EAF3FF]"
                  >
                    <RobotMascot size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-bold text-[#0B2242]">
                        {formatChatPeerTitle(target)}
                      </p>
                      <p className="text-xs text-[#4A6B94]">
                        {target.online ? 'в сети' : 'не в сети'}
                      </p>
                    </div>
                    <Forward className="h-4 w-4 shrink-0 text-[#0E7BFF]" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
