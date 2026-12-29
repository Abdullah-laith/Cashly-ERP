import { supabase } from '@/lib/supabase';
import { SALES_ONLY } from '@/lib/old-debt';
import { catalogPages, rowsOfInvoices } from '@/lib/catalog-pages';
import { productBarcode } from '@/lib/product-code';

export type CustomReportPeriod = { startDate: string; endDate: string };
export type ReportPeriodSelection = 'all' | CustomReportPeriod;

export type ReportInvoice = {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  customerName: string;
  customerPhone: string;
  paymentType: string;
  paymentMethod: string | null;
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

type CatalogRow = { id: string; name: string; code: string | null; sku: string | null; quantity: number | null; min_stock: number | null; deleted_at: string | null; sell_price: number | null; cost_price?: number | null; buy_price?: number | null };
type ItemRow = { invoice_id: string; product_id: string | null; quantity: number | null; price: number | null; cost_price?: number | null };

const numberValue = (value: unknown) => Number(value || 0);
const dateRange = (startDate: string, endDate: string) => ({
  start: new Date(`${startDate}T00:00:00+03:00`).toISOString(),
  end: new Date(`${endDate}T23:59:59.999+03:00`).toISOString(),
});
// Every paid sale is stored as 'cash'; the real way of paying (cards, wallets) is in payment_method.
export const paymentKey = (type: string, method?: string | null) => ['credit', 'آجل', 'دين'].includes(type) ? 'credit' : type === 'transfer' || type === 'تحويل' || (method && method !== 'cash') ? 'transfer' : 'cash';
const baghdadDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date(iso));
// Vouchers carry the user-chosen date; fall back to created_at only for rows without one.
export const voucherDateFilter = (startIso: string, endIso: string) => `and(transaction_date.gte.${baghdadDay(startIso)},transaction_date.lte.${baghdadDay(endIso)}),and(transaction_date.is.null,created_at.gte.${startIso},created_at.lte.${endIso})`;

export const periodRange = (period: ReportPeriodSelection) => period === 'all' ? null : dateRange(period.startDate, period.endDate);

