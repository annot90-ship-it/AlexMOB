import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Check, Mic, RotateCcw, X } from 'lucide-react';
import type { FloatingButtonConfig } from '../types';
import { DEFAULT_FLOATING_BUTTON_CONFIG } from '../utils/accessibility';

interface FloatingButtonPositionModalProps {
  config: FloatingButtonConfig;
  onSave: (next: FloatingButtonConfig) => void;
  onClose: () => void;
}

const BTN_SIZE = 56;

export function FloatingButtonPositionModal({
  config,
  onSave,
  onClose,
}: FloatingButtonPositionModalProps) {
  const [xPercent, setXPercent] = useState(config.xPercent);
  const [yPercent, setYPercent] = useState(config.yPercent);
  const [previewIdle, setPreviewIdle] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
  } | null>(null);

  const getBounds = () => {
    const w = typeof window !== 'undefined' ? window.innerWidth : 390;
    const h = typeof window !== 'undefined' ? window.innerHeight : 844;
    return {
      maxLeft: Math.max(1, w - BTN_SIZE),
      maxTop: Math.max(1, h - BTN_SIZE),
    };
  };

  const { maxLeft, maxTop } = getBounds();
  const leftPx = Math.round((xPercent / 100) * maxLeft);
  const topPx = Math.round((yPercent / 100) * maxTop);

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startLeft: leftPx,
      startTop: topPx,
    };
    setPreviewIdle(false);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    e.preventDefault();
    const bounds = getBounds();
    const nextLeft = Math.min(
      bounds.maxLeft,
      Math.max(0, d.startLeft + (e.clientX - d.startClientX))
    );
    const nextTop = Math.min(
      bounds.maxTop,
      Math.max(0, d.startTop + (e.clientY - d.startClientY))
    );
    setXPercent(Math.round((nextLeft / bounds.maxLeft) * 100));
    setYPercent(Math.round((nextTop / bounds.maxTop) * 100));
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
  };

  const currentOpacity = previewIdle
    ? Math.max(0.08, config.idleOpacity / 100)
    : 1;

  return (
    <div
      className="fixed inset-0 z-50 select-none overflow-hidden bg-[#0B2242]/55 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Изменить расположение плавающей кнопки микрофона"
    >
      {/* Лёгкая сетка-подсказка, чтобы удобно выровнять кнопку в любом месте экрана */}
      <div
        className="pointer-events-none absolute inset-0 opacity-25"
        style={{
          backgroundImage:
            'linear-gradient(to right, rgba(255,255,255,0.35) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.35) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />

      {/* Информационная панель сверху */}
      <div className="pointer-events-auto relative z-10 mx-auto mt-5 flex max-w-md flex-col gap-3 rounded-[1.75rem] border border-white/25 bg-white/95 px-5 py-4 text-center shadow-2xl">
        <div>
          <h2 className="text-base font-bold text-[#0B2242]">
            Перетащите синюю кнопку в любое место
          </h2>
          <p className="mt-1 text-xs text-[#4A6B94]">
            Прилипание к краю отключено — кнопка останется точно там, где вы её поставите.
          </p>
          <p className="mt-1.5 font-mono text-xs font-semibold text-[#0E7BFF] tabular-nums">
            Позиция: X {xPercent}% · Y {yPercent}% · Прозрачность в покое {config.idleOpacity}%
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewIdle((v) => !v)}
            className="min-h-[38px] rounded-xl border border-[#C9E0FF] bg-[#F5F9FF] px-3 text-xs font-semibold text-[#31527A] hover:bg-[#EAF3FF]"
          >
            {previewIdle ? 'Показать ярко' : 'Проверить прозрачность'}
          </button>
          <button
            type="button"
            onClick={() => {
              setXPercent(DEFAULT_FLOATING_BUTTON_CONFIG.xPercent);
              setYPercent(DEFAULT_FLOATING_BUTTON_CONFIG.yPercent);
            }}
            aria-label="Сбросить позицию по умолчанию"
            className="inline-flex min-h-[38px] items-center gap-1 rounded-xl border border-[#C9E0FF] bg-white px-3 text-xs font-semibold text-[#4A6B94] hover:bg-[#F5F9FF]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Сброс
          </button>
        </div>

        <div className="flex items-center justify-center gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#DCEBFF] bg-[#F5F9FF] px-4 text-sm font-semibold text-[#4A6B94] hover:bg-[#EAF3FF]"
          >
            <X className="h-4 w-4" />
            Отмена
          </button>
          <button
            type="button"
            onClick={() => onSave({ ...config, xPercent, yPercent })}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#0E7BFF] px-4 text-sm font-semibold text-white shadow-md hover:bg-[#0066E6]"
          >
            <Check className="h-4 w-4" />
            Сохранить
          </button>
        </div>
      </div>

      {/* Сама перетаскиваемая синяя кнопка микрофона на реальном экране */}
      <button
        type="button"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        aria-label="Синяя плавающая кнопка микрофона — перетащите на нужное место"
        style={{
          position: 'fixed',
          left: `${leftPx}px`,
          top: `${topPx}px`,
          width: `${BTN_SIZE}px`,
          height: `${BTN_SIZE}px`,
          opacity: currentOpacity,
          touchAction: 'none',
        }}
        className="z-20 flex cursor-grab items-center justify-center rounded-full border-2 border-white bg-[#0E7BFF] text-white shadow-[0_8px_24px_rgba(14,123,255,0.45)] transition-opacity duration-300 active:cursor-grabbing"
      >
        <Mic className="pointer-events-none h-6 w-6" strokeWidth={2.2} />
      </button>
    </div>
  );
}
