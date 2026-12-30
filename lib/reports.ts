import { supabase } from '@/lib/supabase';
import { SALES_ONLY } from '@/lib/old-debt';
import { catalogPages, rowsOfInvoices } from '@/lib/catalog-pages';
import { productBarcode } from '@/lib/product-code';
import { currencyDecimals } from '@/lib/currency';
import { planStatus, type Installment } from '@/lib/installments';
import { baghdadDayKey } from '@/lib/month-selection';
import { lineTotal, roundQty } from '@/lib/quantity';
import { splitOf, type Parts } from '@/lib/split-payment';
import type { Movement } from '@/lib/restock';

export type CustomReportPeriod = { startDate: string; endDate: string };
export type ReportPeriodSelection = 'all' | CustomReportPeriod;

export type ReportInvoice = {
  id: string;
  invoiceNumber: string;
  createdAt: string;
  customerName: string;
  customerPhone: string;
  /** How it was paid: one kind, or several for a split invoice. */
  shares: PaymentShare[];
  sellerId: string | null;
  total: number;
  netSales: number;
  remainingDebt: number;
  cost?: number;
  profit?: number;
};
/** idleDays: since it last sold, or since it was added when it never did. */
export type ReportProduct = { id: string; name: string; code: string; quantity: number; byWeight: boolean; minQuantity: number; costPrice?: number; sellPrice: number; idleDays: number; everSold: boolean };
export type ReportCustomerDebt = { id: string; name: string; phone: string; balance: number; lastInvoiceDate: string | null; oldestDays: number | null };
export type ReportSeller = { id: string; name: string; invoiceCount: number; sales: number; profit?: number };
export type PaymentKind = 'cash' | 'credit' | 'transfer';
export type PaymentShare = [PaymentKind, number];
export type ReportExpense = { date: string; description: string; category: string; source: 'expense' | 'voucher'; amount: number };
export type ReportProductSales = { name: string; quantity: number; byWeight: boolean; sales: number; profit?: number };
/** From everything sold down to what is left. grossSales − discounts = netSales; − cogs = grossProfit; − expenses = profit. */
export type ReportTotals = {
  grossSales: number;
  discounts: number;
  netSales: number;
  cogs?: number;
  grossProfit?: number;
  expenses: number;
  profit?: number;
  invoiceCount: number;
  /** Invoices returned during the period (by returned_at). They are not part of the sales above. */
  returns: number;
};
export type ReportsData = ReportTotals & {
  invoices: ReportInvoice[];
  products: ReportProduct[];
  customerDebts: ReportCustomerDebt[];
  supplierDebt: number | null;
  sales: number;
  expenseRows: ReportExpense[];
  receivables: number;
  paymentTotals: Record<string, number>;
  /** Every product sold in the period, best seller first. */
  productSales: ReportProductSales[];
  topProducts: ReportProductSales[];
  /** Best seller first. */
  sellers: ReportSeller[];
  /** What customers still owe, by how old it is: under 30 days, 30–60, 60–90, older. */
  debtAges: [number, number, number, number];
  /** The same sums for the period before, or null when there is nothing to compare with. */
  previous: ReportTotals | null;
};

type CatalogRow = { id: string; name: string; code: string | null; sku: string | null; quantity: number | null; min_stock: number | null; deleted_at: string | null; created_at: string; by_weight: boolean | null; no_stock?: boolean | null; sell_price: number | null; cost_price?: number | null; buy_price?: number | null };
type OpenDebt = { customer_id: string | null; remaining_debt: number | string; created_at: string; installments: Installment[] | null };
type ItemRow = { invoice_id: string; product_id: string | null; quantity: number | null; price: number | null; cost_price?: number | null };

