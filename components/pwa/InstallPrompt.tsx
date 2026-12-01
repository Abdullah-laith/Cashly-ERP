'use client';

import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';

type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

export default function InstallPrompt() {
  const [installEvent, setInstallEvent] = useState<InstallEvent | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (window.matchMedia('(display-mode: standalone)').matches || (window.navigator as Navigator & { standalone?: boolean }).standalone) return;
    const onBeforeInstall = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as InstallEvent);
      setVisible(true);
    };
    const onInstalled = () => { setInstallEvent(null); setVisible(false); };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (!visible || !installEvent) return null;
  const install = async () => {
    await installEvent.prompt();
    const choice = await installEvent.userChoice;
    if (choice.outcome === 'accepted') setVisible(false);
    setInstallEvent(null);
  };

  return <div dir="rtl" className="fixed bottom-4 left-4 z-50 flex max-w-sm items-center gap-3 rounded-2xl border border-orange-500/40 bg-[#111C2E] p-3 shadow-xl"><Download className="h-5 w-5 shrink-0 text-orange-500" /><div className="min-w-0 flex-1"><p className="text-sm font-bold text-slate-100">ثبّت Cashly</p><p className="text-xs text-slate-400">افتح لوحة التحكم بسرعة من سطح المكتب أو الهاتف.</p></div><button type="button" onClick={() => void install()} className="rounded-xl bg-orange-500/150 px-3 py-2 text-xs font-bold text-white hover:bg-orange-600">تثبيت التطبيق</button><button type="button" aria-label="إغلاق" onClick={() => setVisible(false)} className="rounded-lg p-1 text-slate-400 hover:bg-[#18263D]"><X className="h-4 w-4" /></button></div>;
}