export async function getReportsData(
  period: ReportPeriodSelection,
  permissions: { canViewProfit: boolean; canViewCost: boolean },
): Promise<ReportsData> {
  const range = periodRange(period);
  const invoicePage = (a: number, b: number) => {
    const query = supabase.from('invoices').select('id, invoice_number, customer_name, customer_phone, total_amount, subtotal_amount, discount_amount, discount_mode, shipping_amount, remaining_debt, payment_type, payment_method, created_at').is('deleted_at', null).neq('status', 'returned').or(SALES_ONLY);
    return (range ? query.gte('created_at', range.start).lte('created_at', range.end) : query).order('created_at', { ascending: false }).order('id').range(a, b);
  };
  const needsCosts = permissions.canViewCost || permissions.canViewProfit;
  const productPage = (a: number, b: number) => (needsCosts
    ? supabase.from('products_costed').select('id, name, code, sku, quantity, min_stock, deleted_at, sell_price, cost_price, buy_price')
    : supabase.from('products').select('id, name, code, sku, quantity, min_stock, deleted_at, sell_price')).order('id').range(a, b) as unknown as PromiseLike<{ data: CatalogRow[] | null; error: null }>;
  const customerPage = (a: number, b: number) => supabase.from('customers').select('id, name, phone, balance, last_invoice_date').is('deleted_at', null).gt('balance', 0).order('balance', { ascending: false }).order('id').range(a, b);
  const expensePage = (a: number, b: number) => {
    const query = supabase.from('expenses').select('amount, created_at, title, category, description');
    return (range ? query.gte('created_at', range.start).lte('created_at', range.end) : query).order('created_at').order('id').range(a, b);
  };
  const voucherPage = (a: number, b: number) => {
    const query = supabase.from('vouchers').select('amount, type, created_at, transaction_date, description, category').eq('type', 'expense');
    return (range ? query.or(voucherDateFilter(range.start, range.end)) : query).order('created_at').order('id').range(a, b);
  };
  const returnPage = (a: number, b: number) => {
    const query = supabase.from('invoices').select('total_amount').is('deleted_at', null).eq('status', 'returned');
    return (range ? query.gte('returned_at', range.start).lte('returned_at', range.end) : query).order('returned_at').order('id').range(a, b);
  };
  const [{ data: invoices, error: invoiceError }, { data: products, error: productError }, { data: customers, error: customerError }, { data: suppliers, error: supplierError }, { data: expenses, error: expenseError }, { data: vouchers, error: voucherError }, { data: returned, error: returnError }] = await Promise.all([
    catalogPages(invoicePage), catalogPages<CatalogRow>(productPage), catalogPages(customerPage),
    catalogPages((a, b) => supabase.from('suppliers').select('balance').is('deleted_at', null).order('id').range(a, b)),
    catalogPages(expensePage), catalogPages(voucherPage), catalogPages(returnPage),
  ]);
  const firstError = [invoiceError, productError, customerError, supplierError, expenseError, voucherError, returnError].find(Boolean);
  if (firstError) throw firstError;

  const activeInvoices = invoices || [];
  const invoiceIds = activeInvoices.map(invoice => invoice.id);
  const { data: items, error: itemError } = await rowsOfInvoices<ItemRow>(invoiceIds, (ids, a, b) => (needsCosts
    ? supabase.from('invoice_items_costed').select('id, invoice_id, product_id, quantity, price, cost_price')
    : supabase.from('invoice_items').select('id, invoice_id, product_id, quantity, price')).in('invoice_id', ids).order('id').range(a, b) as unknown as PromiseLike<{ data: ItemRow[] | null; error: null }>);
  if (itemError) throw itemError;
  // Deleted products keep their names for old sales, but are not part of the stock any more.
  const catalog = products || [];
  const rows = items || [];
  const costsByInvoice = new Map<string, number>();
  const productsById = new Map(catalog.map(product => [product.id, product]));
  const topByProduct = new Map<string, { name: string; quantity: number; sales: number; profit: number }>();
  for (const item of rows) {
    const product = item.product_id ? productsById.get(item.product_id) : null;
    const cost = numberValue(item.cost_price) || numberValue(product?.cost_price) || numberValue(product?.buy_price);
    costsByInvoice.set(item.invoice_id, numberValue(costsByInvoice.get(item.invoice_id)) + numberValue(item.quantity) * cost);
    if (item.product_id && product?.name) {
      const current = topByProduct.get(item.product_id) || { name: product.name, quantity: 0, sales: 0, profit: 0 };
      current.quantity += numberValue(item.quantity); current.sales += numberValue(item.quantity) * numberValue(item.price); current.profit += numberValue(item.quantity) * (numberValue(item.price) - cost); topByProduct.set(item.product_id, current);
    }
  }
  const invoiceRows = activeInvoices.map(invoice => {
    const subtotal = numberValue(invoice.subtotal_amount) || numberValue(invoice.total_amount) - numberValue(invoice.shipping_amount);
    const discount = invoice.discount_mode === 'percent' ? subtotal * numberValue(invoice.discount_amount) / 100 : numberValue(invoice.discount_amount);
    const netSales = Math.max(0, subtotal - discount);
    const cost = costsByInvoice.get(invoice.id) || 0;
    return { id: invoice.id, invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || '', paymentType: invoice.payment_type || 'cash', paymentMethod: invoice.payment_method, total: numberValue(invoice.total_amount), netSales, remainingDebt: numberValue(invoice.remaining_debt), ...(permissions.canViewCost ? { cost } : {}), ...(permissions.canViewProfit ? { profit: netSales - cost } : {}) };
  });
  const sales = invoiceRows.reduce((sum, row) => sum + row.total, 0);
  const netSales = invoiceRows.reduce((sum, row) => sum + row.netSales, 0);
  const cogs = invoiceRows.reduce((sum, row) => sum + (row.cost || 0), 0);
  const expensesTotal = (expenses || []).reduce((sum, row) => sum + numberValue(row.amount), 0) + (vouchers || []).reduce((sum, row) => sum + numberValue(row.amount), 0);
  return {
    invoices: invoiceRows, products: catalog.filter(product => !product.deleted_at).map(product => ({ id: product.id, name: product.name, code: productBarcode(product), quantity: numberValue(product.quantity), minQuantity: Number(product.min_stock ?? 5), sellPrice: numberValue(product.sell_price), ...(permissions.canViewCost ? { costPrice: numberValue(product.cost_price) || numberValue(product.buy_price) } : {}) })),
    customerDebts: (customers || []).map(customer => ({ id: customer.id, name: customer.name, phone: customer.phone || '', balance: numberValue(customer.balance), lastInvoiceDate: customer.last_invoice_date || null })),
    supplierDebt: suppliers ? suppliers.reduce((sum, supplier) => sum + numberValue(supplier.balance), 0) : null,
    sales, netSales, ...(permissions.canViewCost ? { cogs } : {}), expenses: expensesTotal,
    returns: (returned || []).reduce((sum, row) => sum + numberValue(row.total_amount), 0),
    // Same rows as expensesTotal; a date-only transaction_date is a Baghdad day.
    expenseRows: [
      ...(expenses || []).map(row => ({ date: row.created_at, description: row.title || row.description || '', category: row.category || '', source: 'expense' as const, amount: numberValue(row.amount) })),
      ...(vouchers || []).map(row => ({ date: row.transaction_date ? `${row.transaction_date}T00:00:00+03:00` : row.created_at, description: row.description || '', category: row.category || '', source: 'voucher' as const, amount: numberValue(row.amount) })),
    ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
    ...(permissions.canViewProfit ? { profit: netSales - cogs - expensesTotal } : {}), receivables: invoiceRows.reduce((sum, row) => sum + row.remainingDebt, 0), invoiceCount: invoiceRows.length,
    paymentTotals: invoiceRows.reduce<Record<string, number>>((totals, row) => { const key = paymentKey(row.paymentType, row.paymentMethod); totals[key] = (totals[key] || 0) + row.total; return totals; }, {}),
    topProducts: [...topByProduct.values()].sort((a, b) => b.sales - a.sales).slice(0, 5).map(product => permissions.canViewProfit ? product : { name: product.name, quantity: product.quantity, sales: product.sales }),
  };
}
