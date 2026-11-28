'use client';

import { useEffect, useRef } from 'react';
import { soundEngine } from '@/lib/sound-engine';

export default function GlobalSoundProvider({ children }: { children: React.ReactNode }) {
  const lastInteraction = useRef(0);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const touchMoved = useRef(false);

  useEffect(() => {
    const onTouchStart = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch) return;
      touchStart.current = { x: touch.clientX, y: touch.clientY };
      touchMoved.current = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      const start = touchStart.current;
      if (!touch || !start) return;
      if (Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > 8) touchMoved.current = true;
    };
    const resetTouch = () => { touchStart.current = null; };
    const onClick = (event: MouseEvent) => {
      if (touchMoved.current) {
        event.preventDefault();
        event.stopPropagation();
        touchMoved.current = false;
        return;
      }
      const target = event.target as HTMLElement | null;
      const interactive = target?.closest('button, a, [role="button"]');
      if (!interactive || (interactive as HTMLButtonElement).disabled) return;
      if (interactive.getAttribute('data-sound') === 'custom' || soundEngine.isCustomSoundRecent()) return;
      const now = Date.now();
      if (now - lastInteraction.current < 45) return;
      lastInteraction.current = now;
      soundEngine.playTap();
    };

    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    document.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    document.addEventListener('touchend', resetTouch, true);
    document.addEventListener('touchcancel', resetTouch, true);
    document.addEventListener('click', onClick, true);
    return () => {
      document.removeEventListener('touchstart', onTouchStart, true);
      document.removeEventListener('touchmove', onTouchMove, true);
      document.removeEventListener('touchend', resetTouch, true);
      document.removeEventListener('touchcancel', resetTouch, true);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  return children;
}
