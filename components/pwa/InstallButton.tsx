'use client';

import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

// Reads the install event captured early by the inline script in app/layout.tsx. Shows only while the browser says the app is installable (Chrome/Edge on Windows) and it isn't already installed.
export default function InstallButton() {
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

  return <button type="button" aria-label="تثبيت التطبيق على الجهاز" title="تثبيت التطبيق على الجهاز" onClick={() => void install()} className="icon-button"><Download className="h-4 w-4" strokeWidth={1.8} /></button>;
}
