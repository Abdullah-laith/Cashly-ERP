import { supabase } from '@/lib/supabase';
import { productBarcode } from '@/lib/product-code';

export type ReportPeriod = 'today' | 'week' | 'month' | 'year' | 'all';
export type CustomReportPeriod = { startDate: string; endDate: string };
export type ReportPeriodSelection = ReportPeriod | CustomReportPeriod;

export type ReportInvoice = {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  customerName: string;
  customerPhone: string;
  paymentType: string;
  total: number;
  netSales: number;
  remainingDebt: number;
  cost?: number;
  profit?: number;
};
export type ReportProduct = { id: string; name: string; code: string; quantity: number; minQuantity: number; costPrice?: number; sellPrice: number };
export type ReportCustomerDebt = { id: string; name: string; phone: string; balance: number; lastInvoiceDate: string | null };
export type ReportExpense = { date: string; description: string; category: string; source: 'expense' | 'voucher'; amount: number };
export type ReportsData = {
  invoices: ReportInvoice[];
  products: ReportProduct[];
  customerDebts: ReportCustomerDebt[];
  supplierDebt: number | null;
  sales: number;
  netSales: number;
  cogs?: number;
  expenses: number;
  expenseRows: ReportExpense[];
  /** Invoices returned during the period (by returned_at). */
  returns: number;
  profit?: number;
  receivables: number;
  invoiceCount: number;
  paymentTotals: Record<string, number>;
  topProducts: Array<{ name: string; quantity: number; sales: number; profit?: number }>;
};

const numberValue = (value: unknown) => Number(value || 0);
const dateRange = (startDate: string, endDate: string) => ({
  start: new Date(`${startDate}T00:00:00+03:00`).toISOString(),
  end: new Date(`${endDate}T23:59:59.999+03:00`).toISOString(),
});
export const paymentKey = (type: string) => type === 'credit' || type === 'آجل' ? 'credit' : type === 'transfer' || type === 'تحويل' ? 'transfer' : 'cash';
const baghdadDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date(iso));
// Vouchers carry the user-chosen date; fall back to created_at only for rows without one.
export const voucherDateFilter = (startIso: string, endIso: string) => `and(transaction_date.gte.${baghdadDay(startIso)},transaction_date.lte.${baghdadDay(endIso)}),and(transaction_date.is.null,created_at.gte.${startIso},created_at.lte.${endIso})`;
const todayInBaghdad = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date());

export function periodRange(period: ReportPeriodSelection) {
  if (typeof period === 'object') return dateRange(period.startDate, period.endDate);
  if (period === 'all') return null;
  const today = todayInBaghdad();
  const [year, month, day] = today.split('-').map(Number);
  if (period === 'today') return dateRange(today, today);
  if (period === 'month') return dateRange(`${year}-${String(month).padStart(2, '0')}-01`, today);
  if (period === 'year') return dateRange(`${year}-01-01`, `${year}-12-31`);
  const current = new Date(Date.UTC(year, month - 1, day));
  current.setUTCDate(current.getUTCDate() - current.getUTCDay());
  return dateRange(current.toISOString().slice(0, 10), today);
}

