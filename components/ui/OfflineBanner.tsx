'use client';

import { useEffect, useState } from 'react';
import { WifiOff, Wifi } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';

export default function OfflineBanner() {
  const [online, setOnline] = useState(true);
  const [restored, setRestored] = useState(false);

  useEffect(() => {
    setOnline(navigator.onLine);
    const handleOffline = () => {
      setOnline(false);
      setRestored(false);
      soundEngine.playError();
    };
    const handleOnline = () => {
      setOnline(true);
      setRestored(true);
      window.setTimeout(() => setRestored(false), 3500);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  if (online && !restored) return null;

  return (
    <div role="status" aria-live="polite" dir="rtl" className={`sticky top-0 z-50 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold shadow-sm ${online ? 'bg-emerald-600 text-white' : 'bg-rose-600 text-white'}`}>
      {online ? <Wifi className="h-4 w-4" /> : <WifiOff className="h-4 w-4" />}
      <span>{online ? 'تمت استعادة الاتصال' : 'لا يوجد اتصال بالإنترنت — تأكد من الشبكة قبل حفظ أي فاتورة'}</span>
    </div>
  );
}