const numberValue = (value: unknown) => Number(value || 0);
const dateRange = (startDate: string, endDate: string) => ({
  start: new Date(`${startDate}T00:00:00+03:00`).toISOString(),
  end: new Date(`${endDate}T23:59:59.999+03:00`).toISOString(),
});
// Every paid sale is stored as 'cash'; the real way of paying (cards, wallets) is in payment_method.
export const paymentKey = (type: string, method?: string | null): PaymentKind => ['credit', 'آجل', 'دين'].includes(type) ? 'credit' : type === 'transfer' || type === 'تحويل' || (method && method !== 'cash') ? 'transfer' : 'cash';
/** The same for one invoice row; a split one counts each part where it was paid. */
export function paymentShares(invoice: { payment_type?: string | null; payment_method?: string | null; payments?: Parts | null; total_amount?: unknown }): PaymentShare[] {
  const split = splitOf(invoice);
  if (!split) return [[paymentKey(invoice.payment_type || 'cash', invoice.payment_method), numberValue(invoice.total_amount)]];
  return ([['cash', split.cash], ['transfer', split.card], ['credit', split.debt]] as PaymentShare[]).filter(([, value]) => value > 0);
}
export const paymentLabels: Record<PaymentKind, string> = { cash: 'نقدي', credit: 'آجل', transfer: 'إلكتروني' };
export const sharesLabel = (shares: PaymentShare[]) => shares.map(([kind]) => paymentLabels[kind]).join(' + ') || paymentLabels.cash;
const DAY = 86_400_000;
const daysSince = (iso: string, now: number) => Math.max(0, Math.floor((now - Date.parse(iso)) / DAY));
/** Age of every open debt. A part that is not due yet is not late, whatever the age of its invoice. */
export function debtAging(debts: OpenDebt[], now = Date.now()) {
  const today = baghdadDayKey(new Date(now)); const ages: [number, number, number, number] = [0, 0, 0, 0]; const oldest = new Map<string, number>();
  for (const debt of debts) {
    const left = numberValue(debt.remaining_debt);
    const parts = planStatus(debt.installments, left, today)?.open.map(part => ({ amount: part.left, days: part.late ? daysSince(`${part.due}T00:00:00+03:00`, now) : 0 })) ?? [{ amount: left, days: daysSince(debt.created_at, now) }];
    for (const part of parts) {
      ages[part.days < 30 ? 0 : part.days < 60 ? 1 : part.days < 90 ? 2 : 3] += part.amount;
      if (debt.customer_id) oldest.set(debt.customer_id, Math.max(oldest.get(debt.customer_id) || 0, part.days));
    }
  }
  return { ages, oldest };
}
const baghdadDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad' }).format(new Date(iso));
// Vouchers carry the user-chosen date; fall back to created_at only for rows without one.
export const voucherDateFilter = (startIso: string, endIso: string) => `and(transaction_date.gte.${baghdadDay(startIso)},transaction_date.lte.${baghdadDay(endIso)}),and(transaction_date.is.null,created_at.gte.${startIso},created_at.lte.${endIso})`;

export const periodRange = (period: ReportPeriodSelection) => period === 'all' ? null : dateRange(period.startDate, period.endDate);

type Range = { start: string; end: string };
type Permissions = { canViewProfit: boolean; canViewCost: boolean };

/** The rows of one period. Every list is read to its end: a cut list would show a wrong profit without any warning. */
async function periodRows(range: Range | null, needsCosts: boolean) {
  const invoicePage = (a: number, b: number) => {
    const query = supabase.from('invoices').select('id, invoice_number, customer_name, customer_phone, total_amount, subtotal_amount, discount_amount, discount_mode, shipping_amount, remaining_debt, payment_type, payment_method, payments, user_id, created_at').is('deleted_at', null).neq('status', 'returned').or(SALES_ONLY);
    return (range ? query.gte('created_at', range.start).lte('created_at', range.end) : query).order('created_at', { ascending: false }).order('id').range(a, b);
  };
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
  const [invoices, expenses, vouchers, returned] = await Promise.all([catalogPages(invoicePage), catalogPages(expensePage), catalogPages(voucherPage), catalogPages(returnPage)]);
  const failed = [invoices, expenses, vouchers, returned].find(result => result.error);
  if (failed) throw failed.error;
  const items = await rowsOfInvoices<ItemRow>((invoices.data || []).map(invoice => invoice.id), (ids, a, b) => (needsCosts
    ? supabase.from('invoice_items_costed').select('id, invoice_id, product_id, quantity, price, cost_price')
    : supabase.from('invoice_items').select('id, invoice_id, product_id, quantity, price')).in('invoice_id', ids).order('id').range(a, b) as unknown as PromiseLike<{ data: ItemRow[] | null; error: null }>);
  if (items.error) throw items.error;
  return { invoices: invoices.data || [], expenses: expenses.data || [], vouchers: vouchers.data || [], returned: returned.data || [], items: items.data || [] };
}

