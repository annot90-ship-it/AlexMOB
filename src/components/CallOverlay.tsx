import { useEffect, useRef, useState } from 'react';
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
import { RobotMascot } from './RobotMascot';

interface CallOverlayProps {
  call: ActiveCall;
  caller: DeviceProfile;
  callee: DeviceProfile;
  onAccept: () => void;
  onDecline: (reason: string) => void;
  onEnd: () => void;
  onToggleMic: () => void;
  onToggleSpeakerMute: () => void;
  onToggleAudioOutput: () => void; // громкая связь <-> внутренний динамик
  onToggleCameraFacing: () => void; // фронтальная <-> тыловая камера
  onToggleVideo: () => void;
}

const DECLINE_REASONS = [
  'сейчас нет времени на общение',
  'перезвоню чуть позже',
  'отдыхаю, поговорим позже',
];

export function CallOverlay({
  call,
  caller,
  callee,
  onAccept,
  onDecline,
  onEnd,
  onToggleMic,
  onToggleSpeakerMute,
  onToggleAudioOutput,
  onToggleCameraFacing,
  onToggleVideo,
}: CallOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [reason, setReason] = useState(DECLINE_REASONS[0]);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const callerLabel = caller.ownerName.trim() || caller.assistantName;
  const calleeLabel = callee.ownerName.trim() || callee.assistantName;
  const greetingPrefix = callee.ownerGreeting.trim()
    ? `${callee.ownerGreeting.trim()}, `
    : '';

  useEffect(() => {
    if (call.status !== 'connected' || !call.connectedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.floor((Date.now() - (call.connectedAt ?? Date.now())) / 1000));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => window.clearInterval(id);
  }, [call.status, call.connectedAt]);

  useEffect(() => {
    let stream: MediaStream | null = null;
    if (call.status !== 'connected' || call.type !== 'video' || !call.videoEnabled) {
      setCameraError(null);
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Камера недоступна — разговор продолжается голосом.');
      return;
    }

    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: { ideal: call.cameraFacing } },
        audio: false,
      })
      .then((media) => {
        if (cancelled) {
          media.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = media;
        setCameraError(null);
        if (videoRef.current) videoRef.current.srcObject = media;
      })
      .catch(() => {
        if (!cancelled) {
          setCameraError('Нет доступа к камере — продолжаем разговор без видео.');
        }
      });

    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [call.status, call.type, call.videoEnabled, call.cameraFacing]);

  const callTypeLabel = call.type === 'video' ? 'Видеозвонок' : 'Аудиозвонок';
  const isEarpiece = call.audioOutput === 'earpiece';
  const isFrontCamera = call.cameraFacing === 'user';

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-between px-6 py-10 text-center text-white"
      style={{
        background:
          'linear-gradient(180deg, #4da3ff 0%, #1d7fff 52%, #0058d6 100%)',
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`${callTypeLabel} между помощниками`}
    >
      {/* Верхняя часть */}
      <div className="flex flex-col items-center pt-4">
        <p className="text-xs font-semibold text-white/85">
          {callTypeLabel} · голосом, без рингтона
        </p>
        <div className="mt-5 rounded-full bg-white/20 p-2.5">
          <RobotMascot size="lg" />
        </div>
        <h2 className="mt-5 text-3xl font-bold tracking-tight">
          {call.status === 'connected' ? calleeLabel : callerLabel}
        </h2>
        <p className="mt-2 font-mono text-lg font-medium text-white/95 tabular-nums">
          {call.status === 'connected'
            ? formatDuration(elapsedSec)
            : 'Ожидание ответа'}
        </p>
        {call.status === 'connected' && (
          <p className="mt-1 text-xs text-white/85">
            {isEarpiece
              ? 'Внутренний динамик (как обычный телефон)'
              : 'Громкая связь'}
            {call.type === 'video' && call.videoEnabled
              ? ` · ${isFrontCamera ? 'передняя камера' : 'задняя камера'}`
              : ''}
          </p>
        )}
      </div>

      {/* Центр: видео или текст входящего оповещения */}
      <div className="w-full max-w-md">
        {call.status === 'ringing_incoming' && (
          <div className="rounded-3xl bg-white/15 p-5 backdrop-blur-xs">
            <p className="text-sm leading-relaxed text-white">
              {callee.assistantName} озвучил: «{greetingPrefix}с вами хочет связаться{' '}
              {callerLabel}
              {call.type === 'video' ? ' по видеозвонку' : ''}. Ответить?»
            </p>
            <div className="mt-4 text-left">
              <label className="text-xs font-medium text-white/85">
                Если отклонить — что передать:
              </label>
              <select
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 min-h-[44px] w-full rounded-2xl border border-white/30 bg-white px-3 text-sm text-[#0B2242]"
              >
                {DECLINE_REASONS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {call.status === 'connected' && call.type === 'video' && (
          <div className="overflow-hidden rounded-3xl border border-white/25 bg-[#0B2242]/60">
            {call.videoEnabled && !cameraError ? (
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className={`h-52 w-full object-cover ${isFrontCamera ? 'scale-x-[-1]' : ''}`}
              />
            ) : (
              <div className="flex h-40 items-center justify-center px-4 text-xs text-white/85">
                {cameraError ?? 'Видео выключено — идёт аудиоразговор'}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Нижний ряд кнопок */}
      <div className="w-full max-w-lg pb-2">
        {call.status === 'ringing_incoming' ? (
          <div className="grid grid-cols-2 gap-4">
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
        ) : (
          <div className="flex flex-wrap items-start justify-center gap-3 sm:gap-4">
            {/* Громкая связь (по умолчанию) <-> внутренний динамик */}
            <button
              type="button"
              onClick={onToggleAudioOutput}
              className="flex w-16 flex-col items-center gap-1.5"
            >
              <span
                className={`flex h-14 w-14 items-center justify-center rounded-full transition-colors ${
                  isEarpiece
                    ? 'bg-white text-[#0058D6]'
                    : 'bg-white/25 text-white hover:bg-white/35'
                }`}
              >
                {isEarpiece ? (
                  <Ear className="h-6 w-6" />
                ) : (
                  <Volume2 className="h-6 w-6" />
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight text-white">
                {isEarpiece ? 'Внутр.' : 'Громкая'}
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleMic}
              className="flex w-16 flex-col items-center gap-1.5"
            >
              <span
                className={`flex h-14 w-14 items-center justify-center rounded-full transition-colors ${
                  call.micMuted
                    ? 'bg-white text-[#DC2626]'
                    : 'bg-white/25 text-white hover:bg-white/35'
                }`}
              >
                {call.micMuted ? (
                  <MicOff className="h-6 w-6" />
                ) : (
                  <Mic className="h-6 w-6" />
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight text-white">
                Микрофон
              </span>
            </button>

            <button
              type="button"
              onClick={onToggleSpeakerMute}
              className="flex w-16 flex-col items-center gap-1.5"
            >
              <span
                className={`flex h-14 w-14 items-center justify-center rounded-full transition-colors ${
                  call.speakerMuted
                    ? 'bg-white text-[#DC2626]'
                    : 'bg-white/25 text-white hover:bg-white/35'
                }`}
              >
                {call.speakerMuted ? (
                  <VolumeX className="h-6 w-6" />
                ) : (
                  <Volume2 className="h-6 w-6" />
                )}
              </span>
              <span className="text-[11px] font-medium leading-tight text-white">
                Звук
              </span>
            </button>

            {call.type === 'video' && (
              <>
                <button
                  type="button"
                  onClick={onToggleCameraFacing}
                  className="flex w-16 flex-col items-center gap-1.5"
                >
                  <span className="flex h-14 w-14 items-center justify-center rounded-full bg-white/25 text-white transition-colors hover:bg-white/35">
                    <SwitchCamera className="h-6 w-6" />
                  </span>
                  <span className="text-[11px] font-medium leading-tight text-white">
                    {isFrontCamera ? 'Передн.' : 'Задн.'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onToggleVideo}
                  className="flex w-16 flex-col items-center gap-1.5"
                >
                  <span
                    className={`flex h-14 w-14 items-center justify-center rounded-full transition-colors ${
                      !call.videoEnabled
                        ? 'bg-white text-[#0058D6]'
                        : 'bg-white/25 text-white hover:bg-white/35'
                    }`}
                  >
                    {call.videoEnabled ? (
                      <Video className="h-6 w-6" />
                    ) : (
                      <VideoOff className="h-6 w-6" />
                    )}
                  </span>
                  <span className="text-[11px] font-medium leading-tight text-white">
                    Видео
                  </span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onEnd}
              className="flex w-16 flex-col items-center gap-1.5"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[#EF4444] text-white shadow-lg hover:bg-[#DC2626]">
                <PhoneOff className="h-6 w-6" />
              </span>
              <span className="text-[11px] font-medium leading-tight text-white">
                Завершить
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
