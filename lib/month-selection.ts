const baghdadDayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' });

// YYYY-MM-DD in Baghdad time, whatever the device timezone is.
export const baghdadDayKey = (date = new Date()) => baghdadDayFormatter.format(date);

export const monthKeyFromDate = (date = new Date()) => baghdadDayKey(date).slice(0, 7);

export const isMonthKey = (value: string | null | undefined): value is string => Boolean(value && /^\d{4}-(0[1-9]|1[0-2])$/.test(value));

export const shiftMonthKey = (value: string, offset: number) => {
  const [year, month] = value.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1 + offset, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
};

export const monthKeyToDate = (value: string) => {
  const [year, month] = value.split('-').map(Number);
  return new Date(year, month - 1, 1);
};

export const monthKeyLabel = (value: string) => new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric' }).format(monthKeyToDate(value));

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
export const baghdadParts = (date: Date) => {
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

/** Short Arabic name of the picked period, e.g. "كانون الثاني 2027" or "اليوم". */
export const periodSelectionLabel = (selection: PeriodSelection) =>
  selection.mode === 'all' ? 'كل الفترات'
    : selection.mode === 'custom' ? `${selection.startDate} — ${selection.endDate}`
      : selection.mode === 'monthly' ? monthKeyLabel(selection.month)
        : selection.mode === 'yearly' ? `عام ${selection.year}`
          : selection.date === localDateKey() ? 'اليوم' : selection.date;
