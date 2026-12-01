'use client';

import { useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export type PeriodMode = 'daily' | 'monthly' | 'yearly' | 'custom' | 'all';
export type PeriodSelection = {
  mode: PeriodMode;
  date: string;
  month: string;
  year: number;
  startDate: string;
  endDate: string;
};

const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const baghdadParts = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: BAGHDAD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  return Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)])) as { year: number; month: number; day: number };
};

export const localDateKey = (date = new Date()) => {
  const { year, month, day } = baghdadParts(date);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

export const baghdadDateRange = (dateKey: string) => {
  const start = new Date(`${dateKey}T00:00:00+03:00`);
  const end = new Date(`${dateKey}T23:59:59.999+03:00`);
  return { start, end };
};

export const createPeriodSelection = (date = new Date(), mode: PeriodMode = 'daily'): PeriodSelection => ({
  mode,
  date: localDateKey(date),
  month: `${baghdadParts(date).year}-${String(baghdadParts(date).month).padStart(2, '0')}`,
  year: baghdadParts(date).year,
  startDate: localDateKey(date),
  endDate: localDateKey(date),
});

export function periodRange(selection: PeriodSelection) {
  if (selection.mode === 'all') return null;
  if (selection.mode === 'custom') {
    if (!selection.startDate || !selection.endDate) return null;
    return { start: new Date(`${selection.startDate}T00:00:00+03:00`), end: new Date(`${selection.endDate}T23:59:59.999+03:00`) };
  }
  if (selection.mode === 'daily') {
    return baghdadDateRange(selection.date);
  }
  if (selection.mode === 'monthly') {
    const [year, month] = selection.month.split('-').map(Number);
    const monthKey = `${year}-${String(month).padStart(2, '0')}`;
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { start: new Date(`${monthKey}-01T00:00:00+03:00`), end: new Date(`${monthKey}-${String(days).padStart(2, '0')}T23:59:59.999+03:00`) };
  }
  return { start: new Date(`${selection.year}-01-01T00:00:00+03:00`), end: new Date(`${selection.year}-12-31T23:59:59.999+03:00`) };
}

const monthFormatter = new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric', timeZone: BAGHDAD_TIME_ZONE });
const dayFormatter = new Intl.DateTimeFormat('ar-IQ', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: BAGHDAD_TIME_ZONE });
const modes: Array<[PeriodMode, string]> = [['daily', 'يومي'], ['monthly', 'شهري'], ['yearly', 'سنوي'], ['custom', 'فترة مخصصة'], ['all', 'الكل']];

