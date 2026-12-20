import { baghdadDayKey } from '@/lib/month-selection';
import { supabase } from '@/lib/supabase';

export type ClosingReport = { id: string; created_at: string; employee_name: string; expected_balance: number; actual_balance: number; difference: number; notes?: string | null };
export type DrawerReport = { openingBalance: number; cashSales: number; creditSales: number; electronicSales: number; debtPayments: number; returns: number; expenses: number; purchases: number };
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

/** Today's cash drawer (shared by the closing page and the dashboard). */
export async function loadDrawerReport(summaryOnly = false): Promise<{ report: DrawerReport; history: ClosingReport[] }> {
  const days = summaryOnly ? await cashDays() : null;
  const today = baghdadDayKey();
  const day = days?.find(row => row.d === today);
  const start = new Date(today + 'T00:00:00+03:00');
  const iso = start.toISOString();
  const [invoicesResult, returnsResult, vouchersResult, expensesResult, historyResult, purchasesResult] = await Promise.all([
    days ? { data: [], error: null } : supabase.from('invoices').select('total_amount, refunded_amount, payment_type, payment_method, status, treasury_id').is('deleted_at', null).gte('created_at', iso),
    days ? { data: [], error: null } : supabase.from('invoices').select('total_amount, payment_type, payment_method').is('deleted_at', null).eq('status', 'returned').gte('returned_at', iso),
    supabase.from('vouchers').select('amount, type, payment_method, transaction_date').gte('created_at', iso),
    supabase.from('expenses').select('amount').gte('created_at', iso),
    supabase.from('cash_closings').select('id, created_at, employee_name, expected_balance, actual_balance, difference, notes').order('created_at', { ascending: false }).limit(20),
    days ? { data: [], error: null } :
    supabase.from('purchases').select('total_cost').eq('payment_type', 'cash').eq('money_applied', true).is('deleted_at', null).gte('created_at', iso),
  ]);
  for (const result of [invoicesResult, returnsResult, vouchersResult, expensesResult, historyResult, purchasesResult]) {
    if (result.error) throw result.error;
  }
  const invoices = invoicesResult.data || [];
  const active = invoices.filter(invoice => invoice.status !== 'returned');
  // Drawer cash only: Ki Card / Zain Cash / balance are paid with payment_type 'cash' but never enter the drawer.
  const inDrawer = (invoice: { payment_type: string | null; payment_method?: string | null }) => invoice.payment_type === 'cash' && (!invoice.payment_method || invoice.payment_method === 'cash');
  // Cash taken today counts even if refunded later; the refund is subtracted once, on the day it is returned.
  // Partial returns lower total_amount; the cash taken at the sale is total + refunded (the refund is its own voucher).
  const cashSales = invoices.filter(inDrawer).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0) + Number(invoice.refunded_amount || 0), 0);
  const returned = (returnsResult.data || []).filter(inDrawer).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const creditSales = active.filter(invoice => invoice.payment_type === 'credit' || invoice.payment_type === 'آجل').reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const electronicSales = active.filter(invoice => (invoice.payment_type === 'cash' && !inDrawer(invoice)) || ['transfer', 'electronic', 'card', 'تحويل', 'بطاقة'].includes(String(invoice.payment_type))).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const vouchers = vouchersResult.data || [];
  // Same rule as voucher_cash_sign in the DB: card / transfer vouchers never touch the cash box.
  const cashVoucher = (voucher: { payment_method: string | null }) => !voucher.payment_method?.trim() || ['نقداً', 'نقدي', 'نقدا', 'cash'].includes(voucher.payment_method.trim());
  const debtPayments = vouchers.filter(voucher => voucher.type === 'receipt' && cashVoucher(voucher)).reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const voucherExpenses = vouchers.filter(voucher => voucher.type === 'expense' && cashVoucher(voucher)).reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const partialRefunds = vouchers.filter(voucher => voucher.type === 'refund' && cashVoucher(voucher)).reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const supplierPayments = vouchers.filter(voucher => voucher.type === 'supplier_payment' && cashVoucher(voucher)).reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const cashPurchases = days ? day?.purchases ?? 0 : (purchasesResult.data || []).reduce((sum, row) => sum + Number(row.total_cost || 0), 0);
  const expenses = (expensesResult.data || []).reduce((sum, expense) => sum + Number(expense.amount || 0), 0) + voucherExpenses;
  // Opening = cash counted at the last closing before today; treasuries.balance already includes today's receipts.
  const previousClosing = (historyResult.data || []).find(closing => new Date(closing.created_at) < start);
  return {
    report: { openingBalance: Number(previousClosing?.actual_balance || 0), cashSales: days ? day?.cash ?? 0 : cashSales,
      creditSales: days ? day?.credit ?? 0 : creditSales,
      electronicSales: days ? day?.electronic ?? 0 : electronicSales,
      debtPayments, returns: (days ? day?.refunds ?? 0 : returned) + partialRefunds, expenses, purchases: cashPurchases + supplierPayments },
    history: (historyResult.data || []) as ClosingReport[],
  };
}
