import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';

export type ToggleSwitchSize = 'sm' | 'md' | 'lg';

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  size?: ToggleSwitchSize;
  ariaLabel: string;
  title?: string;
  onLabel?: string;
  offLabel?: string;
  disabled?: boolean;
}

const SIZE_CONFIG: Record<
  ToggleSwitchSize,
  {
    width: number;
    height: number;
    thumb: number;
    pad: number;
    textClass: string;
  }
> = {
  sm: { width: 78, height: 32, thumb: 24, pad: 4, textClass: 'text-[10px] tracking-tight' },
  md: { width: 88, height: 34, thumb: 26, pad: 4, textClass: 'text-[10px] tracking-wide' },
  lg: { width: 102, height: 40, thumb: 32, pad: 4, textClass: 'text-[11px] tracking-wide' },
};

export function ToggleSwitch({
  checked,
  onChange,
  size = 'md',
  ariaLabel,
  title,
  onLabel = 'ВКЛ',
  offLabel = 'ВЫКЛ',
  disabled = false,
}: ToggleSwitchProps) {
  const cfg = SIZE_CONFIG[size];
  const maxOffset = cfg.width - cfg.thumb - cfg.pad * 2;

  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const pointerRef = useRef<{
    pointerId: number;
    startX: number;
    startOffset: number;
    moved: boolean;
  } | null>(null);

  const currentOffset = dragOffset !== null ? dragOffset : checked ? maxOffset : 0;
  const visualOn = dragOffset !== null ? dragOffset >= maxOffset / 2 : checked;

  const handlePointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    pointerRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startOffset: checked ? maxOffset : 0,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Игнорируем, если браузер не поддерживает захват указателя.
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = pointerRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    if (Math.abs(dx) > 4) {
      drag.moved = true;
    }
    if (drag.moved) {
      const clamped = Math.max(0, Math.min(maxOffset, drag.startOffset + dx));
      setDragOffset(clamped);
    }
  };

  const finishPointer = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = pointerRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    pointerRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Игнорируем.
    }
    const finalOffset =
      dragOffset !== null
        ? dragOffset
        : Math.max(0, Math.min(maxOffset, drag.startOffset + (e.clientX - drag.startX)));
    setDragOffset(null);
    if (disabled) return;
    if (drag.moved) {
      const next = finalOffset >= maxOffset / 2;
      if (next !== checked) onChange(next);
    } else {
      onChange(!checked);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onChange(!checked);
    } else if (e.key === 'ArrowRight' && !checked) {
      e.preventDefault();
      onChange(true);
    } else if (e.key === 'ArrowLeft' && checked) {
      e.preventDefault();
      onChange(false);
    }
  };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointer}
      onPointerCancel={finishPointer}
      onKeyDown={handleKeyDown}
      style={{ width: cfg.width, height: cfg.height }}
      className={`relative inline-flex shrink-0 select-none touch-none items-center rounded-full p-1 shadow-inner transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0E7BFF] disabled:cursor-not-allowed disabled:opacity-50 ${
        visualOn ? 'bg-[#1DA955]' : 'bg-[#A6B4C6]'
      }`}
    >
      <span
        aria-hidden="true"
        style={{
          left: cfg.pad + 4,
          right: cfg.thumb + cfg.pad + 2,
        }}
        className={`pointer-events-none absolute text-center font-bold uppercase text-white transition-opacity duration-150 ${cfg.textClass} ${
          visualOn ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {onLabel}
      </span>
      <span
        aria-hidden="true"
        style={{
          left: cfg.thumb + cfg.pad + 2,
          right: cfg.pad + 4,
        }}
        className={`pointer-events-none absolute text-center font-bold uppercase text-white transition-opacity duration-150 ${cfg.textClass} ${
          visualOn ? 'opacity-0' : 'opacity-100'
        }`}
      >
        {offLabel}
      </span>
      <span
        aria-hidden="true"
        style={{
          width: cfg.thumb,
          height: cfg.thumb,
          transform: `translateX(${currentOffset}px)`,
        }}
        className={`pointer-events-none relative z-10 block rounded-full bg-white shadow-[0_2px_6px_rgba(11,34,66,0.22)] ${
          dragOffset !== null ? '' : 'transition-transform duration-200 ease-out'
        }`}
      />
    </button>
  );
}