/** One set of rules for the picked period and for the one before it, so the comparison can never drift. */
function summarize(rows: Awaited<ReturnType<typeof periodRows>>, productsById: Map<string, CatalogRow>, permissions: Permissions) {
  const costsByInvoice = new Map<string, number>();
  const byProduct = new Map<string, Required<ReportProductSales>>();
  const decimals = currencyDecimals();
  for (const item of rows.items) {
    const product = item.product_id ? productsById.get(item.product_id) : null;
    const cost = numberValue(item.cost_price) || numberValue(product?.cost_price) || numberValue(product?.buy_price);
    costsByInvoice.set(item.invoice_id, numberValue(costsByInvoice.get(item.invoice_id)) + numberValue(item.quantity) * cost);
    if (item.product_id && product?.name) {
      const current = byProduct.get(item.product_id) || { name: product.name, byWeight: Boolean(product.by_weight), quantity: 0, sales: 0, profit: 0 };
      const sold = lineTotal(numberValue(item.price), numberValue(item.quantity), decimals);
      current.quantity = roundQty(current.quantity + numberValue(item.quantity)); current.sales += sold; current.profit += sold - numberValue(item.quantity) * cost; byProduct.set(item.product_id, current);
    }
  }
  let grossSales = 0;
  const invoices: ReportInvoice[] = rows.invoices.map(invoice => {
    const subtotal = numberValue(invoice.subtotal_amount) || numberValue(invoice.total_amount) - numberValue(invoice.shipping_amount);
    const discount = invoice.discount_mode === 'percent' ? subtotal * numberValue(invoice.discount_amount) / 100 : numberValue(invoice.discount_amount);
    const netSales = Math.max(0, subtotal - discount);
    const cost = costsByInvoice.get(invoice.id) || 0;
    grossSales += subtotal;
    return { id: invoice.id, invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || '', shares: paymentShares(invoice), sellerId: invoice.user_id, total: numberValue(invoice.total_amount), netSales, remainingDebt: numberValue(invoice.remaining_debt), ...(permissions.canViewCost ? { cost } : {}), ...(permissions.canViewProfit ? { profit: netSales - cost } : {}) };
  });
  const netSales = invoices.reduce((sum, row) => sum + row.netSales, 0);
  const cogs = rows.invoices.reduce((sum, invoice) => sum + (costsByInvoice.get(invoice.id) || 0), 0);
  const expenses = [...rows.expenses, ...rows.vouchers].reduce((sum, row) => sum + numberValue(row.amount), 0);
  const totals: ReportTotals = {
    grossSales, discounts: grossSales - netSales, netSales, expenses, invoiceCount: invoices.length,
    returns: rows.returned.reduce((sum, row) => sum + numberValue(row.total_amount), 0),
    ...(permissions.canViewCost ? { cogs } : {}),
    ...(permissions.canViewProfit ? { grossProfit: netSales - cogs, profit: netSales - cogs - expenses } : {}),
  };
  return { totals, invoices, byProduct };
}

