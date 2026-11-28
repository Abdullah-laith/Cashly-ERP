'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Undo2, X } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';

type UndoAction = () => Promise<void> | void;
type UndoState = { message: string; undo: UndoAction; expiresAt: number } | null;
type UndoContextValue = { showUndo: (message: string, undo: UndoAction) => void };
const UndoContext = createContext<UndoContextValue | null>(null);

export function UndoToastProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<UndoState>(null);
  const [remaining, setRemaining] = useState(100);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interval = useRef<ReturnType<typeof setInterval> | null>(null);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (interval.current) clearInterval(interval.current);
    timer.current = null; interval.current = null; setState(null); setRemaining(0);
  }, []);

  const showUndo = useCallback((message: string, undo: UndoAction) => {
    clear();
    const expiresAt = Date.now() + 10000;
    setState({ message, undo, expiresAt }); setRemaining(100);
    interval.current = setInterval(() => {
      const value = Math.max(0, ((expiresAt - Date.now()) / 10000) * 100);
      setRemaining(value);
      if (value <= 0) clear();
    }, 100);
    timer.current = setTimeout(clear, 10000);
  }, [clear]);

  const runUndo = useCallback(async () => {
    if (!state) return;
    const action = state.undo;
    clear();
    await action();
    soundEngine.playSave();
  }, [clear, state]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z' && state) {
        event.preventDefault(); void runUndo();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [runUndo, state]);

  const value = useMemo(() => ({ showUndo }), [showUndo]);
  return <UndoContext.Provider value={value}>{children}{state && <div dir="rtl" className="fixed bottom-5 left-5 z-[100] w-[min(420px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-orange-200 bg-white shadow-2xl"><div className="flex items-center gap-3 p-4"><Undo2 className="h-5 w-5 shrink-0 text-orange-500" /><p className="flex-1 text-sm font-semibold text-slate-800">{state.message}</p><button type="button" onClick={() => void runUndo()} className="rounded-xl bg-orange-500 px-4 py-2 text-sm font-bold text-white shadow-lg shadow-orange-500/20 hover:bg-orange-600">تراجع</button><button type="button" aria-label="إغلاق" onClick={clear} className="text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button></div><div className="h-1.5 bg-orange-100"><div className="h-full bg-gradient-to-l from-orange-500 to-amber-400 transition-[width] duration-100" style={{ width: `${remaining}%` }} /></div></div>}</UndoContext.Provider>;
}

export function useUndoToast() {
  const context = useContext(UndoContext);
  if (!context) throw new Error('useUndoToast must be used inside UndoToastProvider');
  return context;
}
