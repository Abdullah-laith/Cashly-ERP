'use client';

import { useCallback, useSyncExternalStore } from 'react';
import { createPeriodSelection, isMonthKey, localDateKey, type PeriodSelection } from '@/lib/month-selection';

const STORAGE_KEY = 'cashly:period';
const MODES = new Set(['daily', 'monthly', 'yearly', 'custom', 'all']);
type Stored = { selection: PeriodSelection; followsNow: boolean };

const listeners = new Set<() => void>();
const serverSnapshot = createPeriodSelection(new Date(), 'monthly');
let cache: { raw: string | null; day: string; value: PeriodSelection } | null = null;

// "Today / this month / this year" keeps following the calendar; any other pick stays fixed.
const isCurrent = (selection: PeriodSelection) => {
  const now = createPeriodSelection(new Date(), selection.mode);
  if (selection.mode === 'daily') return selection.date === now.date;
  if (selection.mode === 'monthly') return selection.month === now.month;
  if (selection.mode === 'yearly') return selection.year === now.year;
  return false;
};

const isSelection = (value: unknown): value is PeriodSelection => {
  const selection = value as PeriodSelection | null;
  return Boolean(selection && MODES.has(selection.mode) && isMonthKey(selection.month) && /^\d{4}-\d{2}-\d{2}$/.test(selection.date) && Number.isInteger(selection.year));
};

function read(): PeriodSelection {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  const day = localDateKey();
  if (cache && cache.raw === raw && cache.day === day) return cache.value;
  let value = createPeriodSelection(new Date(), 'monthly');
  try {
    const stored = raw ? JSON.parse(raw) as Stored : null;
    if (stored && isSelection(stored.selection)) value = stored.followsNow ? createPeriodSelection(new Date(), stored.selection.mode) : stored.selection;
  } catch { /* corrupt value: fall back to this month */ }
  cache = { raw, day, value };
  return value;
}

function write(selection: PeriodSelection) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ selection, followsNow: isCurrent(selection) } satisfies Stored));
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => { listeners.delete(listener); window.removeEventListener('storage', listener); };
}

/** The period picked on any page, shared by every page and kept across reloads and tabs. */
export function useSharedPeriod() {
  const selection = useSyncExternalStore(subscribe, read, () => serverSnapshot);
  const setSelection = useCallback((next: PeriodSelection | ((current: PeriodSelection) => PeriodSelection)) => write(typeof next === 'function' ? next(read()) : next), []);
  return [selection, setSelection] as const;
}
