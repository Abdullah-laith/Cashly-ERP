'use client';

import { useState } from 'react';

/** How many rows of a long list to draw. Goes back to the start when `resetKey` (filter, search, period) changes. */
export function useShown(first: number, resetKey: string) {
  const [state, setState] = useState({ key: resetKey, count: first });
  const count = state.key === resetKey ? state.count : first;
  return { count, more: () => setState({ key: resetKey, count: count + 50 }) };
}

export function ShowMore({ total, count, more }: { total: number; count: number; more: () => void }) {
  if (total <= count) return null;
  return <button type="button" onClick={more} className="no-print w-full border-t border-white/[0.07] px-4 py-3 text-sm font-semibold text-slate-300 transition-colors hover:bg-white/[0.04] hover:text-slate-100">
    عرض المزيد <span className="font-normal tabular-nums text-slate-400">(باقي {(total - count).toLocaleString('en-US')})</span>
  </button>;
}