export async function getReportsData(
  period: ReportPeriodSelection,
  permissions: { canViewProfit: boolean; canViewCost: boolean },
): Promise<ReportsData> {
  const range = periodRange(period);
  const invoiceQuery = supabase.from('invoices').select('id, invoice_number, customer_name, customer_phone, total_amount, subtotal_amount, discount_amount, discount_mode, shipping_amount, remaining_debt, payment_type, created_at').is('deleted_at', null).neq('status', 'returned').order('created_at', { ascending: false });
  const needsCosts = permissions.canViewCost || permissions.canViewProfit;
  const productQuery = !needsCosts
    ? supabase.from('products').select('id, name, code, sku, quantity, min_quantity, min_stock_level, sell_price')
    : supabase.from('products_costed').select('id, name, code, sku, quantity, min_quantity, min_stock_level, cost_price, buy_price, sell_price');
  const customerQuery = supabase.from('customers').select('id, name, phone, balance, last_invoice_date').is('deleted_at', null).gt('balance', 0).order('balance', { ascending: false });
  const supplierQuery = supabase.from('suppliers').select('balance').is('deleted_at', null);
  const expenseQuery = supabase.from('expenses').select('amount, created_at, title, category, description');
  const voucherQuery = supabase.from('vouchers').select('amount, type, created_at, transaction_date, description, category').in('type', ['expense', 'receipt']);
  const returnQuery = supabase.from('invoices').select('total_amount').is('deleted_at', null).eq('status', 'returned');
  if (range) {
    invoiceQuery.gte('created_at', range.start).lte('created_at', range.end);
    expenseQuery.gte('created_at', range.start).lte('created_at', range.end);
    voucherQuery.or(voucherDateFilter(range.start, range.end));
    returnQuery.gte('returned_at', range.start).lte('returned_at', range.end);
  }
  const [{ data: invoices, error: invoiceError }, { data: products, error: productError }, { data: customers, error: customerError }, { data: suppliers, error: supplierError }, { data: expenses, error: expenseError }, { data: vouchers, error: voucherError }, { data: returned, error: returnError }] = await Promise.all([invoiceQuery, productQuery, customerQuery, supplierQuery, expenseQuery, voucherQuery, returnQuery]);
  const firstError = [invoiceError, productError, customerError, supplierError, expenseError, voucherError, returnError].find(Boolean);
  if (firstError) throw firstError;

  const activeInvoices = invoices || [];
  const invoiceIds = activeInvoices.map(invoice => invoice.id);
  const itemQuery = !invoiceIds.length ? null : !needsCosts
    ? supabase.from('invoice_items').select('invoice_id, product_id, quantity, price').in('invoice_id', invoiceIds)
    : supabase.from('invoice_items_costed').select('invoice_id, product_id, quantity, price, cost_price').in('invoice_id', invoiceIds);
  const { data: items, error: itemError } = itemQuery ? await itemQuery : { data: [], error: null };
  if (itemError) throw itemError;
  const catalog = (products || []).map(product => ({
    cost_price: null as number | null,
    buy_price: null as number | null,
    ...product,
  }));
  const rows = (items || []) as Array<{ invoice_id: string; product_id: string | null; quantity: number | null; price: number | null; cost_price?: number | null; products?: { name?: string; cost_price?: number; buy_price?: number } | null }>;
  const costsByInvoice = new Map<string, number>();
  const productsById = new Map(catalog.map(product => [product.id, product]));
  const topByProduct = new Map<string, { name: string; quantity: number; sales: number; profit: number }>();
  for (const item of rows) {
    const product = item.product_id ? productsById.get(item.product_id) : null;
    const cost = numberValue(item.cost_price) || numberValue(item.products?.cost_price) || numberValue(item.products?.buy_price) || numberValue(product?.cost_price) || numberValue(product?.buy_price);
    costsByInvoice.set(item.invoice_id, numberValue(costsByInvoice.get(item.invoice_id)) + numberValue(item.quantity) * cost);
    if (item.product_id && (product?.name || item.products?.name)) {
      const current = topByProduct.get(item.product_id) || { name: product?.name || item.products?.name || 'منتج', quantity: 0, sales: 0, profit: 0 };
      current.quantity += numberValue(item.quantity); current.sales += numberValue(item.quantity) * numberValue(item.price); current.profit += numberValue(item.quantity) * (numberValue(item.price) - cost); topByProduct.set(item.product_id, current);
    }
  }
  const invoiceRows = activeInvoices.map(invoice => {
    const subtotal = numberValue(invoice.subtotal_amount) || numberValue(invoice.total_amount) - numberValue(invoice.shipping_amount);
    const discount = invoice.discount_mode === 'percent' ? subtotal * numberValue(invoice.discount_amount) / 100 : numberValue(invoice.discount_amount);
    const netSales = Math.max(0, subtotal - discount);
    const cost = costsByInvoice.get(invoice.id) || 0;
    return { id: invoice.id, invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || '', paymentType: invoice.payment_type || 'cash', total: numberValue(invoice.total_amount), netSales, remainingDebt: numberValue(invoice.remaining_debt), ...(permissions.canViewCost ? { cost } : {}), ...(permissions.canViewProfit ? { profit: netSales - cost } : {}) };
  });
  const sales = invoiceRows.reduce((sum, row) => sum + row.total, 0);
  const netSales = invoiceRows.reduce((sum, row) => sum + row.netSales, 0);
  const cogs = invoiceRows.reduce((sum, row) => sum + (row.cost || 0), 0);
  const expensesTotal = (expenses || []).reduce((sum, row) => sum + numberValue(row.amount), 0) + (vouchers || []).filter(row => row.type === 'expense').reduce((sum, row) => sum + numberValue(row.amount), 0);
  return {
    invoices: invoiceRows, products: catalog.map(product => ({ id: product.id, name: product.name, code: productBarcode(product), quantity: numberValue(product.quantity), minQuantity: numberValue(product.min_quantity || product.min_stock_level), sellPrice: numberValue(product.sell_price), ...(permissions.canViewCost ? { costPrice: numberValue(product.cost_price) || numberValue(product.buy_price) } : {}) })),
    customerDebts: (customers || []).map(customer => ({ id: customer.id, name: customer.name, phone: customer.phone || '', balance: numberValue(customer.balance), lastInvoiceDate: customer.last_invoice_date || null })),
    supplierDebt: suppliers ? suppliers.reduce((sum, supplier) => sum + numberValue(supplier.balance), 0) : null,
    sales, netSales, ...(permissions.canViewCost ? { cogs } : {}), expenses: expensesTotal,
    returns: (returned || []).reduce((sum, row) => sum + numberValue(row.total_amount), 0),
    // Same rows as expensesTotal; a date-only transaction_date is a Baghdad day.
    expenseRows: [
      ...(expenses || []).map(row => ({ date: row.created_at, description: row.title || row.description || '', category: row.category || '', source: 'expense' as const, amount: numberValue(row.amount) })),
      ...(vouchers || []).filter(row => row.type === 'expense').map(row => ({ date: row.transaction_date ? `${row.transaction_date}T00:00:00+03:00` : row.created_at, description: row.description || '', category: row.category || '', source: 'voucher' as const, amount: numberValue(row.amount) })),
    ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
    ...(permissions.canViewProfit ? { profit: netSales - cogs - expensesTotal } : {}), receivables: invoiceRows.reduce((sum, row) => sum + row.remainingDebt, 0), invoiceCount: invoiceRows.length,
    paymentTotals: invoiceRows.reduce<Record<string, number>>((totals, row) => { const key = paymentKey(row.paymentType); totals[key] = (totals[key] || 0) + row.total; return totals; }, {}),
    topProducts: [...topByProduct.values()].sort((a, b) => b.sales - a.sales).slice(0, 5).map(product => permissions.canViewProfit ? product : { name: product.name, quantity: product.quantity, sales: product.sales }),
  };
}
