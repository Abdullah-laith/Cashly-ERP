'use client';

import { useEffect, useRef } from 'react';
import { soundEngine } from '@/lib/sound-engine';

export default function GlobalSoundProvider({ children }: { children: React.ReactNode }) {
  const lastInteraction = useRef(0);

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const interactive = target?.closest('button, a, [role="button"]');
      if (!interactive || (interactive as HTMLButtonElement).disabled) return;
      if (interactive.getAttribute('data-sound') === 'custom' || soundEngine.isCustomSoundRecent()) return;
      const now = Date.now();
      if (now - lastInteraction.current < 45) return;
      lastInteraction.current = now;
      soundEngine.playTap();
    };

    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);

  return children;
}
