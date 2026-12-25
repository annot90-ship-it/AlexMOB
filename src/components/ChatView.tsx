import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Check,
  CheckCheck,
  ChevronLeft,
  Home,
  Mic,
  MoreVertical,
  Paperclip,
  Phone,
  Play,
  Search,
  Send,
  Square,
  Video,
  Wifi,
} from 'lucide-react';
import type {
  CallType,
  ChatMessage,
  DeviceProfile,
  MediaAttachment,
  PolitenessLevel,
} from '../types';
import { formatBytes, formatDuration, formatTimeShort } from '../utils/storage';
import { RobotMascot } from './RobotMascot';

interface ChatViewProps {
  activeDevice: DeviceProfile;
  peers: DeviceProfile[];
  messages: ChatMessage[];
  wifiListening: boolean;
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
    explicitKind?: ChatMessage['kind']
  ) => void;
  onStartCall: (toDeviceId: string, type: CallType) => void;
  onSpeakAsDevice: (deviceId: string, text: string) => void;
  scanStatusText: string | null;
}

const POLITENESS_OPTIONS: { id: PolitenessLevel; label: string }[] = [
  { id: 'short', label: 'Коротко' },
  { id: 'polite', label: 'Вежливо' },
  { id: 'formal', label: 'Официально' },
];

