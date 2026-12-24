import { useState } from 'react';
import { Bot } from 'lucide-react';

interface RobotMascotProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Точный образ робота, вырезанный из присланного пользователем образца
 * (`образец_внешнего_вида/01_главная.png`), с безопасным резервным значком.
 */
export function RobotMascot({ size = 'md', className = '' }: RobotMascotProps) {
  const [failed, setFailed] = useState(false);

  const dimension =
    size === 'sm' ? 'h-11 w-11' : size === 'lg' ? 'h-24 w-24' : 'h-16 w-16';

  if (failed) {
    return (
      <span
        className={`flex shrink-0 items-center justify-center rounded-full bg-[#DCEBFF] text-[#0E7BFF] ${dimension} ${className}`}
        aria-hidden="true"
      >
        <Bot className={size === 'lg' ? 'h-12 w-12' : 'h-6 w-6'} />
      </span>
    );
  }

  return (
    <span
      className={`block shrink-0 overflow-hidden rounded-full border-2 border-white bg-[#F0F7FF] shadow-[0_6px_18px_rgba(14,96,204,0.16)] ${dimension} ${className}`}
    >
      <img
        src="/assets/robot_avatar.png"
        alt="Ваш Помощник"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full scale-110 object-cover"
      />
    </span>
  );
}
