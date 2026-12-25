import { supabase } from '@/lib/supabase';

export type ClosingReport = { id: string; created_at: string; employee_name: string; expected_balance: number; actual_balance: number; difference: number; notes?: string | null };
/** backdated = money of sales dated before the last closing but entered after it; since = that closing. */
export type DrawerReport = { since?: string | null; backdated?: number; openingBalance: number; cashSales: number; creditSales: number; electronicSales: number; debtPayments: number; returns: number; expenses: number; purchases: number };
export const emptyDrawerReport: DrawerReport = { openingBalance: 0, cashSales: 0, creditSales: 0, electronicSales: 0, debtPayments: 0, returns: 0, expenses: 0, purchases: 0 };
export const expectedDrawerCash = (report: DrawerReport) => report.openingBalance + report.cashSales + report.debtPayments - report.returns - report.expenses - report.purchases;

export type CashDay = { d: string; cash: number; refunds: number; purchases: number; electronic: number; credit: number };

export async function cashDays(): Promise<CashDay[] | null> {
  const { data, error } = await supabase.rpc('devo_cash_days');
  if (error) throw error;
  if (data === null) return null;
  if (!Array.isArray(data) || data.some(day => !day?.d ||
      ![day.cash, day.refunds, day.purchases, day.electronic, day.credit].every(Number.isFinite))) {
    throw new Error('تعذر التحقق من مجاميع الصندوق');
  }
  return data;
}

/** Cash drawer since the last closing (shared by the closing page and the dashboard). The database does the counting, with the same rule it uses to check a saved closing. */
export async function loadDrawerReport(): Promise<{ report: DrawerReport; history: ClosingReport[] }> {
  const [totals, history] = await Promise.all([
    supabase.rpc('drawer_report'),
    supabase.from('cash_closings').select('id, created_at, employee_name, expected_balance, actual_balance, difference, notes').order('created_at', { ascending: false }).limit(20),
  ]);
  if (totals.error) throw totals.error;
  if (history.error) throw history.error;
  if (!totals.data) throw new Error('ليس لديك صلاحية لعرض رصيد الصندوق');
  const report = { ...emptyDrawerReport, ...(totals.data as DrawerReport) };
  if (!Number.isFinite(expectedDrawerCash(report))) throw new Error('تعذر التحقق من مجاميع الصندوق');
  return { report, history: (history.data || []) as ClosingReport[] };
}