export function PeriodNavigator({ value, onChange, className }: { value: PeriodSelection; onChange: (value: PeriodSelection) => void; className?: string }) {
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const currentDate = useMemo(() => new Date(), []);
  const todayKey = localDateKey(currentDate);
  const selectedDate = useMemo(() => new Date(`${value.date}T00:00:00+03:00`), [value.date]);
  const [selectedYear, selectedMonth] = value.month.split('-').map(Number);
  const monthDate = new Date(`${selectedYear || currentDate.getFullYear()}-${String(selectedMonth || baghdadParts(currentDate).month).padStart(2, '0')}-01T00:00:00+03:00`);
  const monthNames = useMemo(() => Array.from({ length: 12 }, (_, index) => new Intl.DateTimeFormat('ar-IQ', { month: 'long' }).format(new Date(2020, index, 1))), []);
  const update = (patch: Partial<PeriodSelection>) => onChange({ ...value, ...patch });
  const shiftDate = (amount: number) => {
    const next = new Date(selectedDate);
    next.setDate(next.getDate() + amount);
    const date = localDateKey(next);
    update({ date, startDate: date, endDate: date });
  };
  const shiftMonth = (amount: number) => {
    const next = new Date(monthDate.getFullYear(), monthDate.getMonth() + amount, 1);
    update({ month: `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}` });
  };
  const monthLabel = monthFormatter.format(monthDate);
  const dayLabel = value.date ? dayFormatter.format(selectedDate) : 'اختر يوماً';

  return <section className={cn('rounded-2xl border border-[#263752] bg-[#111C2E] p-3 shadow-sm', className)} dir="rtl" aria-label="اختيار الفترة الزمنية">
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[#18263D] p-1" role="tablist" aria-label="نمط الفترة">
        {modes.map(([mode, label]) => <button key={mode} type="button" role="tab" aria-selected={value.mode === mode} onClick={() => { update({ mode }); if (mode === 'custom' && !value.startDate) update({ mode, startDate: todayKey, endDate: todayKey }); }} className={cn('rounded-lg px-3 py-2 text-sm font-semibold transition', value.mode === mode ? 'bg-orange-500/150 text-white shadow-sm' : 'text-slate-300 hover:bg-orange-500/15 hover:text-orange-700')}>{label}</button>)}
      </div>
      {value.mode === 'daily' && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300 hover:text-orange-600" onClick={() => shiftDate(-1)} aria-label="اليوم السابق"><ChevronRight className="h-4 w-4" /></button>
        <label className="relative flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-[#263752] px-3 text-sm font-semibold text-slate-300 hover:border-orange-300"><CalendarDays className="h-4 w-4 text-orange-500" /><span>{dayLabel}</span><input type="date" value={value.date} onChange={event => { const date = event.target.value; update({ date, startDate: date, endDate: date }); }} className="absolute inset-0 cursor-pointer opacity-0" aria-label="اختيار يوم" /></label>
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300 hover:text-orange-600 disabled:cursor-not-allowed disabled:opacity-40" onClick={() => shiftDate(1)} disabled={value.date >= todayKey} aria-label="اليوم التالي"><ChevronLeft className="h-4 w-4" /></button>
        {value.date !== todayKey && <><button type="button" className="rounded-lg border border-[#263752] px-3 py-2 text-xs font-semibold text-slate-300 hover:border-orange-300 hover:text-orange-600" onClick={() => { const yesterday = new Date(currentDate); yesterday.setDate(yesterday.getDate() - 1); const date = localDateKey(yesterday); update({ date, startDate: date, endDate: date }); }}>أمس</button><button type="button" className="rounded-lg bg-orange-500/15 px-3 py-2 text-xs font-semibold text-orange-700 hover:bg-orange-100" onClick={() => update({ date: todayKey, startDate: todayKey, endDate: todayKey })}>اليوم</button></>}
      </div>}
      {value.mode === 'monthly' && <div className="relative flex items-center gap-2">
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300 hover:text-orange-600" onClick={() => shiftMonth(-1)} aria-label="الشهر السابق"><ChevronRight className="h-4 w-4" /></button>
        <button type="button" className="min-w-40 rounded-lg border border-[#263752] px-4 py-2 text-sm font-semibold text-slate-300 hover:border-orange-300" onClick={() => setMonthPickerOpen(open => !open)}>{monthLabel}</button>
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300 hover:text-orange-600" onClick={() => shiftMonth(1)} aria-label="الشهر التالي"><ChevronLeft className="h-4 w-4" /></button>
        {monthPickerOpen && <div className="absolute right-0 top-11 z-20 w-72 rounded-xl border border-[#263752] bg-[#111C2E] p-3 shadow-xl"><div className="mb-2 flex items-center justify-between"><button type="button" onClick={() => update({ month: `${selectedYear - 1}-${String(selectedMonth).padStart(2, '0')}` })} className="rounded p-1 text-slate-400 hover:bg-orange-500/15"><ChevronRight className="h-4 w-4" /></button><strong className="text-sm">{selectedYear}</strong><button type="button" onClick={() => update({ month: `${selectedYear + 1}-${String(selectedMonth).padStart(2, '0')}` })} className="rounded p-1 text-slate-400 hover:bg-orange-500/15"><ChevronLeft className="h-4 w-4" /></button></div><div className="grid grid-cols-3 gap-1">{monthNames.map((name, index) => <button type="button" key={name} onClick={() => { update({ month: `${selectedYear}-${String(index + 1).padStart(2, '0')}` }); setMonthPickerOpen(false); }} className={cn('rounded-lg px-2 py-2 text-xs', index + 1 === selectedMonth ? 'bg-orange-500/150 font-bold text-white' : 'text-slate-300 hover:bg-orange-500/15 hover:text-orange-700')}>{name}</button>)}</div></div>}
      </div>}
      {value.mode === 'yearly' && <div className="flex items-center gap-2"><button type="button" onClick={() => update({ year: value.year - 1 })} className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300" aria-label="السنة السابقة"><ChevronRight className="h-4 w-4" /></button><span className="min-w-20 text-center text-lg font-bold tabular-nums">{value.year}</span><button type="button" onClick={() => update({ year: value.year + 1 })} className="grid h-9 w-9 place-items-center rounded-lg border border-[#263752] text-slate-300 hover:border-orange-300" aria-label="السنة التالية"><ChevronLeft className="h-4 w-4" /></button></div>}
      {value.mode === 'custom' && <div className="flex flex-wrap items-end gap-3"><label className="grid gap-1 text-xs font-semibold text-slate-300">من<input type="date" value={value.startDate} max={value.endDate || undefined} onChange={event => update({ startDate: event.target.value })} className="h-9 rounded-lg border border-[#263752] px-2 text-sm font-normal text-slate-100" /></label><label className="grid gap-1 text-xs font-semibold text-slate-300">إلى<input type="date" value={value.endDate} min={value.startDate || undefined} onChange={event => update({ endDate: event.target.value })} className="h-9 rounded-lg border border-[#263752] px-2 text-sm font-normal text-slate-100" /></label></div>}
      {value.mode === 'all' && <span className="text-sm font-semibold text-slate-300">عرض جميع الفواتير والعمليات</span>}
    </div>
  </section>;
}
