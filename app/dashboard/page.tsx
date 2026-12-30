'use client';
import HelpTip from '@/components/HelpTip';
import { SALES_ONLY } from '@/lib/old-debt';
import {SaleRequests} from '@/components/StoreControls';

import {EndDay} from '@/components/OwnerTools';
import { currencyDecimals, formatMoney, getSystemCurrency, useCurrencySubscription } from '@/lib/currency';
import { lineTotal, qtyLabel, qtyText, roundQty } from '@/lib/quantity';
import { isDebtSale, type Parts } from '@/lib/split-payment';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { ReviewQueue } from '@/components/invoices/Corrections';
import { useOrganization } from '@/components/organization-provider';
import { PaymentMark } from '@/components/PaymentMethod';
import { printInvoicePDF, type InvoiceData } from '@/lib/print-engine';
import {
  Activity, ArrowDownLeft, ArrowUpLeft, FileText,
  Lightbulb, Printer, Receipt, RefreshCw, TrendingDown, TrendingUp, Wallet, Clock, Banknote,
} from 'lucide-react';
import { PeriodNavigator, periodRange, type PeriodSelection } from '@/components/ui/PeriodNavigator';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { soundEngine } from '@/lib/sound-engine';
import { EmptyState, CardSkeleton } from '@/components/ui/EmptyState';
import { getCached, setCached } from '@/src/lib/fast-cache';
import { baghdadDayKey, previousPeriod, isMonthKey, monthKeyFromDate, shiftMonthKey } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { periodSelectionLabel } from '@/lib/month-selection';

import { getReceivables, type ReceivableCustomer } from '@/src/lib/debts';
import { loadDrawerReport, expectedDrawerCash } from '@/lib/cash-drawer';
import { voucherDateFilter, paymentShares } from '@/lib/reports';
import { catalogPages, rowsOfInvoices } from '@/lib/catalog-pages';
import { businessProfile, storeWords } from '@/lib/business-profiles';

type Invoice = {
  id?: string;
  invoice_number?: string;
  customer_name?: string;
  total_amount: number | string;
  subtotal_amount?: number | string;
  discount_amount?: number | string;
  discount_mode?: string;
  shipping_amount?: number | string;
  remaining_debt?: number | string;
  payment_type?: string;
  payment_method?: string | null;
  payments?: Parts | null;
  status?: string | null;
  payment_status?: string | null;
  created_at: string;
};
type InvoiceItem = { invoice_id: string; product_id: string | null; quantity: number | string; price: number | string; cost_price?: number | string | null; products?: { name?: string | null; cost_price?: number | string | null; buy_price?: number | string | null } | null };
type LowStockProduct = { id: string; name: string; quantity: number | string | null; min_stock: number | string | null; expiry_date?: string | null };
type Point = { key: string; label: string; amount: number; profit: number; invoices: number; fullDate: string };

