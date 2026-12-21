import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';

export function useRegistrations(adminId?: string) {
  const key = adminId ? 'cashly:registrations:' + adminId : '';
  const [notice, setNotice] = useState<{key: string; latest: string; count: number}>();
  useEffect(() => {
    if (!key) return;
    let live = true, running = false;
    async function refresh() {
      if (running || document.hidden || !navigator.onLine) return;
      running = true;
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || session.user.id !== adminId || !live) return;
        const response = await fetch('/api/admin/organizations?registrations=recent', {
          cache: 'no-store', headers: { Authorization: 'Bearer ' + session.access_token }
        });
        if (!response.ok) return;
        const { registrations } = await response.json() as { registrations: string[] };
        if (!live || !registrations.length) return;
        const seen = localStorage.getItem(key);
        const latest = registrations[0];
        if (!seen) localStorage.setItem(key, latest);
        setNotice({ key, latest, count: seen ? registrations.filter(time => time > seen).length : 0 });
      } catch { /* Retry when online. */ }
      finally { running = false; }
    }
    void refresh();
    const timer = window.setInterval(refresh, 300000);
    const events = ['online', 'focus', 'check-invoice-reviews'];
    events.forEach(name => window.addEventListener(name, refresh));
    return () => {
      live = false;
      clearInterval(timer);
      events.forEach(name => window.removeEventListener(name, refresh));
    };
  }, [adminId, key]);
  const current = notice?.key === key ? notice : undefined;
  function markSeen() {
    if (current) {
      localStorage.setItem(key, current.latest);
      setNotice(undefined);
    }
  }
  return { count: current?.count ?? 0, markSeen };
}
