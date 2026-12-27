import { useEffect, useRef, useState, type PointerEvent } from 'react';
import {
  Ear,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  SwitchCamera,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { ActiveCall, DeviceProfile } from '../types';
import { formatDuration } from '../utils/storage';
import { buildCallConnectionHint } from '../utils/wifiRtc';
import { RobotMascot } from './RobotMascot';

interface CallOverlayProps {
  call: ActiveCall;
  caller: DeviceProfile;
  callee: DeviceProfile;
  localStream?: MediaStream | null;
  remoteStream?: MediaStream | null;
  remoteVideoFrame?: string | null;
  connectionState?: RTCPeerConnectionState | null;
  nativeAudioConnected?: boolean;
  mediaError?: string | null;
  onAccept: () => void;
  onDecline: (reason: string) => void;
  onEnd: () => void;
  onToggleMic: () => void;
  onToggleSpeakerMute: () => void;
  onToggleAudioOutput: () => void; // громкая связь <-> внутренний динамик
  onToggleCameraFacing: () => void; // фронтальная <-> тыловая камера
  onToggleVideo: () => void;
  onRetryConnection?: () => void;
  inPipMode?: boolean;
}

const DECLINE_REASONS = [
  'сейчас нет времени на общение',
  'перезвоню чуть позже',
  'отдыхаю, поговорим позже',
];

const PIP_WIDTH = 104;
const PIP_HEIGHT = 152;
const PIP_MARGIN = 14;
// Прозрачный 1x1 GIF убирает стандартную чёрную кнопку Play у Android WebView <video>.
const TRANSPARENT_POSTER =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

export function CallOverlay({
  call,
  caller,
  callee,
  localStream = null,
  remoteStream = null,
  remoteVideoFrame = null,
  connectionState = null,
  nativeAudioConnected = false,
  mediaError = null,
  onAccept,
  onDecline,
  onEnd,
  onToggleMic,
  onToggleSpeakerMute,
  onToggleAudioOutput,
  onToggleCameraFacing,
  onToggleVideo,
  onRetryConnection,
  inPipMode = false,
}: CallOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [reason, setReason] = useState(DECLINE_REASONS[0]);
  const [showDeclineReasons, setShowDeclineReasons] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [remoteVideoReady, setRemoteVideoReady] = useState(false);
  const [remoteFrameFresh, setRemoteFrameFresh] = useState(false);
  const [pipPos, setPipPos] = useState<{ x: number; y: number }>(() => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 390;
    return {
      x: Math.max(PIP_MARGIN, w - PIP_WIDTH - PIP_MARGIN),
      y: 84,
    };
  });

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);

  const callerLabel = caller.ownerName.trim() || caller.assistantName;
  const calleeLabel = callee.ownerName.trim() || callee.assistantName;
  const connectionHint = buildCallConnectionHint(connectionState, nativeAudioConnected);
  const mediaLinked =
    nativeAudioConnected ||
    connectionState === 'connected' ||
    connectionState === null;

  const isConnected = call.status === 'connected';
  const isOutgoing = call.status === 'outgoing';
  const hasRemoteVideo = Boolean(
    isConnected && remoteStream && remoteStream.getVideoTracks().some((t) => t.readyState === 'live')
  );
  const hasRemoteFrame = Boolean(isConnected && remoteFrameFresh && remoteVideoFrame);
  const showVideo = isConnected && (call.videoEnabled || hasRemoteVideo || hasRemoteFrame);
  const hasLocalVideo = Boolean(
    isConnected && call.videoEnabled && localStream && localStream.getVideoTracks().some((t) => t.readyState === 'live')
  );
  const isEarpiece = call.audioOutput === 'earpiece';
  const isFrontCamera = call.cameraFacing === 'user';

  useEffect(() => {
    if (!remoteVideoFrame) {
      setRemoteFrameFresh(false);
      return;
    }
    setRemoteFrameFresh(true);
    const timeoutId = window.setTimeout(() => setRemoteFrameFresh(false), 1500);
    return () => window.clearTimeout(timeoutId);
  }, [remoteVideoFrame]);

  useEffect(() => {
    if (call.status !== 'connected' || !mediaLinked) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const update = () => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [call.status, mediaLinked]);

  useEffect(() => {
    const handleResize = () => {
      setPipPos((prev) => ({
        x: Math.min(Math.max(PIP_MARGIN, prev.x), Math.max(PIP_MARGIN, window.innerWidth - PIP_WIDTH - PIP_MARGIN)),
        y: Math.min(Math.max(PIP_MARGIN, prev.y), Math.max(PIP_MARGIN, window.innerHeight - PIP_HEIGHT - 120)),
      }));
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const audioEl = remoteAudioRef.current;
    if (!audioEl) return;
    if (isConnected && remoteStream) {
      if (audioEl.srcObject !== remoteStream) {
        audioEl.srcObject = remoteStream;
      }
      audioEl.muted = call.speakerMuted;
      void audioEl.play().catch(() => {
        // Автовоспроизведение может ждать первого жеста на старых WebView.
      });
    } else {
      audioEl.srcObject = null;
    }
  }, [isConnected, remoteStream, call.speakerMuted, inPipMode]);

  useEffect(() => {
    const videoEl = remoteVideoRef.current;
    if (!videoEl) {
      setRemoteVideoReady(false);
      return;
    }
    if (hasRemoteVideo && remoteStream) {
      if (videoEl.srcObject !== remoteStream) {
        setRemoteVideoReady(false);
        videoEl.srcObject = remoteStream;
      } else if (videoEl.readyState >= 2) {
        setRemoteVideoReady(true);
      }
      videoEl.muted = true; // звук идёт через отдельный <audio>, чтобы не двоился
      void videoEl.play().catch(() => {});
    } else {
      setRemoteVideoReady(false);
      videoEl.srcObject = null;
    }
  }, [hasRemoteVideo, remoteStream, inPipMode]);

  useEffect(() => {
    const localEl = localVideoRef.current;
    if (!localEl) return;
    if (hasLocalVideo && localStream) {
      if (localEl.srcObject !== localStream) {
        localEl.srcObject = localStream;
      }
      localEl.muted = true;
      void localEl.play().catch(() => {});
    } else {
      localEl.srcObject = null;
    }
  }, [hasLocalVideo, localStream, hasRemoteVideo, hasRemoteFrame, inPipMode]);

  const handlePipPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: pipPos.x,
      originY: pipPos.y,
      moved: false,
    };
  };

  const handlePipPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) d.moved = true;
    const maxX = Math.max(PIP_MARGIN, window.innerWidth - PIP_WIDTH - PIP_MARGIN);
    const maxY = Math.max(PIP_MARGIN, window.innerHeight - PIP_HEIGHT - 120);
    setPipPos({
      x: Math.min(Math.max(PIP_MARGIN, d.originX + dx), maxX),
      y: Math.min(Math.max(PIP_MARGIN, d.originY + dy), maxY),
    });
  };

  const handlePipPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragStateRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = null;
  };

  const callTypeLabel = call.type === 'video' ? 'Видеозвонок' : 'Аудиозвонок';

  // Компактное плавающее окно Android «Картинка в картинке» (как в Telegram)
  if (inPipMode) {
    const pipPeerLabel = call.fromDeviceId === caller.id ? calleeLabel : callerLabel;
    const pipStatus = isConnected
      ? mediaLinked
        ? formatDuration(elapsedSec)
        : 'Соединяю…'
      : isOutgoing
        ? 'Звоню…'
        : 'Входящий…';
    return (
      <div
        className="fixed inset-0 z-50 overflow-hidden bg-[#071426] text-white"
        role="dialog"
        aria-modal="true"
        aria-label={`${callTypeLabel} в мини-окне`}
      >
        <audio
          ref={remoteAudioRef}
          autoPlay
          playsInline
          className="pointer-events-none fixed h-px w-px opacity-0"
        />
        {showVideo && hasRemoteFrame && remoteVideoFrame ? (
          <img
            src={remoteVideoFrame}
            alt="Видео собеседника"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : showVideo && hasRemoteVideo ? (
          <>
            {!remoteVideoReady && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#071426]">
                <RobotMascot size="md" />
              </div>
            )}
            <video
              ref={remoteVideoRef}
              autoPlay
              muted
              playsInline
              poster={TRANSPARENT_POSTER}
              disablePictureInPicture
              onLoadedData={() => setRemoteVideoReady(true)}
              onCanPlay={() => setRemoteVideoReady(true)}
              onPlaying={() => setRemoteVideoReady(true)}
              className={`absolute inset-0 h-full w-full object-cover ${
                remoteVideoReady ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </>
        ) : showVideo && hasLocalVideo ? (
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            poster={TRANSPARENT_POSTER}
            disablePictureInPicture
            className={`absolute inset-0 h-full w-full object-cover ${isFrontCamera ? 'scale-x-[-1]' : ''}`}
          />
        ) : (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center px-2 text-center"
            style={{
              background: 'linear-gradient(180deg, #4da3ff 0%, #1d7fff 52%, #0058d6 100%)',
            }}
          >
            <RobotMascot size="sm" />
          </div>
        )}
        <div className="pointer-events-none absolute right-0 bottom-0 left-0 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-2.5 pt-6 pb-2 text-center">
          <p className="truncate text-xs font-bold leading-tight text-white">{pipPeerLabel}</p>
          <p className="font-mono text-[10px] font-medium text-white/90 tabular-nums">
            {pipStatus}
          </p>
        </div>
      </div>
    );
  }

  // Исходящий вызов: «Звоню…» и одна кнопка «Завершить»
  if (!isConnected && isOutgoing) {
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col items-center justify-between px-6 py-10 text-center text-white"
        style={{
          background: 'linear-gradient(180deg, #4da3ff 0%, #1d7fff 52%, #0058d6 100%)',
        }}
        role="dialog"
        aria-modal="true"
        aria-label={`Исходящий ${callTypeLabel.toLowerCase()}`}
      >
        <div className="flex flex-col items-center pt-6">
          <p className="text-xs font-semibold text-white/85">{callTypeLabel}</p>
          <div className="mt-6 rounded-full bg-white/20 p-3">
            <RobotMascot size="lg" />
          </div>
          <h2 className="mt-6 text-3xl font-bold tracking-tight">{calleeLabel}</h2>
          <p className="mt-2 animate-pulse text-base font-medium text-white/95">
            Звоню… ожидаю ответа
          </p>
        </div>

        <div className="w-full max-w-xs pb-4">
          <button
            type="button"
            onClick={onEnd}
            className="flex min-h-[58px] w-full items-center justify-center gap-2 rounded-full bg-[#EF4444] px-6 text-base font-semibold text-white shadow-lg hover:bg-[#DC2626]"
          >
            <PhoneOff className="h-5 w-5" />
            Завершить
          </button>
        </div>
      </div>
    );
  }

  // Входящий вызов до ответа
  if (!isConnected) {
    return (
      <div
        className="fixed inset-0 z-50 flex flex-col items-center justify-between px-6 py-10 text-center text-white"
        style={{
          background: 'linear-gradient(180deg, #4da3ff 0%, #1d7fff 52%, #0058d6 100%)',
        }}
        role="dialog"
        aria-modal="true"
        aria-label={`${callTypeLabel} между помощниками`}
      >
        <div className="flex flex-col items-center pt-6">
          <p className="text-xs font-semibold text-white/85">
            Входящий {callTypeLabel.toLowerCase()}
          </p>
          <div className="mt-6 rounded-full bg-white/20 p-3">
            <RobotMascot size="lg" />
          </div>
          <h2 className="mt-6 text-3xl font-bold tracking-tight">{callerLabel}</h2>
          <p className="mt-2 animate-pulse text-base font-medium text-white/95">
            Входящий вызов…
          </p>
        </div>

        <div className="flex w-full max-w-md flex-col items-center gap-3 pb-2">
          {showDeclineReasons ? (
            <div className="w-full rounded-2xl bg-black/25 p-3 text-left backdrop-blur-xs">
              <label className="text-xs font-medium text-white/90">
                Что передать, если отклонить:
              </label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 min-h-[42px] w-full rounded-xl border border-white/30 bg-white px-3 text-sm text-[#0B2242]"
              >
                {DECLINE_REASONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setShowDeclineReasons(true)}
              className="rounded-full bg-white/15 px-3.5 py-1.5 text-xs font-medium text-white/90 hover:bg-white/25"
            >
              Выбрать причину отклонения
            </button>
          )}

          <div className="grid w-full grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => onDecline(reason)}
              className="flex min-h-[58px] items-center justify-center gap-2 rounded-full bg-[#EF4444] px-5 text-base font-semibold text-white shadow-lg hover:bg-[#DC2626]"
            >
              <PhoneOff className="h-5 w-5" />
              Отклонить
            </button>
            <button
              type="button"
              onClick={onAccept}
              className="flex min-h-[58px] items-center justify-center gap-2 rounded-full bg-[#10B981] px-5 text-base font-semibold text-white shadow-lg hover:bg-[#059669]"
            >
              <Phone className="h-5 w-5" />
              Ответить
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Активный разговор: видео на весь экран, мини-окно себя с перетаскиванием, скрытие кнопок по тапу
  return (
    <div
      className="fixed inset-0 z-50 select-none overflow-hidden text-white"
      style={{
        background: showVideo
          ? '#071426'
          : 'linear-gradient(180deg, #4da3ff 0%, #1d7fff 52%, #0058d6 100%)',
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`${callTypeLabel} — ${formatDuration(elapsedSec)}`}
      onClick={() => setControlsVisible((v) => !v)}
    >
      {/* Выделенный аудиоканал собеседника — без display:none, чтобы старые WebView не глушили звук */}
      <audio
        ref={remoteAudioRef}
        autoPlay
        playsInline
        className="pointer-events-none fixed h-px w-px opacity-0"
      />

      {/* Фоновый слой: видео собеседника на весь экран, либо своя камера (пока поток собеседника не пришёл) */}
      {showVideo ? (
        hasRemoteFrame && remoteVideoFrame ? (
          <img
            src={remoteVideoFrame}
            alt="Видео собеседника"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : hasRemoteVideo ? (
          <>
            {!remoteVideoReady && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#071426] px-6 text-center">
                <div className="rounded-full bg-white/15 p-3">
                  <RobotMascot size="lg" />
                </div>
                <p className="mt-4 max-w-xs text-sm text-white/90">
                  {mediaError || 'Подключаю видео собеседника…'}
                </p>
              </div>
            )}
            <video
              ref={remoteVideoRef}
              autoPlay
              muted
              playsInline
              poster={TRANSPARENT_POSTER}
              disablePictureInPicture
              onLoadedData={() => setRemoteVideoReady(true)}
              onCanPlay={() => setRemoteVideoReady(true)}
              onPlaying={() => setRemoteVideoReady(true)}
              className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-200 ${
                remoteVideoReady ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
            <div className="rounded-full bg-white/15 p-3">
              <RobotMascot size="lg" />
            </div>
            <p className="mt-4 max-w-xs text-sm text-white/90">
              {mediaError || (hasLocalVideo ? 'Ожидаю видео собеседника…' : 'Подключаю видеопоток…')}
            </p>
          </div>
        )
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          <div className="rounded-full bg-white/20 p-3">
            <RobotMascot size="lg" />
          </div>
          {mediaError && (
            <p className="mt-4 max-w-xs rounded-2xl bg-black/30 px-4 py-2 text-xs text-white/95">
              {mediaError}
            </p>
          )}
        </div>
      )}

      {/* Мягкие градиенты для читаемости кнопок поверх видео */}
      {controlsVisible && showVideo && (
        <>
          <div className="pointer-events-none absolute top-0 right-0 left-0 h-28 bg-gradient-to-b from-black/50 to-transparent" />
          <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-40 bg-gradient-to-t from-black/60 to-transparent" />
        </>
      )}

      {/* Верхняя панель: только таймер и компактный переключатель «Громкая / Внутренний» в правом верхнем углу */}
      <div
        className={`absolute top-0 right-0 left-0 z-20 flex items-center justify-between px-4 pt-5 transition-opacity duration-200 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-11 shrink-0" />

        <div className="rounded-full bg-black/35 px-4 py-1.5 font-mono text-base font-semibold tracking-wider text-white tabular-nums backdrop-blur-md">
          {mediaLinked ? formatDuration(elapsedSec) : 'Соединяю…'}
        </div>

        <button
          type="button"
          onClick={onToggleAudioOutput}
          aria-label={
            isEarpiece ? 'Переключить на громкую связь' : 'Переключить на внутренний динамик'
          }
          title={isEarpiece ? 'Внутренний динамик' : 'Громкая связь'}
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full backdrop-blur-md transition-colors ${
            isEarpiece
              ? 'bg-white text-[#0058D6]'
              : 'bg-black/35 text-white hover:bg-black/50'
          }`}
        >
          {isEarpiece ? <Ear className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
        </button>
      </div>

      {/* Мини-окно своей камеры (формат маленького экрана телефона), перетаскивается пальцем.
          Показывается поверх видео собеседника, по умолчанию — справа сразу под кнопкой громкой связи. */}
      {showVideo && hasLocalVideo && (
        <div
          onPointerDown={handlePipPointerDown}
          onPointerMove={handlePipPointerMove}
          onPointerUp={handlePipPointerUp}
          onPointerCancel={handlePipPointerUp}
          onClick={(e) => e.stopPropagation()}
          style={{
            width: PIP_WIDTH,
            height: PIP_HEIGHT,
            transform: `translate3d(${pipPos.x}px, ${pipPos.y}px, 0)`,
            touchAction: 'none',
          }}
          className="absolute top-0 left-0 z-30 cursor-grab overflow-hidden rounded-2xl border-2 border-white/80 bg-black/60 shadow-2xl active:cursor-grabbing"
          aria-label="Ваша камера (удерживайте и перетащите)"
        >
          <video
            ref={localVideoRef}
            autoPlay
            muted
            playsInline
            poster={TRANSPARENT_POSTER}
            disablePictureInPicture
            className={`h-full w-full object-cover ${isFrontCamera ? 'scale-x-[-1]' : ''}`}
          />
        </div>
      )}

      {/* Статус соединения — вынесен над нижними кнопками,
          чтобы мини-окно своей камеры никогда его не перекрывало. */}
      {connectionHint && (
        <div
          className="pointer-events-auto absolute right-4 bottom-32 left-4 z-30 flex justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex max-w-sm flex-wrap items-center justify-center gap-2 rounded-2xl bg-black/60 px-3.5 py-2 text-center text-xs font-medium text-white/95 shadow-lg ring-1 ring-white/15 backdrop-blur-md">
            <span className="leading-snug">{connectionHint}</span>
            {(connectionState === 'failed' || connectionState === 'disconnected') &&
              onRetryConnection && (
                <button
                  type="button"
                  onClick={onRetryConnection}
                  className="shrink-0 rounded-full bg-white/25 px-3 py-1 font-semibold text-white hover:bg-white/35"
                >
                  Повторить
                </button>
              )}
          </div>
        </div>
      )}

      {/* Нижний ряд кнопок поверх видео */}
      <div
        className={`absolute right-0 bottom-0 left-0 z-20 flex flex-wrap items-start justify-center gap-3 px-4 pb-8 transition-opacity duration-200 sm:gap-4 ${
          controlsVisible ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Микрофон: зелёная мягкая пульсация, когда включён */}
        <button
          type="button"
          onClick={onToggleMic}
          className="flex w-15 flex-col items-center gap-1.5"
        >
          <span className="relative flex h-14 w-14 items-center justify-center">
            {!call.micMuted && (
              <span className="absolute inset-0 animate-ping rounded-full bg-[#10B981]/45" />
            )}
            <span
              className={`relative flex h-14 w-14 items-center justify-center rounded-full shadow-md transition-colors ${
                call.micMuted
                  ? 'bg-white text-[#DC2626]'
                  : 'bg-[#10B981] text-white ring-2 ring-white/70'
              }`}
            >
              {call.micMuted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
            </span>
          </span>
          <span className="text-[11px] font-medium leading-tight text-white drop-shadow-xs">
            {call.micMuted ? 'Выкл.' : 'Микр.'}
          </span>
        </button>

        {/* Звук собеседника */}
        <button
          type="button"
          onClick={onToggleSpeakerMute}
          className="flex w-15 flex-col items-center gap-1.5"
        >
          <span
            className={`flex h-14 w-14 items-center justify-center rounded-full backdrop-blur-md transition-colors ${
              call.speakerMuted
                ? 'bg-white text-[#DC2626]'
                : 'bg-black/35 text-white hover:bg-black/50'
            }`}
          >
            {call.speakerMuted ? (
              <VolumeX className="h-6 w-6" />
            ) : (
              <Volume2 className="h-6 w-6" />
            )}
          </span>
          <span className="text-[11px] font-medium leading-tight text-white drop-shadow-xs">
            Звук
          </span>
        </button>

        {/* Кнопка переключения видео */}
        <button
          type="button"
          onClick={onToggleVideo}
          className="flex w-15 flex-col items-center gap-1.5"
        >
          <span
            className={`flex h-14 w-14 items-center justify-center rounded-full backdrop-blur-md transition-colors ${
              call.videoEnabled
                ? 'bg-white text-[#0058D6]'
                : 'bg-black/35 text-white hover:bg-black/50'
            }`}
          >
            {call.videoEnabled ? (
              <Video className="h-6 w-6" />
            ) : (
              <VideoOff className="h-6 w-6" />
            )}
          </span>
          <span className="text-[11px] font-medium leading-tight text-white drop-shadow-xs">
            Видео
          </span>
        </button>

        {/* Переворот камеры — показывается ТОЛЬКО когда видео включено */}
        {call.videoEnabled && (
          <button
            type="button"
            onClick={onToggleCameraFacing}
            className="flex w-15 flex-col items-center gap-1.5"
          >
            <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/35 text-white backdrop-blur-md transition-colors hover:bg-black/50">
              <SwitchCamera className="h-6 w-6" />
            </span>
            <span className="text-[11px] font-medium leading-tight text-white drop-shadow-xs">
              {isFrontCamera ? 'Передн.' : 'Задн.'}
            </span>
          </button>
        )}

        {/* Завершить звонок */}
        <button
          type="button"
          onClick={onEnd}
          className="flex w-15 flex-col items-center gap-1.5"
        >
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#EF4444] text-white shadow-lg hover:bg-[#DC2626]">
            <PhoneOff className="h-6 w-6" />
          </span>
          <span className="text-[11px] font-medium leading-tight text-white drop-shadow-xs">
            Завершить
          </span>
        </button>
      </div>
    </div>
  );
}