const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const IQD = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const money = (value: number) => formatMoney(value);
const merchandise = (invoice: Invoice) => Math.max(0, Number(invoice.total_amount) - Number(invoice.shipping_amount || 0));
const compactAxisMoney = (value: number) => {
  const absolute = Math.abs(value);
  if (absolute >= 1_000_000) return `${(value / 1_000_000).toFixed(absolute >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (absolute >= 1_000) return `${(value / 1_000).toFixed(absolute >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return IQD.format(Math.round(value));
};
const baghdadDateFormatter = new Intl.DateTimeFormat('en-US', { timeZone: BAGHDAD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const baghdadHourFormatter = new Intl.DateTimeFormat('en-US', { timeZone: BAGHDAD_TIME_ZONE, hour: 'numeric', hour12: false });
const baghdadDateKey = (value: string | Date) => {
  const parts = baghdadDateFormatter.formatToParts(new Date(value));
  const part = (type: string) => parts.find(item => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};
const baghdadHour = (value: string | Date) => {
  const hour = Number(baghdadHourFormatter.format(new Date(value)));
  return hour === 24 ? 0 : hour;
};
// What the picked period is compared with; the day view needs the whole day before for its dashed line.
const comparedPeriod = (selection: PeriodSelection) => {
  if (selection.mode === 'daily') { const day = new Date(`${selection.date}T12:00:00+03:00`); day.setUTCDate(day.getUTCDate() - 1); const key = day.toISOString().slice(0, 10); const range = periodRange({ ...selection, date: key, startDate: key, endDate: key }); return range && { start: range.start.toISOString(), end: range.end.toISOString(), label: '' }; }
  return selection.mode === 'monthly' || selection.mode === 'yearly' ? previousPeriod(selection) : null;
};

function Sparkline({ values, positive = false }: { values: number[]; positive?: boolean }) {
  const min = Math.min(...values, 0);
  const range = Math.max(...values, 0) - min || 1;
  const points = values.map((value, index) => `${values.length === 1 ? 50 : index / (values.length - 1) * 100},${26 - (value - min) / range * 22}`).join(' ');
  const fillId = `spark-${useId().replace(/:/g, '')}`;
  const color = positive ? '#10B981' : '#D97736';
  return <svg className={`sparkline${positive ? ' is-positive' : ''}`} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.35" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs><path className="sparkline-track" d="M 0 28 H 100" /><polygon points={`0,30 ${points} 100,30`} fill={`url(#${fillId})`} /><polyline points={points} fill="none" /></svg>;
}

function AnimatedNumber({ value, format = money }: { value: number; format?: (value: number) => string }) {
  const [displayValue, setDisplayValue] = useState(0);
  const previousValue = useRef(0);

  useEffect(() => {
    const from = previousValue.current;
    const startedAt = performance.now();
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 850;
    let frame = 0;
    const tick = (now: number) => {
      const progress = duration ? Math.max(0, Math.min((now - startedAt) / duration, 1)) : 1;
      const eased = 1 - (1 - progress) ** 3;
      previousValue.current = progress === 1 ? value : from + (value - from) * eased;
      setDisplayValue(previousValue.current);
      if (progress < 1) frame = requestAnimationFrame(tick);

    };
    if (value !== from) frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span className="tabular-nums">{format(displayValue)}</span>;
}

export default function DashboardPage() {
  useCurrencySubscription();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { organization, organizationId, can, user, isOwner } = useOrganization();
  const [periodSelection, setPeriodSelection] = useSharedPeriod();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [stats, setStats] = useState({ expenses: 0, receivables: 0, cogs: 0, netSales: 0, previousSales: null as number | null, previousDay: null as Array<[number, number]> | null, drawerCash: null as number | null, debtorCount: 0 });
  const [lowStock, setLowStock] = useState<LowStockProduct[]>([]);
  const [expiring, setExpiring] = useState<LowStockProduct[]>([]);
  const [debtors, setDebtors] = useState<ReceivableCustomer[]>([]);
  const [invoiceItems, setInvoiceItems] = useState<InvoiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activePoint, setActivePoint] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<'bars' | 'area'>('bars');
  const [compareDay, setCompareDay] = useState(false);
  const [chartMetric, setChartMetric] = useState<'sales' | 'profit'>('sales');
  const [now, setNow] = useState<Date | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState('');

  const canFinance = can('manage_finance');
  const updatePeriodSelection = setPeriodSelection;

  useEffect(() => {
    const periodParam = searchParams.get('period');
    const monthParam = searchParams.get('month');
    const dateParam = searchParams.get('date');
    if (periodParam === 'today') setPeriodSelection(current => ({ ...current, mode: 'daily', date: dateParam || current.date, startDate: dateParam || current.date, endDate: dateParam || current.date }));
    else if (periodParam === 'last_month') {
      const month = shiftMonthKey(monthKeyFromDate(), -1);
      setPeriodSelection(current => ({ ...current, mode: 'monthly', month }));
    } else if (monthParam && isMonthKey(monthParam)) setPeriodSelection(current => ({ ...current, mode: 'monthly', month: monthParam }));
  }, [searchParams, setPeriodSelection]);
  const period = periodSelection.mode === 'daily' ? 'today' : periodSelection.mode === 'monthly' ? 'month' : periodSelection.mode === 'yearly' ? 'year' : 'all';
  const thisMonth = baghdadDateKey(now || new Date()).slice(0, 7);
  const selectedPeriodLabel = period === 'month' && periodSelection.month === thisMonth ? 'هذا الشهر'
    : period === 'year' && periodSelection.year === Number(thisMonth.slice(0, 4)) ? 'هذا العام'
      : periodSelectionLabel(periodSelection);
  const loadedAt = useRef(0);
  const fetchSeq = useRef(0);
  const fetchDashboard = useCallback(async () => {
    const seq = ++fetchSeq.current;
    const range = periodRange(periodSelection);
    const cacheKey = `dashboard:${user?.id}:${organizationId || 'default'}:${range?.start.toISOString() || 'all'}:${range?.end.toISOString() || 'all'}`;
    const cached = getCached<{ invoices: Invoice[]; invoiceItems: InvoiceItem[]; stats: typeof stats; lowStock: LowStockProduct[]; expiring?: LowStockProduct[]; debtors: ReceivableCustomer[] }>(cacheKey);
    if (cached) { setInvoices(cached.invoices); setInvoiceItems(cached.invoiceItems); setStats(cached.stats); setLowStock(cached.lowStock); setExpiring(cached.expiring || []); setDebtors(cached.debtors); setLoading(false); }
    else setLoading(true);
    setIsRefreshing(true);
    setLoadError('');
    const from = range?.start.toISOString() ?? '', to = range?.end.toISOString() ?? '';
    const previousRange = comparedPeriod(periodSelection);
    // Every list is read to its end: a cut list would show a wrong profit without any warning.
    const invoicePage = (a: number, b: number) => {
      const query = supabase.from('invoices').select('id,invoice_number,customer_name,total_amount,subtotal_amount,discount_amount,discount_mode,shipping_amount,remaining_debt,payment_type,payment_method,payments,status,payment_status,created_at').is('deleted_at', null).neq('status', 'returned').or(SALES_ONLY);
      return (range ? query.gte('created_at', from).lte('created_at', to) : query).order('created_at', { ascending: false }).order('id').range(a, b);
    };
    const expensePage = (a: number, b: number) => {
      const query = supabase.from('expenses').select('amount');
      return (range ? query.gte('created_at', from).lte('created_at', to) : query).order('created_at').order('id').range(a, b);
    };
    const voucherPage = (a: number, b: number) => {
      const query = supabase.from('vouchers').select('amount').eq('type', 'expense');
      return (range ? query.or(voucherDateFilter(from, to)) : query).order('created_at').order('id').range(a, b);
    };
    const previousPage = (a: number, b: number) => supabase.from('invoices').select('total_amount,created_at').is('deleted_at', null).neq('status', 'returned').or(SALES_ONLY).gte('created_at', previousRange!.start).lte('created_at', previousRange!.end).order('created_at').order('id').range(a, b);
    const saleRows = catalogPages(invoicePage);
    const [invoiceResult, itemsResult, expensesResult, expenseVouchersResult, receivables, productsResult, previousResult, drawer] = await Promise.all([
      saleRows,
      saleRows.then(({ data }) => rowsOfInvoices<InvoiceItem>((data || []).map(invoice => invoice.id), (ids, a, b) => supabase.from('invoice_items_costed').select('id, invoice_id, product_id, quantity, price, cost_price, products(name)').in('invoice_id', ids).order('id').range(a, b) as unknown as PromiseLike<{ data: InvoiceItem[] | null; error: null }>)),
      catalogPages(expensePage),
      catalogPages(voucherPage),
      canFinance ? getReceivables(organizationId).catch(() => null) : { customers: [], totalReceivables: 0 },
      catalogPages<LowStockProduct>((a, b) => supabase.from('products').select('id,name,quantity,min_stock,expiry_date').eq('no_stock', false).is('deleted_at', null).order('id').range(a, b)),
      previousRange ? catalogPages(previousPage) : null,
      canFinance ? loadDrawerReport().catch(() => null) : null,
    ]);
    // A newer period selection started its own load; drop this stale result.
    if (seq !== fetchSeq.current) return;
    const failed = [invoiceResult, itemsResult, expensesResult, expenseVouchersResult].find(result => result.error);
    if (failed || !receivables) {
      if (failed) console.error('Failed to load dashboard:', failed.error?.message);
      setLoadError('تعذر تحديث ملخص لوحة التحكم. تحقق من الاتصال ثم حاول مرة أخرى.');
      setLoading(false);
      setIsRefreshing(false);
      return;
    }
    const activeInvoices = (invoiceResult.data || []).filter(invoice => invoice.status !== 'returned');
    // Returned invoices are excluded from sales, so their lines must not count toward cost either.
    const activeIds = new Set(activeInvoices.map(invoice => invoice.id));
    const rows = (itemsResult.data || []).filter(item => activeIds.has(item.invoice_id));
    const sum = (values: Array<unknown>): number => values.reduce<number>((total, value) => total + Number(value || 0), 0);
    const cogs = rows.reduce((total, item) => total + Number(item.quantity || 0) * (Number(item.cost_price || 0) || Number(item.products?.cost_price || item.products?.buy_price || 0)), 0);
    // The posted total already includes any fixed or percentage discount.
    const netSales = activeInvoices.reduce((total, invoice) => total + merchandise(invoice), 0);
    setInvoices(activeInvoices);
    setInvoiceItems(rows);
    const nextStats = { expenses: sum((expensesResult.data || []).map(row => row.amount)) + sum((expenseVouchersResult.data || []).map(row => row.amount)), receivables: receivables.totalReceivables, cogs, netSales, previousSales: previousResult && !previousResult.error ? sum((previousResult.data || []).map(row => row.total_amount)) : null,
      // Sales of the day before as [milliseconds into that day, amount].
      previousDay: periodSelection.mode === 'daily' && previousRange && previousResult && !previousResult.error ? (previousResult.data || []).map((row): [number, number] => [new Date(row.created_at).getTime() - Date.parse(previousRange.start), Number(row.total_amount || 0)]) : null, drawerCash: drawer ? expectedDrawerCash(drawer.report) : null, debtorCount: receivables.customers.filter(customer => customer.balance > 0).length };
    // The limit typed in the product form; 5 when it was never set.
    const nextLowStock = (productsResult.data || []).filter(product => Number(product.quantity || 0) <= Number(product.min_stock ?? 5)).sort((a, b) => Number(a.quantity || 0) - Number(b.quantity || 0));
    const nextDebtors = receivables.customers.filter(customer => customer.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 3);
    // On the shelf and out of date within a month: sell or return it first.
    const lastDay = baghdadDayKey(new Date(Date.now() + 30 * 86_400_000));
    const nextExpiring = (productsResult.data || []).filter(product => product.expiry_date && product.expiry_date <= lastDay && Number(product.quantity || 0) > 0).sort((a, b) => a.expiry_date!.localeCompare(b.expiry_date!));
    setLowStock(nextLowStock);
    setExpiring(nextExpiring);
    setDebtors(nextDebtors);
    setCached(cacheKey, { invoices: activeInvoices, invoiceItems: rows, stats: nextStats, lowStock: nextLowStock, expiring: nextExpiring, debtors: nextDebtors });
    setStats(nextStats);
    setLastUpdated(new Date());
    loadedAt.current = Date.now();
    setLoading(false);
    setIsRefreshing(false);
  }, [organizationId, periodSelection, user?.id, canFinance]);

  useEffect(() => {
    setNow(new Date());
    void fetchDashboard();
    const onFocus = () => { if (Date.now() - loadedAt.current > 60_000) void fetchDashboard(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [fetchDashboard]);

  const points = useMemo<Point[]>(() => {
    if (!now) return [];
    // Hours of one day, days of a month or of a short range, otherwise twelve months.
    const range = periodRange(periodSelection);
    const days = range ? Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000) : 0;
    const unit = period === 'today' ? 'hour' : period === 'month' || (period === 'all' && days > 0 && days <= 31) ? 'day' : 'month';
    const keyOf = (value: string | Date) => unit === 'hour' ? `${baghdadDateKey(value)} ${baghdadHour(value)}` : unit === 'day' ? baghdadDateKey(value) : baghdadDateKey(value).slice(0, 7);
    const [lastYear, lastMonth] = (period === 'year' ? `${periodSelection.year}-12` : baghdadDateKey(range?.end ?? now)).split('-').map(Number);
    const count = unit === 'hour' ? 24 : unit === 'day' ? days : 12;
    const dates = Array.from({ length: count }, (_, index) => unit === 'month'
      ? new Date(Date.UTC(lastYear, lastMonth - 12 + index, 1))
      : new Date(range!.start.getTime() + index * (unit === 'hour' ? 3_600_000 : 86_400_000)));
    const costs = new Map<string, number>();
    for (const item of invoiceItems) costs.set(item.invoice_id, (costs.get(item.invoice_id) || 0) + Number(item.quantity || 0) * (Number(item.cost_price || 0) || Number(item.products?.cost_price || item.products?.buy_price || 0)));
    const groups = new Map<string, { amount: number; profit: number; invoices: number }>();
    for (const invoice of invoices) {
      const key = keyOf(invoice.created_at);
      const group = groups.get(key) || { amount: 0, profit: 0, invoices: 0 };
      group.amount += Number(invoice.total_amount || 0); group.profit += merchandise(invoice) - (costs.get(invoice.id || '') || 0); group.invoices += 1;
      groups.set(key, group);
    }
    const labelStep = unit === 'hour' ? 3 : unit === 'month' ? 1 : Math.max(1, Math.ceil(count / 7));
    return dates.map((date, index) => {
      const group = groups.get(keyOf(date)) || { amount: 0, profit: 0, invoices: 0 };
      const label = unit === 'hour' ? `${String(index).padStart(2, '0')}:00` : unit === 'month' ? date.toLocaleDateString('ar-IQ-u-nu-latn', { month: 'short', timeZone: 'Asia/Baghdad' }) : baghdadDateKey(date).slice(5).split('-').reverse().join('/');
      const fullDate = unit === 'hour' ? `${periodSelection.date} · ${label}` : date.toLocaleDateString('ar-IQ-u-nu-latn', { year: 'numeric', month: 'long', ...(unit === 'day' ? { day: 'numeric' as const } : {}), timeZone: 'Asia/Baghdad' });
      return { key: `${date.toISOString()}-${index}`, label: index === count - 1 || index % labelStep === 0 ? label : '', ...group, fullDate };
    });
  }, [invoices, invoiceItems, period, periodSelection, now]);

  const sales = invoices.filter(invoice => invoice.status !== 'returned').reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const profit = stats.netSales - stats.cogs - stats.expenses;
  const profitMargin = stats.netSales > 0 ? profit / stats.netSales * 100 : 0;
  const viewingToday = periodSelectionLabel(periodSelection) === 'اليوم';
  const dayBefore = viewingToday ? 'أمس' : 'اليوم السابق';
  // Today is still running, so it is compared with yesterday up to the same time.
  const elapsed = viewingToday ? (lastUpdated || now || new Date()).getTime() - periodRange(periodSelection)!.start.getTime() : Infinity;
  const previousSales = stats.previousDay ? stats.previousDay.reduce((total, [time, amount]) => time <= elapsed ? total + amount : total, 0) : stats.previousSales;
  const comparing = compareDay && period === 'today' && chartMetric === 'sales' && Boolean(stats.previousDay);
  const previousHours: number[] = comparing ? Array(24).fill(0) : [];
  if (comparing) for (const [time, amount] of stats.previousDay!) previousHours[Math.min(23, Math.floor(time / 3_600_000))] += amount;
  const chartPoints = chartMetric === 'profit' ? points.map(point => ({ ...point, amount: point.profit })) : points;
  const rawChartMax = Math.max(...chartPoints.map(point => point.amount), ...previousHours, 0);
  const chartStep = rawChartMax > 0 ? Math.max(1, Math.ceil(rawChartMax / 4)) : 1;
  const chartMin = Math.min(...chartPoints.map(point => point.amount), 0);
  const chartMax = rawChartMax > 0 ? chartStep * 4 : Math.max(chartStep, Math.abs(chartMin));
  const chartAverage = chartPoints.reduce((sum, point) => sum + point.amount, 0) / Math.max(chartPoints.length, 1);
  const peak = chartPoints.reduce((best, point) => point.amount > best.amount ? point : best, chartPoints[0] || { amount: 0, fullDate: '' });
  const chartWidth = 900, chartHeight = 230, padding = { top: 14, right: 24, bottom: 38, left: 70 };
  const plotWidth = chartWidth - padding.left - padding.right, plotHeight = chartHeight - padding.top - padding.bottom;
  const coordinates = chartPoints.map((point, index) => ({ ...point, x: padding.left + (chartPoints.length === 1 ? plotWidth / 2 : index / (chartPoints.length - 1) * plotWidth), y: padding.top + plotHeight - Math.max(0, point.amount) / Math.max(chartMax, 1) * plotHeight }));
  const barWidth = Math.min(24, plotWidth / Math.max(chartPoints.length, 1) * 0.58);
  const barVisible = barWidth >= 2;
  const tooltipPosition = (point: { x: number; y: number }) => ({
    x: point.x < chartWidth / 2 ? Math.min(point.x + 18, chartWidth - 220) : Math.max(padding.left, point.x - 220),
    y: point.y < 105 ? Math.min(point.y + 18, chartHeight - 76) : Math.max(2, point.y - 86),
  });
  const curve = (line: Array<{ x: number; y: number }>) => line.map((point, index) => { if (!index) return `M ${point.x} ${point.y}`; const previous = line[index - 1]; const midpoint = (previous.x + point.x) / 2; return `C ${midpoint} ${previous.y}, ${midpoint} ${point.y}, ${point.x} ${point.y}`; }).join(' ');
  const linePath = curve(coordinates);
  const previousPath = curve(previousHours.map((amount, index) => ({ x: coordinates[index]?.x ?? 0, y: padding.top + plotHeight - amount / Math.max(chartMax, 1) * plotHeight })));
  const areaPath = linePath ? `${linePath} L ${padding.left + plotWidth} ${padding.top + plotHeight} L ${padding.left} ${padding.top + plotHeight} Z` : '';
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(ratio => Math.round(chartMax * ratio / chartStep) * chartStep);
  // Latest sales of the picked period (invoices are already filtered to it, newest first).
  const periodInvoices = now ? invoices.filter(invoice => invoice.status !== 'returned') : [];
  const recentInvoices = periodInvoices.slice(0, 5);
  const periodName = periodSelectionLabel(periodSelection);
  const paidBy = invoices.reduce((totals, invoice) => { for (const [key, value] of paymentShares(invoice)) totals[key] += value; return totals; }, { cash: 0, credit: 0, transfer: 0 });
  const salesChange = previousSales ? (sales - previousSales) / previousSales * 100 : null;
  const comparisonNote = salesChange === null ? '' : ` · ${salesChange >= 0 ? '▲' : '▼'} ${Math.abs(salesChange).toFixed(0)}% عن ${periodSelection.mode === 'daily' ? `${dayBefore}${viewingToday ? ' لنفس الوقت' : ''}` : comparedPeriod(periodSelection)?.label}`;

  const printDashboardInvoice = async (invoice: Invoice) => {
    const [{ data: details }, { data: items }] = await Promise.all([
      supabase.from('invoices').select('customer_phone,customer_type,order_type,table_no,notes,payment_currency,exchange_rate,installments').eq('id', invoice.id || '').maybeSingle(),
      supabase.from('invoice_items').select('quantity,price,products(name,by_weight)').eq('invoice_id', invoice.id || ''),
    ]);
    if (!details || !items) { setLoadError('تعذر تحميل تفاصيل الفاتورة للطباعة. حاول مرة أخرى.'); return; }
    const total = Number(invoice.total_amount || 0), subtotal = Number(invoice.subtotal_amount ?? total), discount = Number(invoice.discount_amount || 0), remaining = Number(invoice.remaining_debt || 0);
    const percent = invoice.discount_mode === 'percent' && subtotal > 0;
    const invoiceForPrint: InvoiceData = {
      invoiceNumber: invoice.invoice_number || invoice.id?.slice(0, 8) || '—', createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: details.customer_phone || undefined, customerType: details.customer_type === 'online' ? 'online' : 'in_store', orderType: details.order_type, tableNo: details.table_no, paymentMethod: invoice.payment_method, paymentType: isDebtSale(invoice) ? 'credit' : 'cash', payments: invoice.payments, installments: details.installments,
      lines: (items as unknown as Array<{ quantity: number; price: number; products: { name?: string | null; by_weight?: boolean | null } | null }>).map(item => ({ name: item.products?.name || 'مبيعات عامة', qty: Number(item.quantity || 0), price: Number(item.price || 0), weight: Boolean(item.products?.by_weight), total: lineTotal(Number(item.price || 0), Number(item.quantity || 0), currencyDecimals()) })),
      subtotal, discount: percent ? discount / subtotal * 100 : discount, discountMode: percent ? 'percent' : 'amount', shipping: Number(invoice.shipping_amount || 0), total, paid: Math.max(0, total - remaining), remaining, notes: details.notes || undefined, currency: getSystemCurrency(), paymentCurrency: details.payment_currency, exchangeRate: details.exchange_rate, rateCurrency: organization.secondary_currency,
    };
    soundEngine.playPrint();
    await printInvoicePDF(invoiceForPrint, organization);
  };

  const periodQuery = (() => {
    if (periodSelection.mode === 'daily') return `period=today&date=${encodeURIComponent(periodSelection.date)}`;
    if (periodSelection.mode === 'monthly') return `month=${encodeURIComponent(periodSelection.month)}`;
    if (periodSelection.mode === 'custom') return `period=custom&from=${encodeURIComponent(periodSelection.startDate)}&to=${encodeURIComponent(periodSelection.endDate)}`;
    if (periodSelection.mode === 'yearly') return `period=year&year=${periodSelection.year}`;
    return 'period=all';
  })();
  const periodScope = `خلال ${selectedPeriodLabel}`;
  const canProfit = can('view_dashboard_profits');
  // Without the finance permission the expenses are hidden, so only the gross figure is true.
  const profitName = canFinance ? 'صافي الربح' : 'مجمل الربح';
  const kpiCards = [
    { title: `المبيعات ${periodScope}`, value: sales, href: `/dashboard/sales?${periodQuery}`, icon: TrendingUp, tone: 'emerald' as const, spark: points.map(point => point.amount), note: `نقدي ${money(paidBy.cash)}${paidBy.transfer ? ` · إلكتروني ${money(paidBy.transfer)}` : ''} · آجل ${money(paidBy.credit)}${comparisonNote}`, show: true },
    { title: `${profitName} ${periodScope}`, value: profit, href: `/dashboard/reports?${periodQuery}`, icon: profit >= 0 ? Activity : TrendingDown, tone: profit >= 0 ? 'emerald' as const : 'rose' as const, spark: points.map(point => point.profit), note: `هامش ${profitMargin.toFixed(1)}% · تكلفة ${money(stats.cogs)}${canFinance ? ` · مصاريف ${money(stats.expenses)}` : ' · بدون المصاريف'}`, show: canProfit },
    { title: 'النقد المتوقع في الصندوق', value: stats.drawerCash, href: '/dashboard/closing', icon: Banknote, tone: 'neutral' as const, note: stats.drawerCash === null ? 'تعذر الحساب، حدّث الصفحة' : 'حسب آخر تقفيل وحركة النقد', show: canFinance },
    { title: 'الديون المستحقة', value: stats.receivables, href: '/dashboard/debts', icon: Wallet, tone: 'copper' as const, note: stats.debtorCount ? `الرصيد الحالي · ${stats.debtorCount} عميل مدين` : 'لا توجد ديون حالياً', show: canFinance },
  ].filter(card => card.show);
  const topProducts = (() => {
    const totals = new Map<string, { name: string; quantity: number; sales: number }>();
    for (const item of invoiceItems) {
      const name = item.products?.name; if (!name) continue;
      const row = totals.get(name) || { name, quantity: 0, sales: 0 };
      row.quantity = roundQty(row.quantity + Number(item.quantity || 0)); row.sales += lineTotal(Number(item.price || 0), Number(item.quantity || 0), currencyDecimals());
      totals.set(name, row);
    }
    return [...totals.values()].sort((a, b) => b.quantity - a.quantity || b.sales - a.sales).slice(0, 5);
  })();
  const words = storeWords(organization);
  const quickActions = [
    { name: 'فاتورة', href: '/dashboard/invoicing', icon: FileText, primary: true },
    { name: 'تحصيل', href: '/dashboard/debts', icon: Wallet, tone: 'text-emerald-400' },
    { name: 'مصروف', href: '/dashboard/finance/expenses?action=new-expense', icon: ArrowDownLeft, tone: 'text-rose-400' },
  ];

  const quickActionLinks = quickActions.map(({ name, href, icon: Icon, primary, tone }) => <Link key={href} href={href} className={`inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm sm:px-4 font-semibold transition-all ${primary ? 'bg-[var(--accent)] text-[#1A1209] shadow-[0_4px_16px_rgba(217,119,54,.35)] hover:bg-[var(--accent-hover)]' : 'text-slate-200 hover:bg-white/[0.06] hover:text-white'}`}><Icon className={`h-4 w-4 ${tone || ''}`} strokeWidth={2} />{primary ? <><span className="sm:hidden">{words.newSale.split(' ')[0]}</span><span className="hidden sm:inline">{words.newSale}</span></> : name}</Link>);
  return <div className="dashboard-content space-y-6 bg-[#09090b] text-[#F1F5F9]">
    {loadError && <div role="alert" className="dashboard-error flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-200"><span>{loadError}</span><button type="button" onClick={() => void fetchDashboard()} className="rounded-lg border border-rose-300/50 px-3 py-1.5 font-bold text-rose-100 transition-colors hover:bg-rose-500/20" disabled={isRefreshing}>{isRefreshing ? 'جارٍ التحديث...' : 'إعادة المحاولة'}</button></div>}
    <section className="dashboard-heading grid items-center gap-3 lg:grid-cols-[1fr_auto_1fr]">
      <div className="flex items-center gap-2">
        <h1 className="text-xl font-semibold">ملخص النشاط</h1>
        <HelpTip title="ملخص النشاط">اختر الفترة لمراجعة المبيعات والربح. النقد المتوقع والديون يوضّحان وضع الصندوق والعملاء الحالي. اضغط على بطاقة لفتح تفاصيلها.</HelpTip>
        <button type="button" onClick={() => void fetchDashboard()} className="dashboard-refresh-button inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#3F3F46] bg-[#18181B] text-slate-300 transition-colors hover:border-orange-400 hover:text-orange-200 disabled:cursor-wait disabled:opacity-60" disabled={isRefreshing} aria-label="تحديث بيانات لوحة التحكم" title={lastUpdated ? `آخر تحديث ${lastUpdated.toLocaleTimeString('ar-IQ-u-nu-latn', { hour: '2-digit', minute: '2-digit' })}` : 'تحديث'}><RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} /></button>
      </div>
      <nav aria-label="إجراءات سريعة" className="hidden items-center gap-1 justify-self-center rounded-2xl border border-[#3F3F46] bg-[#18181B] p-1 shadow-[0_8px_24px_rgba(0,0,0,.35)] sm:inline-flex">{quickActionLinks}</nav>
      <div className="flex flex-wrap items-center gap-2 lg:justify-self-end">
        <PeriodNavigator value={periodSelection} onChange={updatePeriodSelection} />
      </div>
    </section>
    {isOwner && organizationId && period==='today' && !loading && !isRefreshing && !loadError && <EndDay key={organizationId+periodSelection.date} store={organizationId} date={periodSelection.date} sales={stats.netSales} expenses={stats.expenses} profit={profit}/>}
    {isOwner && <SaleRequests key={'limits:' + user?.id + ':' + organizationId} />}
    {isOwner && <ReviewQueue key={user?.id + ':' + organizationId} saved={fetchDashboard} />}
    {loading ? <CardSkeleton /> : <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="مؤشرات الأداء">{kpiCards.map(({ title, value, href, icon: Icon, tone, note, spark }, index) => <Link key={title} href={href} className="group block min-w-0 cursor-pointer rounded-2xl" aria-label={`${title}: ${value === null ? 'غير متوفر' : money(value)}`} style={{ animationDelay: `${index * 70}ms` }}>
      <Card className={`card-3d kpi-card tone-${tone} h-full border border-white/[0.07] bg-[#141417] shadow-lg rounded-2xl transition-all duration-300 group-hover:-translate-y-1 group-hover:border-[#3F3F46] group-hover:shadow-md group-active:scale-[0.985]`}>
        <CardContent className="kpi-row flex items-start gap-3 p-3 sm:p-4">
          <div className="min-w-0 flex-1">
            <p className="text-[12px] leading-snug text-slate-400 sm:text-[13px]">{title}</p>
            <p className={`mt-1 break-words text-lg font-semibold leading-tight tabular-nums text-slate-100 sm:text-xl ${value !== null && value < 0 ? 'text-rose-500' : ''}`}>{value === null ? '—' : <AnimatedNumber value={value} />}</p>
            <p className="mt-1 text-[11px] leading-snug text-slate-400">{note}</p>
          </div>
          <div className="hidden shrink-0 items-start gap-2 sm:flex">{spark && spark.length > 1 && <div className="kpi-spark w-20"><Sparkline values={spark} positive={tone === 'emerald'} /></div>}<span className={`kpi-icon ${tone === 'copper' ? 'is-copper' : tone === 'emerald' ? 'is-emerald' : ''}`}><Icon className="h-[18px] w-[18px]" strokeWidth={1.5} /></span></div>
        </CardContent>
      </Card>
    </Link>)}</section>}
    {!loading && (lowStock.length > 0 || expiring.length > 0 || (canFinance && debtors.length > 0)) && <section className="dashboard-attention" aria-label="يحتاج انتباهك">
      <p className="dashboard-attention-kicker">⚠ يحتاج انتباهك</p>
      <div className="dashboard-attention-grid">
        {expiring.slice(0, 3).map(product => { const days = Math.round((Date.parse(product.expiry_date!) - Date.parse(baghdadDayKey())) / 86_400_000); return <Link key={'e' + product.id} href="/dashboard/inventory" className="dashboard-attention-item"><span className="dashboard-attention-value">{days < 0 ? 'منتهي' : days === 0 ? 'اليوم' : `${days} يوم`}</span><span><strong>{product.name}</strong><small>{days < 0 ? `انتهت صلاحيته ${product.expiry_date}` : 'تنتهي صلاحيته'} · باقي {qtyText(product.quantity)}</small></span><ArrowUpLeft /></Link>; })}
        {expiring.length > 3 && <Link href="/dashboard/inventory" className="dashboard-attention-item"><span className="dashboard-attention-value">+{expiring.length - 3}</span><span><strong>مواد ثانية قربت تنتهي</strong><small>افتح المخزون</small></span><ArrowUpLeft /></Link>}
        {lowStock.slice(0, 3).map(product => <Link key={product.id} href="/dashboard/inventory" className="dashboard-attention-item"><span className="dashboard-attention-value">{qtyText(product.quantity)}</span><span><strong>{product.name}</strong><small>مخزون منخفض</small></span><ArrowUpLeft /></Link>)}
        {lowStock.length > 3 && <Link href="/dashboard/inventory" className="dashboard-attention-item"><span className="dashboard-attention-value">+{lowStock.length - 3}</span><span><strong>منتجات أخرى منخفضة</strong><small>افتح المخزون</small></span><ArrowUpLeft /></Link>}
        {canFinance && debtors.map(debtor => <Link key={debtor.id} href={debtor.customerId ? `/dashboard/customers/${debtor.customerId}` : '/dashboard/debts'} className="dashboard-attention-item receivable"><span className="dashboard-attention-value">{money(debtor.balance)}</span><span><strong>{debtor.name}</strong><small>تحصيل</small></span><ArrowUpLeft /></Link>)}
      </div>
    </section>}
    {!loading && (() => { const tips = businessProfile(organization.business_category).tips; return <p className="flex items-start gap-2 rounded-xl border border-white/[0.07] bg-[#141417] px-4 py-3 text-sm text-slate-300"><Lightbulb className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" strokeWidth={1.75} />{tips[new Date().getDate() % tips.length]}</p>; })()}
    <nav aria-label="إجراءات سريعة" className="grid grid-cols-3 gap-1 rounded-2xl border border-[#3F3F46] bg-[#18181B] p-1 sm:hidden">{quickActionLinks}</nav>
    <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">      <Card className="sales-chart-card lg:col-span-2 overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5"><div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm text-slate-400">اتجاه {chartMetric === 'profit' ? profitName : 'المبيعات'}</p><div className="mt-1 flex items-baseline gap-2"><h2 className="text-2xl font-semibold"><AnimatedNumber value={chartMetric === 'profit' ? profit : sales} /></h2><span className="text-xs text-slate-400">{selectedPeriodLabel}</span>{period === 'today' && chartMetric === 'sales' && stats.previousDay && <button type="button" aria-pressed={comparing} onClick={() => setCompareDay(on => !on)} className="rounded-md px-1.5 py-1 text-xs text-slate-400 underline decoration-dotted underline-offset-4 transition-colors hover:text-slate-100">{comparing ? 'إخفاء المقارنة' : `قارن مع ${dayBefore}`}</button>}</div>
        {comparing && <p className="mt-1 text-xs text-slate-400"><span aria-hidden="true" className="ml-1.5 inline-block w-4 border-t-2 border-dashed border-slate-400 align-middle" />{dayBefore}{viewingToday ? ' لنفس الوقت' : ''} <strong className="font-semibold tabular-nums text-slate-200">{money(previousSales || 0)}</strong>{viewingToday && <> · {dayBefore} كاملاً <strong className="font-semibold tabular-nums text-slate-200">{money(stats.previousSales || 0)}</strong></>}</p>}
        </div><div className="flex flex-wrap items-center gap-2"><div className="chart-metric-switch" role="group" aria-label="مؤشر المخطط"><button type="button" className={chartMetric === 'sales' ? 'is-selected' : ''} onClick={() => setChartMetric('sales')}>المبيعات</button>{canProfit && <button type="button" className={chartMetric === 'profit' ? 'is-selected' : ''} onClick={() => setChartMetric('profit')}>{profitName}</button>}</div><div className="chart-mode-switch" role="group" aria-label="نوع مخطط المبيعات"><button type="button" className={chartMode === 'bars' ? 'is-selected' : ''} onClick={() => setChartMode('bars')}>أعمدة</button><button type="button" className={chartMode === 'area' ? 'is-selected' : ''} onClick={() => setChartMode('area')}>منحنى</button></div></div></div><figure className="sales-chart-figure" aria-label={`${chartMetric === 'profit' ? profitName : 'المبيعات'} خلال ${selectedPeriodLabel}`}><div className="sales-chart-plot w-full overflow-hidden" dir="ltr"><svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label={`مخطط ${chartMetric === 'profit' ? profitName : 'المبيعات'} اليومي`} preserveAspectRatio="none"><defs><linearGradient id="sales-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#10B981" stopOpacity=".25" /><stop offset="100%" stopColor="#10B981" stopOpacity="0" /></linearGradient><linearGradient id="sales-bars" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#34D399" stopOpacity=".95" /><stop offset="100%" stopColor="#10B981" stopOpacity=".35" /></linearGradient></defs>{yTicks.map((tick, index) => { const y = padding.top + plotHeight - index / 4 * plotHeight; return <g key={`${tick}-${index}`}><line x1={padding.left} x2={padding.left + plotWidth} y1={y} y2={y} className="chart-gridline" /><text x={padding.left - 10} y={y + 4} textAnchor="end" className="chart-axis-label">{compactAxisMoney(tick)}</text></g>; })}{Array.from({ length: 13 }, (_, i) => { const x = padding.left + i / 12 * plotWidth; return <line key={`vgrid-${i}`} x1={x} x2={x} y1={padding.top} y2={padding.top + plotHeight} className="chart-gridline" />; })}{chartMode === 'area' && <><path d={areaPath} fill="url(#sales-area)" /><path d={linePath} fill="none" className="chart-sales-line" /></>}{chartMode === 'bars' && coordinates.map((point, index) => barVisible ? <rect key={`bar-${point.key}`} x={point.x - barWidth / 2} y={point.y} width={barWidth} height={padding.top + plotHeight - point.y} rx="5" className={`chart-sales-bar ${activePoint === index ? 'is-active' : ''}`} onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} /> : <circle key={`bar-dot-${point.key}`} cx={point.x} cy={point.y} r="3" className="chart-sales-bar-dot" onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} />)}{comparing && <path d={previousPath} fill="none" stroke="#94A3B8" strokeWidth="2" strokeDasharray="5 5" strokeLinecap="round" pointerEvents="none" />}{coordinates.map((point, index) => <g key={point.key} onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} onFocus={() => setActivePoint(index)} onBlur={() => setActivePoint(null)} onClick={() => setActivePoint(activePoint === index ? null : index)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setActivePoint(activePoint === index ? null : index); } }} tabIndex={0} role="button" aria-pressed={activePoint === index} aria-label={`${point.fullDate}: ${money(point.amount)}, ${point.invoices} فواتير`} className="chart-point-hit"><rect x={point.x - Math.max(barWidth, 16) / 2} y={padding.top} width={Math.max(barWidth, 16)} height={plotHeight} fill="transparent" />{activePoint === index && <><line x1={point.x} x2={point.x} y1={padding.top} y2={padding.top + plotHeight} className="chart-crosshair" />{chartMode === 'area' && <circle cx={point.x} cy={point.y} r="5" className="chart-active-dot" />}<g className="chart-tooltip"><rect x={tooltipPosition(point).x} y={tooltipPosition(point).y} width="202" height="70" rx="10" /><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 22} textAnchor="middle">{point.fullDate}</text><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 41} textAnchor="middle" direction="rtl">{money(point.amount)}</text><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 59} textAnchor="middle" direction="rtl" className="chart-tooltip-date">{point.invoices} فواتير{comparing ? ` · ${dayBefore} ${money(previousHours[index] || 0)}` : ''}</text></g></>}</g>)}{coordinates.map((point, index) => point.label ? <text key={`label-${point.key}`} x={point.x} y={chartHeight - 16} textAnchor={index === 0 ? 'start' : index === coordinates.length - 1 ? 'end' : 'middle'} className="chart-axis-label chart-date-label">{point.label}</text> : null)}</svg></div><figcaption className="chart-summary"><span>متوسط {chartMetric === 'profit' ? 'الربح' : 'المبيعات'} <strong>{money(chartAverage)}</strong></span><span className="chart-summary-divider" aria-hidden="true">|</span><span>{period === 'today' ? 'أعلى ساعة' : 'أعلى يوم'} <strong>{peak?.fullDate ? `${peak.fullDate} — ${money(peak.amount)}` : '—'}</strong></span></figcaption></figure></CardContent></Card>
      <Card className="top-products-card rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5">
        <div className="mb-4 flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">الأكثر مبيعاً</h2><span className="text-xs text-slate-400">{selectedPeriodLabel}</span></div>
        {topProducts.length ? <ol className="space-y-3">{topProducts.map((product, index) => <li key={product.name} className="flex items-center gap-3">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/[0.05] text-xs font-semibold text-slate-300">{index + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline justify-between gap-2"><span className="truncate text-sm text-slate-100" title={product.name}>{product.name}</span><strong className="shrink-0 text-sm tabular-nums">{money(product.sales)}</strong></div>
            <div className="mt-1.5 h-1.5 rounded-full bg-white/[0.05]"><div className="h-full rounded-full bg-emerald-500/70" style={{ width: `${product.quantity / Math.max(topProducts[0].quantity, 1) * 100}%` }} /></div>
            <span className="mt-1 block text-[11px] text-slate-400">{Number.isInteger(product.quantity) ? `${IQD.format(product.quantity)} قطعة` : qtyLabel(product.quantity)}</span>
          </div>
        </li>)}</ol> : <p className="py-8 text-center text-sm text-slate-400">لا توجد مبيعات في هذه الفترة</p>}
      </CardContent></Card>
    </section>
    <Card className="activity-card rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5"><div className="activity-header mb-5 flex flex-wrap items-center justify-between gap-3"><div><p className="activity-kicker">آخر عمليات البيع</p><h2 className="mt-1 text-lg font-semibold">{viewingToday ? 'حركة اليوم' : `حركة ${periodName}`}</h2></div><div className="flex items-center gap-2"><span className="activity-count">{periodInvoices.length} عمليات</span><Button variant="ghost" size="sm" onClick={() => router.push('/dashboard/sales')}>عرض الكل <ArrowUpLeft className="mr-1 h-4 w-4" /></Button></div></div>{recentInvoices.length ? <div className="activity-table"><div className="activity-columns" aria-hidden="true"><span>الفاتورة</span><span>العميل</span><span>الوقت</span><span>طريقة الدفع</span><span>المبلغ</span><span /></div>{recentInvoices.map(invoice => <div key={invoice.id || invoice.created_at} className="activity-row"><span className="activity-invoice"><span className="activity-invoice-icon"><Receipt className="h-4 w-4" /></span>{invoice.invoice_number || 'فاتورة بيع'}</span><span className="activity-customer">{invoice.customer_name || 'عميل نقدي'}</span><span className="activity-time"><span className="block">{formatBaghdadDateTime(invoice.created_at).date}</span><span className="mt-0.5 flex items-center gap-1 text-xs text-slate-400"><Clock className="h-3 w-3" />{formatBaghdadDateTime(invoice.created_at).time}</span></span><span className={`activity-payment ${invoice.payment_type === 'credit' || invoice.payment_type === 'آجل' ? 'is-credit' : ''}`}>{invoice.payment_type === 'credit' || invoice.payment_type === 'آجل' ? 'آجل' : <PaymentMark method={invoice.payment_method} />}</span><strong className="activity-amount">{money(Number(invoice.total_amount || 0))}</strong><button type="button" onClick={() => void printDashboardInvoice(invoice)} aria-label="طباعة الفاتورة"><Printer className="h-4 w-4" /></button></div>)}</div> : <EmptyState title={viewingToday ? 'لا توجد فواتير اليوم بعد' : `لا توجد فواتير في ${periodName}`} description={viewingToday ? 'أنشئ أول فاتورة اليوم لتظهر حركة البيع هنا.' : 'اختر فترة أخرى من أعلى الصفحة، أو أنشئ فاتورة جديدة.'} actionLabel="إنشاء أول فاتورة" onAction={() => router.push('/dashboard/invoicing')} />}</CardContent></Card>
  </div>;
}
