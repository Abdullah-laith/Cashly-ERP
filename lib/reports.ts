import { supabase } from '@/lib/supabase';

export type ReportPeriod = 'today' | 'week' | 'month' | 'year' | 'all';
export type CustomReportPeriod = { startDate: string; endDate: string };
export type ReportPeriodSelection = ReportPeriod | CustomReportPeriod;

export type ReportsData = {
  sales: number;
  netSales: number;
  cogs: number;
  purchases: number;
  expenses: number;
  profit: number;
  receivables: number;
  cashIn: number;
  invoiceCount: number;
  topProducts: Array<{ name: string; quantity: number; sales: number }>;
};

const numberValue = (value: unknown) => Number(value || 0);
const dateRange = (startDate: string, endDate: string) => ({
  start: new Date(`${startDate}T00:00:00+03:00`).toISOString(),
  end: new Date(`${endDate}T23:59:59.999+03:00`).toISOString(),
});

function periodRange(period: ReportPeriodSelection) {
  if (typeof period === 'object') return dateRange(period.startDate, period.endDate);
  if (period === 'all') return null;
  const now = new Date();
  const endDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(now);
  const parts = endDate.split('-').map(Number);
  const [year, month, day] = parts;
  if (period === 'today') return dateRange(endDate, endDate);
  if (period === 'month') return dateRange(`${year}-${String(month).padStart(2, '0')}-01`, endDate);
  if (period === 'year') return dateRange(`${year}-01-01`, `${year}-12-31`);
  const start = new Date(Date.UTC(year, month - 1, day));
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  const startKey = start.toISOString().slice(0, 10);
  return dateRange(startKey, endDate);
}

export async function getReportsData(period: ReportPeriodSelection): Promise<ReportsData> {
  const range = periodRange(period);
  const invoiceQuery = supabase.from('invoices')
    .select('id, customer_name, total_amount, subtotal_amount, discount_amount, discount_mode, shipping_amount, remaining_debt, payment_type, created_at, status')
    .is('deleted_at', null).neq('status', 'returned');
  const purchaseQuery = supabase.from('purchases').select('total_cost, created_at').is('deleted_at', null);
  const expenseQuery = supabase.from('expenses').select('amount, created_at');
  const voucherQuery = supabase.from('vouchers').select('amount, type, created_at').eq('type', 'receipt');
  if (range) {
    invoiceQuery.gte('created_at', range.start).lte('created_at', range.end);
    purchaseQuery.gte('created_at', range.start).lte('created_at', range.end);
    expenseQuery.gte('created_at', range.start).lte('created_at', range.end);
    voucherQuery.gte('created_at', range.start).lte('created_at', range.end);
  }

  const [{ data: invoices, error: invoiceError }, { data: purchases, error: purchaseError }, { data: expenses, error: expenseError }, { data: vouchers, error: voucherError }] = await Promise.all([invoiceQuery, purchaseQuery, expenseQuery, voucherQuery]);
  if (invoiceError) throw invoiceError;
  if (purchaseError) throw purchaseError;
  if (expenseError) throw expenseError;
  if (voucherError) throw voucherError;

  const invoiceIds = (invoices || []).map(invoice => invoice.id);
  const items: Array<{ product_id: string | null; quantity: number | null; price: number | null; cost_price: number | null }> = [];
  if (invoiceIds.length) {
    const { data, error } = await supabase.from('invoice_items').select('product_id, quantity, price, cost_price').in('invoice_id', invoiceIds);
    if (error) throw error;
    items.push(...(data || []));
  }
  const productIds = [...new Set(items.map(item => item.product_id).filter((id): id is string => Boolean(id)))];
  const productCosts = new Map<string, { name: string; cost: number }>();
  if (productIds.length) {
    const { data, error } = await supabase.from('products').select('id, name, cost_price, buy_price').in('id', productIds);
    if (error) throw error;
    for (const product of data || []) productCosts.set(product.id, { name: product.name, cost: numberValue(product.cost_price || product.buy_price) });
  }

  const sales = (invoices || []).reduce((sum, invoice) => sum + numberValue(invoice.total_amount), 0);
  const netSales = (invoices || []).reduce((sum, invoice) => {
    const subtotal = numberValue(invoice.subtotal_amount) || numberValue(invoice.total_amount) - numberValue(invoice.shipping_amount);
    const discount = invoice.discount_mode === 'percent' ? subtotal * numberValue(invoice.discount_amount) / 100 : numberValue(invoice.discount_amount);
    return sum + Math.max(0, subtotal - discount);
  }, 0);
  const cogs = items.reduce((sum, item) => sum + numberValue(item.quantity) * (numberValue(item.cost_price) || numberValue(productCosts.get(item.product_id || '')?.cost)), 0);
  const expensesTotal = (expenses || []).reduce((sum, expense) => sum + numberValue(expense.amount), 0);
  const productTotals = new Map<string, { name: string; quantity: number; sales: number }>();
  for (const item of items) {
    const product = productCosts.get(item.product_id || '');
    if (!product || !item.product_id) continue;
    const current = productTotals.get(item.product_id) || { name: product.name, quantity: 0, sales: 0 };
    current.quantity += numberValue(item.quantity);
    current.sales += numberValue(item.quantity) * numberValue(item.price);
    productTotals.set(item.product_id, current);
  }
  const cashSales = (invoices || []).filter(invoice => ['cash', 'نقدي'].includes(invoice.payment_type || '')).reduce((sum, invoice) => sum + numberValue(invoice.total_amount), 0);
  const cashIn = cashSales + (vouchers || []).reduce((sum, voucher) => sum + numberValue(voucher.amount), 0);

  return {
    sales, netSales, cogs,
    purchases: (purchases || []).reduce((sum, purchase) => sum + numberValue(purchase.total_cost), 0),
    expenses: expensesTotal,
    profit: netSales - cogs - expensesTotal,
    receivables: (invoices || []).reduce((sum, invoice) => sum + numberValue(invoice.remaining_debt), 0),
    cashIn,
    invoiceCount: invoices?.length || 0,
    topProducts: [...productTotals.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 5),
  };
}

export async function getSalesSummary(startDate: string, endDate: string) {
  const { data, error } = await supabase.from('invoices').select('total_amount, created_at, payment_type, status').is('deleted_at', null).neq('status', 'returned').gte('created_at', startDate).lte('created_at', endDate);
  if (error) throw error;
  return data;
}

export async function getAccountingSummary() {
  const { data, error } = await supabase.from('journal_entries').select('total_amount, type');
  if (error) throw error;
  return data;
}
