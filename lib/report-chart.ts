const baghdadDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' });
const dayMs = 24 * 60 * 60 * 1000;
const addDays = (key: string, days: number) => new Date(Date.parse(`${key}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);
const nextMonth = (key: string) => { const [y, m] = key.split('-').map(Number); return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`; };

export type SalesBucket = { key: string; label: string; value: number };

/**
 * Sales per Baghdad day for spans up to 62 days, else per month, with empty buckets filled
 * so gaps show as zero. start/end are YYYY-MM-DD; omit them (all time) to use the data's span.
 */
export function salesBuckets(rows: Array<{ createdAt: string; value: number }>, start?: string, end?: string): { byMonth: boolean; buckets: SalesBucket[] } {
  const days = rows.map(row => ({ day: baghdadDay.format(new Date(row.createdAt)), value: row.value })).sort((a, b) => a.day.localeCompare(b.day));
  const from = start || days[0]?.day; const to = end || days.at(-1)?.day;
  if (!from || !to) return { byMonth: false, buckets: [] };
  const byMonth = (Date.parse(to) - Date.parse(from)) / dayMs + 1 > 62;
  const totals = new Map<string, number>();
  for (const { day, value } of days) { const key = byMonth ? day.slice(0, 7) : day; totals.set(key, (totals.get(key) || 0) + value); }
  const buckets: SalesBucket[] = [];
  // shortcut: an all-time span of many years draws one thin bar per month; group by year if that gets unreadable.
  for (let key = byMonth ? from.slice(0, 7) : from; key <= (byMonth ? to.slice(0, 7) : to); key = byMonth ? nextMonth(key) : addDays(key, 1)) {
    buckets.push({ key, label: byMonth ? `${key.slice(5, 7)}/${key.slice(2, 4)}` : key.slice(8, 10), value: totals.get(key) || 0 });
  }
  return { byMonth, buckets };
}

export type HourBucket = { hour: number; label: string; count: number; value: number };
const baghdadClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const weekday = new Intl.DateTimeFormat('ar-IQ', { timeZone: 'Asia/Baghdad', weekday: 'long' });
/** 0 → "12 ص", 13 → "1 م". */
export const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? 'ص' : 'م'}`;

/** When the shop is busy: invoices per Baghdad hour, from the first hour that sold to the last, and the busiest weekday. */
export function busyHours(rows: Array<{ createdAt: string; value: number }>) {
  const hours: HourBucket[] = Array.from({ length: 24 }, (_, hour) => ({ hour, label: hourLabel(hour), count: 0, value: 0 }));
  const days = new Map<string, number>(); const dates = new Set<string>();
  for (const row of rows) {
    const date = new Date(row.createdAt); const clock = baghdadClock.format(date);
    if (clock === '00:00:00') continue; // a sale entered for an earlier day has a date but no hour
    const bucket = hours[Number(clock.slice(0, 2))]; bucket.count += 1; bucket.value += row.value;
    const day = weekday.format(date); days.set(day, (days.get(day) || 0) + 1); dates.add(baghdadDay.format(date));
  }
  const sold = hours.filter(hour => hour.count);
  if (!sold.length) return { hours: [], peak: null, day: null };
  return {
    hours: hours.slice(sold[0].hour, sold.at(-1)!.hour + 1),
    peak: sold.reduce((best, hour) => hour.count > best.count ? hour : best),
    // One day of sales has no busiest weekday.
    day: dates.size > 1 ? [...days].sort((a, b) => b[1] - a[1])[0][0] : null,
  };
}
