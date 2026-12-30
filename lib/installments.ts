// A debt paid in dated parts. The plan is stored on the invoice: [{ due: '2027-01-30', amount: 50000 }, …].
export type Installment = { due: string; amount: number };
export type Every = 'month' | 'week';

const day = (date: Date) => date.toISOString().slice(0, 10);
/** 31 January + 1 month is the last day of February, not 3 March. */
export function addPeriod(start: string, every: Every, times: number) {
  const [y, m, d] = start.split('-').map(Number);
  if (every === 'week') return day(new Date(Date.UTC(y, m - 1, d + times * 7)));
  const last = new Date(Date.UTC(y, m + times, 0)).getUTCDate();
  return day(new Date(Date.UTC(y, m - 1 + times, Math.min(d, last))));
}

/** Equal parts on round amounts; the last one takes what the rounding left. */
export function buildPlan(debt: number, count: number, first: string, every: Every, decimals: number): Installment[] {
  if (!(debt > 0) || !Number.isInteger(count) || count < 1 || count > 60 || !/^20\d\d-\d\d-\d\d$/.test(first)) return [];
  const unit = decimals ? 0.01 : debt / count >= 1000 ? 250 : 1; // 250 is the smallest Iraqi note
  const cents = (value: number) => Math.round(value * 100) / 100;
  const each = cents(Math.floor(cents(debt / count) / unit + 1e-9) * unit);
  if (!(each > 0)) return [];
  return Array.from({ length: count }, (_, i) => ({
    due: addPeriod(first, every, i), amount: i === count - 1 ? cents(debt - each * (count - 1)) : each,
  }));
}

/** Payments cover the oldest part first, so what is still owed says exactly which parts are open. */
export function planStatus(plan: Installment[] | null | undefined, remainingDebt: number, today: string) {
  if (!plan?.length) return null;
  const total = plan.reduce((sum, row) => sum + Number(row.amount), 0);
  let paid = Math.max(0, total - remainingDebt);
  const extra = Math.max(0, remainingDebt - total); // the invoice grew after the plan was made
  const rows = plan.map((row, i) => {
    const amount = Number(row.amount) + (i === plan.length - 1 ? extra : 0);
    const covered = Math.min(paid, amount);
    paid -= covered;
    const left = Math.round((amount - covered) * 100) / 100;
    return { due: row.due, amount, left, late: left > 0 && row.due < today };
  });
  const open = rows.filter(row => row.left > 0);
  return { rows, open, next: open[0] || null, late: open.filter(row => row.late).reduce((sum, row) => sum + row.left, 0), done: rows.length - open.length };
}
