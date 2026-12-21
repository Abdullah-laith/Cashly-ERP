'use client';
import { useEffect, useState, useMemo } from 'react';
import { Star } from 'lucide-react';
import { paperSize, type PaperSize } from '@/lib/receipt-paper';

export function PaperPicker() {
  const [size, choose] = useState<PaperSize>('A4');
  const [error, warn] = useState(false);
  useEffect(() => {
    const refresh = () => choose(paperSize());
    refresh();
    window.addEventListener('cashly-paper', refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('cashly-paper', refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return (
    <label className="flex items-center justify-between gap-2 text-xs text-slate-300 print:hidden">
      ورق الفاتورة
      <select
        title="اختر نفس عرض الورق في إعدادات الطابعة"
        aria-label="ورق الفاتورة"
        className="pos-field h-8 px-2"
        value={size}
        onChange={(e) => {
          try {
            localStorage.setItem('cashly-paper', e.target.value);
            window.dispatchEvent(new Event('cashly-paper'));
            warn(false);
          } catch {
            warn(true);
          }
        }}
      >
        <option value="A4">A4</option>
        <option value="80">حراري 80 مم</option>
        <option value="58">حراري 58 مم</option>
      </select>
      {error && <span role="alert">تعذر حفظ المقاس</span>}
    </label>
  );
}

type Picks = { pins: string[]; recent: string[][] };
const empty: Picks = { pins: [], recent: [] };
export function usePicks(org?: string | null, actor?: string | null) {
  const key = org && actor ? 'cashly-picks:' + org + ':' + actor : '';
  const [saved, set] = useState({ key: '', picks: empty });
  const picks = key === saved.key ? saved.picks : empty;
  useEffect(() => {
    try {
      const p = JSON.parse(localStorage.getItem(key) || 'null');
      if (Array.isArray(p?.pins) && Array.isArray(p?.recent) && p.recent.every(Array.isArray))
        set({ key, picks: p });
    } catch {
      /* Ignore invalid preferences. */
    }
  }, [key]);
  function save(next: Picks) {
    if (!key) return;
    set({ key, picks: next });
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep preferences for this session. */
    }
  }
  const rank = useMemo(() => {
    const scores = new Map<string, number>();
    for (const ids of picks.recent) for (const id of ids) scores.set(id, (scores.get(id) || 0) + 1);
    for (const id of picks.pins) scores.set(id, 100);
    return (id: string) => scores.get(id) || 0;
  }, [picks]);
  return {
    rank,
    record: (ids: string[]) => save({ ...picks, recent: [ids, ...picks.recent].slice(0, 30) }),
    star: (id: string, name: string) => {
      const pinned = picks.pins.includes(id);
      return (
        <button
          type="button"
          aria-pressed={pinned}
          aria-label={'تثبيت ' + name}
          title="تثبيت في أول القائمة"
          className="absolute bottom-1 left-1 z-10 grid h-9 w-9 place-items-center rounded-full text-slate-400 hover:bg-white/10 aria-pressed:text-orange-400"
          onClick={() =>
            save({ ...picks, pins: pinned ? picks.pins.filter((i) => i !== id) : [...picks.pins, id] })
          }
        >
          <Star size={17} fill={pinned ? 'currentColor' : 'none'} />
        </button>
      );
    },
  };
}
