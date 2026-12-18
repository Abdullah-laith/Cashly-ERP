'use client';

import { useEffect, useState } from 'react';
import { MonitorDown } from 'lucide-react';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

// Open separately so a cashier can keep an unfinished invoice on screen.
export default function InstallButton() {
  return (
    <a href="/download" target="_blank" rel="noopener noreferrer" aria-label="تحميل تطبيق ويندوز"
      title="تحميل تطبيق ويندوز" className="icon-button windows-download print:hidden">
      <MonitorDown className="h-5 w-5" aria-hidden />
    </a>
  );
}

export function WebShortcutButton() {
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);

  useEffect(() => {
    if (window.matchMedia('(display-mode: standalone)').matches) return;
    const sync = () => setInstallEvent((window as Window & { __pwaInstall?: InstallEvent | null }).__pwaInstall ?? null);
    sync();
    window.addEventListener('pwa-installable', sync);
    return () => window.removeEventListener('pwa-installable', sync);
  }, []);

  if (!installEvent) return null;
  const install = async () => {
    await installEvent.prompt();
    await installEvent.userChoice;
    (window as Window & { __pwaInstall?: InstallEvent | null }).__pwaInstall = null;
    setInstallEvent(null);
  };

  return <button type="button" onClick={() => void install()} className="button button-outline full mt-4">تثبيت نسخة الويب على هذا الجهاز</button>;
}