export async function getReportsData(period: ReportPeriodSelection, permissions: Permissions, before: Range | null = null): Promise<ReportsData> {
  const needsCosts = permissions.canViewCost || permissions.canViewProfit;
  const productPage = (a: number, b: number) => (needsCosts
    ? supabase.from('products_costed').select('id, name, code, sku, quantity, min_stock, deleted_at, sell_price, by_weight, no_stock, created_at, cost_price, buy_price')
    : supabase.from('products').select('id, name, code, sku, quantity, min_stock, deleted_at, sell_price, by_weight, no_stock, created_at')).order('id').range(a, b) as unknown as PromiseLike<{ data: CatalogRow[] | null; error: null }>;
  const customerPage = (a: number, b: number) => supabase.from('customers').select('id, name, phone, balance, last_invoice_date').is('deleted_at', null).gt('balance', 0).order('balance', { ascending: false }).order('id').range(a, b);
  const debtPage = (a: number, b: number) => supabase.from('invoices').select('customer_id, remaining_debt, created_at, installments').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0).order('id').range(a, b);
  const [rows, previousRows, products, customers, suppliers, openDebts, movement, names] = await Promise.all([
    periodRows(periodRange(period), needsCosts),
    before ? periodRows(before, needsCosts) : null,
    catalogPages<CatalogRow>(productPage), catalogPages(customerPage),
    catalogPages((a, b) => supabase.from('suppliers').select('balance').is('deleted_at', null).order('id').range(a, b)),
    catalogPages<OpenDebt>(debtPage), supabase.rpc('product_movement'), supabase.rpc('seller_names'),
  ]);
  const failed = [products, customers, suppliers, openDebts, movement, names].find(result => result.error);
  if (failed) throw failed.error;

  // Deleted products keep their names for old sales, but are not part of the stock any more.
  const catalog = products.data || [];
  const productsById = new Map(catalog.map(product => [product.id, product]));
  const { totals, invoices, byProduct } = summarize(rows, productsById, permissions);
  const now = Date.now();
  const lastSold = new Map(((movement.data || []) as Movement[]).map(row => [row.product_id, row.last_sold]));
  const { ages, oldest } = debtAging(openDebts.data || [], now);
  const sellerNames = new Map(((names.data || []) as { id: string; name: string }[]).map(row => [row.id, row.name]));
  const bySeller = new Map<string, Required<ReportSeller>>();
  for (const invoice of invoices) {
    const id = invoice.sellerId && sellerNames.has(invoice.sellerId) ? invoice.sellerId : '';
    const seller = bySeller.get(id) || { id, name: sellerNames.get(id) || 'حساب محذوف', invoiceCount: 0, sales: 0, profit: 0 };
    seller.invoiceCount += 1; seller.sales += invoice.netSales; seller.profit += invoice.profit || 0; bySeller.set(id, seller);
  }
  const productSales = [...byProduct.values()].sort((a, b) => b.sales - a.sales).map(product => permissions.canViewProfit ? product : { name: product.name, byWeight: product.byWeight, quantity: product.quantity, sales: product.sales });
  return {
    ...totals,
    previous: previousRows ? summarize(previousRows, productsById, permissions).totals : null,
    invoices, products: catalog.filter(product => !product.deleted_at && !product.no_stock).map(product => ({ id: product.id, name: product.name, code: productBarcode(product), quantity: numberValue(product.quantity), byWeight: Boolean(product.by_weight), idleDays: daysSince(lastSold.get(product.id) || product.created_at, now), everSold: lastSold.has(product.id), minQuantity: Number(product.min_stock ?? 5), sellPrice: numberValue(product.sell_price), ...(permissions.canViewCost ? { costPrice: numberValue(product.cost_price) || numberValue(product.buy_price) } : {}) })),
    customerDebts: (customers.data || []).map(customer => ({ id: customer.id, name: customer.name, phone: customer.phone || '', balance: numberValue(customer.balance), lastInvoiceDate: customer.last_invoice_date || null, oldestDays: oldest.get(customer.id) ?? null })),
    supplierDebt: suppliers.data ? suppliers.data.reduce((sum, supplier) => sum + numberValue(supplier.balance), 0) : null,
    sales: invoices.reduce((sum, row) => sum + row.total, 0),
    // Same rows as the expenses total; a date-only transaction_date is a Baghdad day.
    expenseRows: [
      ...rows.expenses.map(row => ({ date: row.created_at, description: row.title || row.description || '', category: row.category || '', source: 'expense' as const, amount: numberValue(row.amount) })),
      ...rows.vouchers.map(row => ({ date: row.transaction_date ? `${row.transaction_date}T00:00:00+03:00` : row.created_at, description: row.description || '', category: row.category || '', source: 'voucher' as const, amount: numberValue(row.amount) })),
    ].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)),
    receivables: invoices.reduce((sum, row) => sum + row.remainingDebt, 0),
    paymentTotals: invoices.reduce<Record<string, number>>((sums, row) => { for (const [key, value] of row.shares) sums[key] = (sums[key] || 0) + value; return sums; }, {}),
    sellers: [...bySeller.values()].sort((a, b) => b.sales - a.sales).map(seller => permissions.canViewProfit ? seller : { id: seller.id, name: seller.name, invoiceCount: seller.invoiceCount, sales: seller.sales }),
    debtAges: ages,
    productSales, topProducts: productSales.slice(0, 5),
  };
}