const MAX_VOICE_SECONDS = 60;
const MIN_VOICE_HOLD_MS = 350;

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
  politenessDefault,
  onScanWifi,
  onAddDemoPeer,
  onTogglePeerAllowed,
  onChangePoliteness,
  onSendMessage,
  onStartCall,
  onSpeakAsDevice,
  scanStatusText,
}: ChatViewProps) {
  const [selectedPeerId, setSelectedPeerId] = useState<string>(peers[0]?.id ?? '');
  const [mobileShowThread, setMobileShowThread] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordTimerRef = useRef<number | null>(null);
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
    };
  }, []);

  const selectedPeer = peers.find((d) => d.id === selectedPeerId) ?? peers[0];

  const filteredPeers = peers.filter((peer) => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      peer.assistantName.toLowerCase().includes(q) ||
      peer.ownerName.toLowerCase().includes(q)
    );
  });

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
    const url = URL.createObjectURL(file);
    createdObjectUrlsRef.current.add(url);
    const kind: ChatMessage['kind'] = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : 'audio';
    const label =
      kind === 'image'
        ? `Фото: ${file.name}`
        : kind === 'video'
          ? `Видео: ${file.name}`
          : `Аудио: ${file.name}`;

    onSendMessage(
      selectedPeer.id,
      label,
      politenessDefault,
      {
        name: file.name,
        mimeType: file.type,
        url,
        sizeBytes: file.size,
      },
      kind
    );
    e.target.value = '';
  };

  const stopVoiceNote = useCallback(
    (discard = false) => {
      isHoldingRef.current = false;
      activePointerIdRef.current = null;

      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }

      const elapsedMs =
        voiceStartedAtRef.current > 0 ? Date.now() - voiceStartedAtRef.current : 0;
      const shouldDiscard = discard || (elapsedMs > 0 && elapsedMs < MIN_VOICE_HOLD_MS);
      discardOnStopRef.current = shouldDiscard;

      setIsRecordingVoice(false);
      setVoiceSeconds(0);

      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // уже остановлен
        }
        if (shouldDiscard && !discard) {
          showVoiceNotice('Удерживайте микрофон, чтобы записать голосовое (до 60 сек).');
        }
        return;
      }

      if (shouldDiscard && !discard) {
        showVoiceNotice('Удерживайте микрофон, чтобы записать голосовое (до 60 сек).');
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
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Запись недоступна');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });

      // Пользователь мог отпустить кнопку, пока открывался микрофон.
      if (!isHoldingRef.current) {
        stream.getTracks().forEach((t) => t.stop());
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
          'voice_note'
        );
      };

      voiceStartedAtRef.current = Date.now();
      recorder.start(250);
      mediaRecorderRef.current = recorder;
    } catch {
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
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // старые браузеры могут не поддерживать pointer capture
    }
    void startVoiceNote();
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
        <header className="flex items-center justify-between border-b border-[#EAF2FD] px-5 py-3.5">
          <h1 className="text-xl font-bold text-[#0B2242]">Чат</h1>
          <button
            type="button"
            onClick={() => setSearchOpen((v) => !v)}
            aria-label="Поиск"
            className="flex h-10 w-10 items-center justify-center rounded-xl text-[#0E7BFF] hover:bg-[#EAF3FF]"
          >
            <Search className="h-5 w-5" />
          </button>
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

        {/* Одна понятная кнопка подключения / поиска в Wi-Fi */}
        <div className="p-4">
          <button
            type="button"
            onClick={onScanWifi}
            className="flex min-h-[52px] w-full items-center justify-center gap-2.5 rounded-2xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white shadow-[0_6px_18px_rgba(14,123,255,0.28)] transition-colors hover:bg-[#0066E6]"
          >
            <Wifi className="h-5 w-5" />
            Найти устройства в Wi-Fi
          </button>
          {scanStatusText && (
            <p className="mt-2.5 text-xs leading-relaxed text-[#4A6B94]">
              {scanStatusText}
            </p>
          )}
        </div>

        {/* Список найденных устройств — без фейков */}
        <div className="flex-1 overflow-y-auto px-4 pb-4">
          {filteredPeers.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-[#DCEBFF] bg-[#F8FBFF] px-5 py-10 text-center">
              <Wifi className="h-9 w-9 text-[#8AB7F5]" />
              <p className="mt-3 text-base font-bold text-[#0B2242]">
                {wifiListening ? 'Сеть пока не проверена' : 'Приём по Wi-Fi выключен'}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[#4A6B94]">
                Нажмите кнопку выше для поиска телефонов рядом.
              </p>
              <button
                type="button"
                onClick={onAddDemoPeer}
                className="mt-4 min-h-[40px] rounded-xl border border-[#C9E0FF] bg-white px-4 text-xs font-semibold text-[#0E7BFF] hover:bg-[#EAF3FF]"
              >
                Открыть тестовый чат для проверки
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredPeers.map((peer) => {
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
                      isSelected ? 'bg-[#E1EFFF]' : 'bg-[#F8FBFF] hover:bg-[#EDF5FF]'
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
                            {peer.assistantName}
                          </p>
                          {lastMsg && (
                            <span className="shrink-0 font-mono text-xs text-[#4A6B94] tabular-nums">
                              {formatTimeShort(lastMsg.timestamp)}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-xs text-[#4A6B94]">
                          {!peer.allowed
                            ? 'Доступ отключён'
                            : lastMsg
                              ? lastMsg.spokenText
                              : 'Нажмите, чтобы написать'}
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onTogglePeerAllowed(peer.id)}
                      className={`min-h-[34px] shrink-0 rounded-xl px-2.5 text-xs font-semibold ${
                        peer.allowed
                          ? 'bg-[#0E7BFF] text-white'
                          : 'bg-[#DDE6F2] text-[#4A6B94]'
                      }`}
                    >
                      {peer.allowed ? 'Вкл' : 'Выкл'}
                    </button>
                  </div>
                );
              })}
            </div>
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
            {/* Шапка чата: справа трубка (аудио) и камера (видеозвонок) */}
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
                    {selectedPeer.assistantName}
                  </p>
                  <p className="text-xs font-medium text-[#0E7BFF]">
                    {selectedPeer.online && selectedPeer.allowed ? 'онлайн' : 'не в сети'}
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
                    <div className="absolute top-12 right-0 z-20 w-48 rounded-2xl border border-[#DCEBFF] bg-white p-2 shadow-xl">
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
                    </div>
                  )}
                </div>
              </div>
            </header>

            {/* Область сообщений */}
            <div className="telegram-chat-bg min-h-0 flex-1 space-y-2.5 overflow-y-auto px-4 py-4">
              {threadMessages.length === 0 ? (
                <p className="py-12 text-center text-sm text-[#4A6B94]">
                  Напишите сообщение, прикрепите файл или удерживайте микрофон для голосовой записи.
                </p>
              ) : (
                threadMessages.map((msg) => {
                  const isMine = msg.fromDeviceId === activeDevice.id;
                  return (
                    <div
                      key={msg.id}
                      className={`flex ${isMine ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[82%] px-3.5 py-2.5 text-[15px] shadow-[0_1px_2px_rgba(11,34,66,0.06)] sm:max-w-[74%] ${
                          msg.kind === 'call_event'
                            ? 'rounded-2xl border border-[#DCEBFF] bg-white/90 text-xs text-[#4A6B94]'
                            : isMine
                              ? 'rounded-2xl rounded-br-sm border border-[#B8D7FF] bg-[#CBE3FF] text-[#0B2242]'
                              : 'rounded-2xl rounded-bl-sm bg-white text-[#0B2242]'
                        }`}
                      >
                        {msg.kind === 'voice_note' ? (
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
                            <p className="leading-snug">{msg.spokenText}</p>
                            {msg.attachment && (
                              <p className="mt-1 text-xs text-[#4A6B94]">
                                {msg.attachment.name}
                                {msg.attachment.sizeBytes > 0
                                  ? ` · ${formatBytes(msg.attachment.sizeBytes)}`
                                  : ''}
                              </p>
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
                          {isMine && msg.delivered && (
                            <CheckCheck className="h-3.5 w-3.5 text-[#0E7BFF]" />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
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
                onClick={() => fileInputRef.current?.click()}
                aria-label="Прикрепить фото, видео или музыку"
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
                accept="image/*,video/*,audio/*"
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
              Нажмите «Найти устройства в Wi-Fi» или откройте тестовый чат для проверки переписки и звонков.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
