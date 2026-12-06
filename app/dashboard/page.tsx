'use client';

import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Icon3D } from '@/components/ui/Icon3D';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useOrganization } from '@/components/organization-provider';
import { printInvoicePDF, type InvoiceData } from '@/lib/print-engine';
import {
  Activity, ArrowDownLeft, ArrowUpLeft, CalendarDays, FileText, PackagePlus,
  Printer, Receipt, RefreshCw, TrendingDown, TrendingUp, Wallet, Clock, Banknote, ArrowLeftRight,
} from 'lucide-react';
import { PeriodNavigator, createPeriodSelection, periodRange, type PeriodSelection } from '@/components/ui/PeriodNavigator';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { soundEngine } from '@/lib/sound-engine';
import { EmptyState, CardSkeleton } from '@/components/ui/EmptyState';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';
import { isMonthKey, MONTH_SELECTION_STORAGE_KEY } from '@/lib/month-selection';
import { getReceivables } from '@/src/lib/debts';

type Period = 'today' | 'month' | 'year' | 'all';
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
  status?: string | null;
  payment_status?: string | null;
  created_at: string;
};
type InvoiceItem = { invoice_id: string; product_id: string | null; quantity: number | string; price: number | string; cost_price?: number | string | null; products?: { name?: string | null; cost_price?: number | string | null; buy_price?: number | string | null } | null };
type Point = { key: string; label: string; amount: number; profit: number; invoices: number; fullDate: string };

const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const IQD = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const money = (value: number) => `${IQD.format(Math.round(value))} ${currencySymbol()}`;
const compactMoney = (value: number) => `${IQD.format(Math.round(value))} ${currencySymbol()}`;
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
const dateKey = (date: Date) => baghdadDateKey(date);
const periodLabel: Record<Period, string> = { today: 'اليوم', month: 'هذا الشهر', year: 'هذا العام', all: 'كل الفترات' };

function Sparkline({ values, positive = false }: { values: number[]; positive?: boolean }) {
  const min = Math.min(...values, 0);
  const range = Math.max(...values, 0) - min || 1;
  const points = values.map((value, index) => `${values.length === 1 ? 50 : index / (values.length - 1) * 100},${26 - (value - min) / range * 22}`).join(' ');
  const fillId = `spark-${useId().replace(/:/g, '')}`;
  const color = positive ? '#10B981' : '#D97736';
  return <svg className={`sparkline${positive ? ' is-positive' : ''}`} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.35" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs><path className="sparkline-track" d="M 0 28 H 100" /><polygon points={`0,30 ${points} 100,30`} fill={`url(#${fillId})`} /><polyline points={points} fill="none" /></svg>;
}

function AnimatedNumber({ value, format = money }: { value: number; format?: (value: number) => string }) {
  const [displayValue, setDisplayValue] = useState(value);
  const previousValue = useRef(value);

  useEffect(() => {
    const from = previousValue.current;
    const startedAt = performance.now();
    const duration = 400;
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min((now - startedAt) / duration, 1);
      const eased = 1 - (1 - progress) ** 3;
      setDisplayValue(from + (value - from) * eased);
      if (progress < 1) frame = requestAnimationFrame(tick);
      else previousValue.current = value;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return <span className="tabular-nums">{format(displayValue)}</span>;
}

export default function DashboardPage() {
  useCurrencySubscription();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { organization, organizationId, can } = useOrganization();
  const [periodSelection, setPeriodSelection] = useState<PeriodSelection>(() => createPeriodSelection(new Date(), 'monthly'));
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [hoveredSegment, setHoveredSegment] = useState<string | null>(null);
  const [stats, setStats] = useState({ purchases: 0, expenses: 0, receivables: 0, cogs: 0, netSales: 0, cashIn: 0 });
  const [invoiceItems, setInvoiceItems] = useState<InvoiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [activePoint, setActivePoint] = useState<number | null>(null);
  const [chartMode, setChartMode] = useState<'bars' | 'area'>('area');
  const [chartMetric, setChartMetric] = useState<'sales' | 'profit'>('sales');
  const [now, setNow] = useState<Date | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [loadError, setLoadError] = useState('');

  const updatePeriodSelection = useCallback((next: PeriodSelection) => {
    setPeriodSelection(next);
    if (next.mode === 'monthly' && isMonthKey(next.month)) window.localStorage.setItem(MONTH_SELECTION_STORAGE_KEY, next.month);
  }, []);

  useEffect(() => {
    const periodParam = searchParams.get('period');
    const monthParam = searchParams.get('month');
    const dateParam = searchParams.get('date');
    if (periodParam === 'today') setPeriodSelection(current => ({ ...current, mode: 'daily', date: dateParam || current.date, startDate: dateParam || current.date, endDate: dateParam || current.date }));
    else if (periodParam === 'last_month') {
      const previous = new Date(); previous.setMonth(previous.getMonth() - 1);
      const month = `${previous.getFullYear()}-${String(previous.getMonth() + 1).padStart(2, '0')}`;
      setPeriodSelection(current => ({ ...current, mode: 'monthly', month }));
    } else if (monthParam && isMonthKey(monthParam)) setPeriodSelection(current => ({ ...current, mode: 'monthly', month: monthParam }));
  }, [searchParams]);
  const period = periodSelection.mode === 'daily' ? 'today' : periodSelection.mode === 'monthly' ? 'month' : periodSelection.mode === 'yearly' ? 'year' : 'all';
  const selectedPeriodLabel = period === 'month' && periodSelection.month !== baghdadDateKey(now || new Date()).slice(0, 7)
    ? new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric' }).format(new Date(`${periodSelection.month}-01T00:00:00+03:00`))
    : periodLabel[period];
  const fetchDashboard = useCallback(async () => {
    const range = periodRange(periodSelection);
    const cacheKey = `dashboard:${organizationId || 'default'}:${range?.start.toISOString() || 'all'}:${range?.end.toISOString() || 'all'}`;
    const cached = getCached<{ invoices: Invoice[]; invoiceItems: InvoiceItem[]; stats: typeof stats }>(cacheKey);
    if (cached) { setInvoices(cached.invoices); setInvoiceItems(cached.invoiceItems); setStats(cached.stats); setLoading(false); }
    else setLoading(true);
    setIsRefreshing(true);
    setLoadError('');
    const invoiceQuery = supabase.from('invoices').select('id,invoice_number,customer_name,total_amount,subtotal_amount,discount_amount,discount_mode,shipping_amount,remaining_debt,payment_type,status,payment_status,created_at').is('deleted_at', null).neq('status', 'returned').order('created_at', { ascending: false });
    const purchasesQuery = supabase.from('purchases').select('total_cost');
    const expensesQuery = supabase.from('expenses').select('amount,created_at');
    const expenseVouchersQuery = supabase.from('vouchers').select('amount,created_at').eq('type', 'expense');
    const receiptsQuery = supabase.from('vouchers').select('amount,created_at').eq('type', 'receipt');
    const receivablesPromise = getReceivables(organizationId);
    const [invoiceResult, purchasesResult, expensesResult, expenseVouchersResult, receivablesResult, receiptsResult] = await Promise.all([
      range ? invoiceQuery.gte('created_at', range.start.toISOString()).lte('created_at', range.end.toISOString()) : invoiceQuery,
      range ? purchasesQuery.gte('created_at', range.start.toISOString()).lte('created_at', range.end.toISOString()) : purchasesQuery,
      range ? expensesQuery.gte('created_at', range.start.toISOString()).lte('created_at', range.end.toISOString()) : expensesQuery,
      range ? expenseVouchersQuery.gte('created_at', range.start.toISOString()).lte('created_at', range.end.toISOString()) : expenseVouchersQuery,
      receivablesPromise,
      range ? receiptsQuery.gte('created_at', range.start.toISOString()).lte('created_at', range.end.toISOString()) : receiptsQuery,
    ]);
    const invoiceIds = (invoiceResult.data || []).map(invoice => invoice.id).filter(Boolean);
    const itemsResult = invoiceIds.length ? await supabase.from('invoice_items_costed').select('invoice_id, product_id, quantity, price, cost_price, products(name)').in('invoice_id', invoiceIds) : { data: [], error: null };
    for (const [label, result] of [['invoices', invoiceResult], ['purchases', purchasesResult], ['expenses', expensesResult], ['expense vouchers', expenseVouchersResult], ['receipts', receiptsResult]] as const) {
      if (result.error) console.error(`Failed to load dashboard ${label}:`, result.error.message);
    }
    const failed = [invoiceResult, purchasesResult, expensesResult, expenseVouchersResult, receiptsResult, itemsResult].find(result => result.error);
    if (failed?.error) {
      setLoadError('تعذر تحديث ملخص لوحة التحكم. تحقق من الاتصال ثم حاول مرة أخرى.');
      setLoading(false);
      setIsRefreshing(false);
      return;
    }
    const activeInvoices = (invoiceResult.data || []).filter(invoice => invoice.status !== 'returned');
    // Returned invoices are excluded from sales, so their lines must not count toward cost either.
    const activeIds = new Set(activeInvoices.map(invoice => invoice.id));
    const rows = ((itemsResult.data || []) as unknown as InvoiceItem[]).filter(item => activeIds.has(item.invoice_id));
    const sum = (values: Array<unknown>): number => values.reduce<number>((total, value) => total + Number(value || 0), 0);
    const cogs = rows.reduce((total, item) => total + Number(item.quantity || 0) * (Number(item.cost_price || 0) || Number(item.products?.cost_price || item.products?.buy_price || 0)), 0);
    const netSales = activeInvoices.reduce((total, invoice) => {
      const subtotal = Number(invoice.subtotal_amount || 0) || Number(invoice.total_amount || 0) - Number(invoice.shipping_amount || 0);
      const discount = invoice.discount_mode === 'percent' ? subtotal * Number(invoice.discount_amount || 0) / 100 : Number(invoice.discount_amount || 0);
      return total + Math.max(0, subtotal - discount);
    }, 0);
    const cashSales = activeInvoices.filter(invoice => invoice.payment_type === 'cash' || invoice.payment_type === 'نقدي').reduce((total, invoice) => total + Number(invoice.total_amount || 0), 0);
    setInvoices(activeInvoices);
    setInvoiceItems(rows);
    const nextStats = { purchases: sum((purchasesResult.data || []).map(row => row.total_cost)), expenses: sum((expensesResult.data || []).map(row => row.amount)) + sum((expenseVouchersResult.data || []).map(row => row.amount)), receivables: receivablesResult.totalReceivables, cogs, netSales, cashIn: cashSales + sum((receiptsResult.data || []).map(row => row.amount)) };
    setCached(cacheKey, { invoices: activeInvoices, invoiceItems: rows, stats: nextStats });
    setStats(nextStats);
    setLastUpdated(new Date());
    setLoading(false);
    setIsRefreshing(false);
  }, [organizationId, periodSelection]);

  useEffect(() => {
    setNow(new Date());
    void fetchDashboard();
    window.addEventListener('focus', fetchDashboard);
    return () => window.removeEventListener('focus', fetchDashboard);
  }, [fetchDashboard]);

  const points = useMemo<Point[]>(() => {
    if (!now) return [];
    const selectedMonth = periodSelection.month.match(/^(\d{4})-(\d{2})$/);
    const selectedYear = periodSelection.year;
    const monthYear = selectedMonth ? Number(selectedMonth[1]) : Number(baghdadDateKey(now).slice(0, 4));
    const monthNumber = selectedMonth ? Number(selectedMonth[2]) : Number(baghdadDateKey(now).slice(5, 7));
    const count = period === 'today' ? 24 : period === 'month' ? new Date(Date.UTC(monthYear, monthNumber, 0)).getUTCDate() : 12;
    const dates = Array.from({ length: count }, (_, index) => {
      if (period === 'today') return new Date(`${periodSelection.date}T${String(index).padStart(2, '0')}:00:00+03:00`);
      if (period === 'month') return new Date(`${monthYear}-${String(monthNumber).padStart(2, '0')}-${String(index + 1).padStart(2, '0')}T00:00:00+03:00`);
      if (period === 'year') return new Date(`${selectedYear}-${String(index + 1).padStart(2, '0')}-01T00:00:00+03:00`);
      const date = new Date(now);
      const parts = baghdadDateKey(date).split('-').map(Number);
      return new Date(Date.UTC(parts[0], parts[1] - 1 - 11 + index, 1, 0, 0, 0));
    });
    return dates.map((date, index) => {
      const matching = invoices.filter(invoice => {
        if (invoice.status === 'returned') return false;
        const created = invoice.created_at ? new Date(invoice.created_at) : null;
        if (!created || Number.isNaN(created.getTime())) return false;
        const createdParts = baghdadDateKey(created).split('-').map(Number);
        const dateParts = baghdadDateKey(date).split('-').map(Number);
        return period === 'today'
          ? baghdadDateKey(created) === periodSelection.date && baghdadHour(created) === index
          : period === 'year' || period === 'all'
            ? createdParts[0] === dateParts[0] && createdParts[1] === dateParts[1]
            : dateKey(created) === dateKey(date);
      });
      const amount = matching.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
      const invoiceIds = new Set(matching.map(invoice => invoice.id));
      const pointCogs = invoiceItems.filter(item => invoiceIds.has(item.invoice_id)).reduce((sum, item) => sum + Number(item.quantity || 0) * (Number(item.cost_price || 0) || Number(item.products?.cost_price || item.products?.buy_price || 0)), 0);
      const pointNetSales = matching.reduce((sum, invoice) => { const subtotal = Number(invoice.subtotal_amount || 0) || Number(invoice.total_amount || 0) - Number(invoice.shipping_amount || 0); const discount = invoice.discount_mode === 'percent' ? subtotal * Number(invoice.discount_amount || 0) / 100 : Number(invoice.discount_amount || 0); return sum + Math.max(0, subtotal - discount); }, 0);
      const labelStep = period === 'today' ? 3 : period === 'year' || period === 'all' ? 1 : Math.max(1, Math.ceil(count / 7));
      const shouldShowLabel = period === 'year' || period === 'all' || index === 0 || index === count - 1 || index % labelStep === 0;
      const label = period === 'today' ? `${String(index).padStart(2, '0')}:00` : period === 'year' || period === 'all' ? date.toLocaleDateString('ar-IQ', { month: 'short' }) : `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}`;
      const arabicDate = period === 'today' ? `${periodSelection.date} · ${label}` : date.toLocaleDateString('ar-IQ', { year: 'numeric', month: 'long', day: 'numeric' });
      return { key: `${date.toISOString()}-${index}`, label: shouldShowLabel ? label : '', amount, profit: pointNetSales - pointCogs, invoices: matching.length, fullDate: arabicDate };
    });
  }, [invoices, invoiceItems, period, periodSelection.date, periodSelection.month, periodSelection.year, now]);

  const sales = invoices.filter(invoice => invoice.status !== 'returned').reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const profit = stats.netSales - stats.cogs - stats.expenses;
  const profitMargin = stats.netSales > 0 ? profit / stats.netSales * 100 : 0;
  const chartPoints = chartMetric === 'profit' ? points.map(point => ({ ...point, amount: point.profit })) : points;
  const rawChartMax = Math.max(...chartPoints.map(point => point.amount), 0);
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
  const linePath = coordinates.length ? coordinates.map((point, index) => { if (!index) return `M ${point.x} ${point.y}`; const previous = coordinates[index - 1]; const midpoint = (previous.x + point.x) / 2; return `C ${midpoint} ${previous.y}, ${midpoint} ${point.y}, ${point.x} ${point.y}`; }).join(' ') : '';
  const areaPath = linePath ? `${linePath} L ${padding.left + plotWidth} ${padding.top + plotHeight} L ${padding.left} ${padding.top + plotHeight} Z` : '';
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(ratio => Math.round(chartMax * ratio / chartStep) * chartStep);
  const todayInvoices = now ? invoices.filter(invoice => invoice.status !== 'returned' && baghdadDateKey(invoice.created_at) === periodSelection.date).slice(0, 6) : [];
  const paymentMix = [
    { label: 'نقدي', value: invoices.filter(i => i.payment_type === 'cash' || i.payment_type === 'نقدي').reduce((s, i) => s + Number(i.total_amount || 0), 0), count: invoices.filter(i => i.payment_type === 'cash' || i.payment_type === 'نقدي').length, color: '#1e9e70' },
    { label: 'آجل / دين', value: invoices.filter(i => i.payment_type === 'credit' || i.payment_type === 'آجل').reduce((s, i) => s + Number(i.total_amount || 0), 0), count: invoices.filter(i => i.payment_type === 'credit' || i.payment_type === 'آجل').length, color: '#d97736' },
    { label: 'تحويل', value: invoices.filter(i => i.payment_type === 'transfer' || i.payment_type === 'bank_transfer' || i.payment_type === 'تحويل').reduce((s, i) => s + Number(i.total_amount || 0), 0), count: invoices.filter(i => i.payment_type === 'transfer' || i.payment_type === 'bank_transfer' || i.payment_type === 'تحويل').length, color: '#7c8594' },
  ];
  const paymentTotal = paymentMix.reduce((sum, item) => sum + item.value, 0) || 1;
  const donut = paymentMix.reduce((acc, item) => { const start = acc.offset; const sweep = item.value / paymentTotal * 360; return { offset: start + sweep, paths: [...acc.paths, { ...item, start, sweep }] }; }, { offset: -90, paths: [] as Array<{ label: string; value: number; color: string; start: number; sweep: number }> });
  const polar = (angle: number, radius: number) => [100 + radius * Math.cos(angle * Math.PI / 180), 100 + radius * Math.sin(angle * Math.PI / 180)];
  const arc = (start: number, sweep: number) => { const safeSweep = Math.min(sweep, 359.99); const [sx, sy] = polar(start, 66); const [ex, ey] = polar(start + safeSweep, 66); return `M ${sx} ${sy} A 66 66 0 ${safeSweep > 180 ? 1 : 0} 1 ${ex} ${ey}`; };

  const printDashboardInvoice = async (invoice: Invoice) => {
    const invoiceForPrint: InvoiceData = { invoiceNumber: invoice.invoice_number || invoice.id?.slice(0, 8) || '—', createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: undefined, customerType: 'in_store', paymentType: invoice.payment_type === 'credit' || invoice.payment_type === 'آجل' ? 'credit' : 'cash', lines: [], subtotal: Number(invoice.total_amount || 0), discount: 0, discountMode: 'amount', shipping: 0, total: Number(invoice.total_amount || 0), currency: 'IQD' };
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
  const kpiCards = [
    { title: `إجمالي المبيعات ${periodScope}`, value: sales, href: `/dashboard/sales?${periodQuery}`, icon: TrendingUp, tone: 'emerald' as const, spark: points.map(point => point.amount), note: `${invoices.length.toLocaleString('en-US')} فاتورة مكتملة` },
    { title: `صافي الربح ${periodScope}`, value: profit, href: `/dashboard/reports?${periodQuery}`, icon: profit >= 0 ? Activity : TrendingDown, tone: profit >= 0 ? 'emerald' as const : 'rose' as const, spark: points.map(point => point.profit), note: `هامش ${profitMargin.toFixed(1)}% · تكلفة: ${money(stats.cogs)} · مصاريف: ${money(stats.expenses)}` },
    { title: 'الديون المستحقة', value: stats.receivables, href: '/dashboard/debts', icon: Wallet, tone: 'copper' as const, note: 'تابع التحصيل قبل أن يتراكم' },
    { title: `المصاريف والمشتريات ${periodScope}`, value: stats.expenses + stats.purchases, href: `/dashboard/finance/expenses?${periodQuery}`, icon: Receipt, tone: 'neutral' as const, note: `تشغيل: ${money(stats.expenses)} · مخزون: ${money(stats.purchases)}` },
  ].filter(card => card.href.startsWith('/dashboard/sales') || can('view_dashboard_profits') || can('manage_finance'));
  const creditInvoices = invoices.filter(invoice => invoice.payment_type === 'credit' || invoice.payment_type === 'آجل');
  const unpaidCreditCount = creditInvoices.filter(invoice => Number(invoice.remaining_debt || 0) > 0 && !['paid', 'cancelled'].includes(invoice.payment_status || '')).length;
  const averageInvoice = invoices.length ? sales / invoices.length : 0;
  const topProduct = (() => {
    const quantities = new Map<string, number>();
    for (const item of invoiceItems) { const name = item.products?.name; if (name) quantities.set(name, (quantities.get(name) || 0) + Number(item.quantity || 0)); }
    return [...quantities].sort((a, b) => b[1] - a[1])[0]?.[0] || 'لا توجد بيانات كافية';
  })();
  const quickActions = [
    { name: 'فاتورة بيع جديدة', href: '/dashboard/invoicing', icon: FileText, tone: 'emerald' as const },
    { name: 'تحصيل دفعة', href: '/dashboard/accounts?action=new-receipt', icon: Wallet, tone: 'emerald' as const },
    { name: 'إضافة منتج', href: '/dashboard/inventory', icon: PackagePlus, tone: 'orange' as const },
    { name: 'تسجيل مصروف', href: '/dashboard/finance/expenses?action=new-expense', icon: ArrowDownLeft, tone: 'rose' as const },
  ];

  return <div className="dashboard-content space-y-6 bg-[#09090b] text-[#F1F5F9]">
    {loadError && <div role="alert" className="dashboard-error flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-200"><span>{loadError}</span><button type="button" onClick={() => void fetchDashboard()} className="rounded-lg border border-rose-300/50 px-3 py-1.5 font-bold text-rose-100 transition-colors hover:bg-rose-500/20" disabled={isRefreshing}>{isRefreshing ? 'جارٍ التحديث...' : 'إعادة المحاولة'}</button></div>}
    <section className="dashboard-heading flex flex-wrap items-end justify-between gap-4"><div><p className="mb-1 flex items-center gap-2 text-sm text-slate-400"><CalendarDays className="h-4 w-4 text-sky-300" /> {now ? now.toLocaleDateString('ar-IQ', { numberingSystem: 'latn', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) : 'ملخص اليوم'}</p><h1 className="text-2xl font-semibold">ملخص النشاط التجاري</h1></div><div className="flex flex-wrap items-center gap-3"><span className="dashboard-last-updated text-xs text-slate-400" aria-live="polite">{lastUpdated ? `آخر تحديث ${lastUpdated.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' })}` : 'لم يتم التحديث بعد'}</span><button type="button" onClick={() => void fetchDashboard()} className="dashboard-refresh-button inline-flex items-center gap-2 rounded-lg border border-[#3F3F46] bg-[#18181B] px-3 py-2 text-xs font-bold text-slate-100 transition-colors hover:border-orange-400 hover:text-orange-200 disabled:cursor-wait disabled:opacity-60" disabled={isRefreshing} aria-label="تحديث بيانات لوحة التحكم"> <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />{isRefreshing ? 'جارٍ التحديث...' : 'تحديث البيانات'}</button><PeriodNavigator value={periodSelection} onChange={updatePeriodSelection} /></div></section>
    <section className="quick-actions-bar rounded-2xl border border-white/[0.07] bg-[#141417] p-4 shadow-sm" aria-label="الإجراءات اليومية السريعة" dir="rtl"><span className="quick-actions-label text-slate-100 font-semibold">إنجاز سريع</span><div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">{quickActions.map(({ name, href, icon: Icon, tone }, index) => <Link key={href} href={href} className={`card-3d quick-action-inline group flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium text-right transition-all duration-300 hover:-translate-y-1 hover:border-[#3F3F46] hover:shadow-md active:translate-y-0 active:scale-[0.985] qa-${tone}`} style={{ animationDelay: `${index * 70}ms` }}><Icon3D icon={Icon} tone={tone} size="sm" /><span className="flex-1 text-slate-100 font-semibold">{name}</span><ArrowUpLeft className="h-3.5 w-3.5 text-slate-400 transition-all duration-200 group-hover:-translate-x-1 group-hover:text-slate-300" /></Link>)}</div></section>
    {!loading && can('manage_finance') && (unpaidCreditCount > 0 || stats.receivables > 0) && <section className="dashboard-attention" aria-label="يحتاج انتباهك"><div className="dashboard-attention-heading"><div><p className="dashboard-attention-kicker">يحتاج انتباهك</p><h2>أمور سريعة للمتابعة</h2></div><span>حتى تبقى حساباتك مرتبة</span></div><div className="dashboard-attention-grid">{unpaidCreditCount > 0 && <Link href={`/dashboard/debts?${periodQuery}`} className="dashboard-attention-item debt"><span className="dashboard-attention-value">{unpaidCreditCount}</span><span><strong>فواتير آجلة</strong><small>راجع التحصيل المستحق</small></span><ArrowUpLeft /></Link>}{stats.receivables > 0 && <Link href={`/dashboard/debts?${periodQuery}`} className="dashboard-attention-item receivable"><span className="dashboard-attention-value">{money(stats.receivables)}</span><span><strong>مبالغ مستحقة</strong><small>افتح صفحة الديون للتحصيل</small></span><ArrowUpLeft /></Link>}</div></section>}
    {loading ? <CardSkeleton /> : <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="مؤشرات الأداء">{kpiCards.map(({ title, value, href, icon: Icon, tone, note, spark }, index) => <Link key={title} href={href} className="group block cursor-pointer rounded-2xl" aria-label={`${title}: ${money(value)}`} style={{ animationDelay: `${index * 70}ms` }}><Card className={`card-3d kpi-card tone-${tone} h-full border border-white/[0.07] bg-[#141417] shadow-lg rounded-2xl transition-all duration-300 group-hover:-translate-y-1 group-hover:border-[#3F3F46] group-hover:shadow-md group-active:scale-[0.985]`}><CardContent className="kpi-row flex items-center gap-3 p-4"><div className="min-w-0 flex-1"><p className="truncate text-[13px] text-slate-400">{title}</p><p className={`mt-1 truncate text-xl font-semibold tabular-nums text-slate-100 ${value < 0 ? 'text-rose-500' : ''}`}><AnimatedNumber value={value} /></p><p className="mt-0.5 truncate text-[11px] text-slate-400">{note}</p></div><div className="flex shrink-0 items-start gap-2">{spark && spark.length > 1 && <div className="kpi-spark w-24"><Sparkline values={spark} positive={tone === 'emerald'} /></div>}<span className={`kpi-icon ${tone === 'copper' ? 'is-copper' : tone === 'emerald' ? 'is-emerald' : ''}`}><Icon className="h-[18px] w-[18px]" strokeWidth={1.5} /></span></div></CardContent></Card></Link>)}</section>}
    <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">      <Card className="sales-chart-card lg:col-span-2 overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5"><div className="mb-4 flex flex-wrap items-start justify-between gap-3"><div><p className="text-sm text-slate-400">اتجاه {chartMetric === 'profit' ? 'صافي الربح' : 'المبيعات'}</p><div className="mt-1 flex items-baseline gap-2"><h2 className="text-2xl font-semibold">{money(chartMetric === 'profit' ? profit : sales)}</h2><span className="text-xs text-slate-400">{selectedPeriodLabel}</span></div></div><div className="flex flex-wrap items-center gap-2"><div className="chart-metric-switch" role="group" aria-label="مؤشر المخطط"><button type="button" className={chartMetric === 'sales' ? 'is-selected' : ''} onClick={() => setChartMetric('sales')}>المبيعات</button><button type="button" className={chartMetric === 'profit' ? 'is-selected' : ''} onClick={() => setChartMetric('profit')}>صافي الربح</button></div><div className="chart-mode-switch" role="group" aria-label="نوع مخطط المبيعات"><button type="button" className={chartMode === 'bars' ? 'is-selected' : ''} onClick={() => setChartMode('bars')}>أعمدة</button><button type="button" className={chartMode === 'area' ? 'is-selected' : ''} onClick={() => setChartMode('area')}>منحنى</button></div></div></div><figure className="sales-chart-figure" aria-label={`${chartMetric === 'profit' ? 'صافي الربح' : 'المبيعات'} خلال ${selectedPeriodLabel}`}><div className="sales-chart-plot w-full overflow-hidden" dir="ltr"><svg viewBox={`0 0 ${chartWidth} ${chartHeight}`} role="img" aria-label={`مخطط ${chartMetric === 'profit' ? 'صافي الربح' : 'المبيعات'} اليومي`} preserveAspectRatio="none"><defs><linearGradient id="sales-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#10B981" stopOpacity=".25" /><stop offset="100%" stopColor="#10B981" stopOpacity="0" /></linearGradient><linearGradient id="sales-bars" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="#34D399" stopOpacity=".95" /><stop offset="100%" stopColor="#10B981" stopOpacity=".35" /></linearGradient></defs>{yTicks.map((tick, index) => { const y = padding.top + plotHeight - index / 4 * plotHeight; return <g key={`${tick}-${index}`}><line x1={padding.left} x2={padding.left + plotWidth} y1={y} y2={y} className="chart-gridline" /><text x={padding.left - 10} y={y + 4} textAnchor="end" className="chart-axis-label">{compactAxisMoney(tick)}</text></g>; })}{Array.from({ length: 13 }, (_, i) => { const x = padding.left + i / 12 * plotWidth; return <line key={`vgrid-${i}`} x1={x} x2={x} y1={padding.top} y2={padding.top + plotHeight} className="chart-gridline" />; })}{chartMode === 'area' && <><path d={areaPath} fill="url(#sales-area)" /><path d={linePath} fill="none" className="chart-sales-line" /></>}{chartMode === 'bars' && coordinates.map((point, index) => barVisible ? <rect key={`bar-${point.key}`} x={point.x - barWidth / 2} y={point.y} width={barWidth} height={padding.top + plotHeight - point.y} rx="5" className={`chart-sales-bar ${activePoint === index ? 'is-active' : ''}`} onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} /> : <circle key={`bar-dot-${point.key}`} cx={point.x} cy={point.y} r="3" className="chart-sales-bar-dot" onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} />)}{coordinates.map((point, index) => <g key={point.key} onMouseEnter={() => setActivePoint(index)} onMouseLeave={() => setActivePoint(null)} onFocus={() => setActivePoint(index)} onBlur={() => setActivePoint(null)} onClick={() => setActivePoint(activePoint === index ? null : index)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setActivePoint(activePoint === index ? null : index); } }} tabIndex={0} role="button" aria-pressed={activePoint === index} aria-label={`${point.fullDate}: ${money(point.amount)}, ${point.invoices} فواتير`} className="chart-point-hit"><rect x={point.x - Math.max(barWidth, 16) / 2} y={padding.top} width={Math.max(barWidth, 16)} height={plotHeight} fill="transparent" />{activePoint === index && <><line x1={point.x} x2={point.x} y1={padding.top} y2={padding.top + plotHeight} className="chart-crosshair" />{chartMode === 'area' && <circle cx={point.x} cy={point.y} r="5" className="chart-active-dot" />}<g className="chart-tooltip"><rect x={tooltipPosition(point).x} y={tooltipPosition(point).y} width="202" height="70" rx="10" /><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 22} textAnchor="middle">{point.fullDate}</text><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 41} textAnchor="middle">{money(point.amount)}</text><text x={tooltipPosition(point).x + 101} y={tooltipPosition(point).y + 59} textAnchor="middle" className="chart-tooltip-date">{point.invoices} فواتير</text></g></>}</g>)}{coordinates.map((point, index) => point.label ? <text key={`label-${point.key}`} x={point.x} y={chartHeight - 16} textAnchor={index === 0 ? 'start' : index === coordinates.length - 1 ? 'end' : 'middle'} className="chart-axis-label chart-date-label">{point.label}</text> : null)}</svg></div><figcaption className="chart-summary"><span>متوسط {chartMetric === 'profit' ? 'الربح' : 'المبيعات'} <strong>{money(chartAverage)}</strong></span><span className="chart-summary-divider" aria-hidden="true">|</span><span>أعلى يوم <strong>{peak?.fullDate ? `${peak.fullDate} — ${money(peak.amount)}` : '—'}</strong></span></figcaption></figure></CardContent></Card>
      <Card className="donut-card performance-summary-card rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5"><div className="flex items-start justify-between gap-3"><div><p className="text-sm text-slate-400">ملخص الأداء وطرق الدفع</p><h2 className="mt-1 text-xl font-semibold">{money(paymentTotal === 1 && !sales ? 0 : paymentTotal)}</h2></div><span className="rounded-full border border-emerald-400/20 bg-emerald-400/10 px-2 py-1 text-[11px] font-bold text-emerald-300">{invoices.length.toLocaleString('en-US')} فاتورة</span></div><div className="payment-split mt-4 grid grid-cols-1 items-center gap-4 sm:grid-cols-2"><div className="payment-legend space-y-2 text-sm">{paymentMix.filter(item => item.value > 0 || item.label !== 'تحويل').map(item => <button type="button" key={item.label} onMouseEnter={() => setHoveredSegment(item.label)} onMouseLeave={() => setHoveredSegment(null)} onClick={() => { soundEngine.playTap(); setHoveredSegment(item.label); }} title={`${money(item.value)} · ${item.count.toLocaleString('en-US')} فواتير`} className={`payment-legend-row flex w-full cursor-pointer items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.03] px-3 py-2 text-right transition-colors hover:border-white/[0.14] ${hoveredSegment && hoveredSegment !== item.label ? 'opacity-40' : ''}`}>{(() => { const MethodIcon = item.label === 'نقدي' ? Banknote : item.label === 'تحويل' ? ArrowLeftRight : Clock; return <MethodIcon className="h-4 w-4 shrink-0 text-slate-400" strokeWidth={1.6} />; })()}<span className="flex-1 truncate text-slate-200">{item.label}</span><span className="legend-dot" style={{ background: item.color }} /><strong className="tabular-nums">{Math.round(item.value / paymentTotal * 100)}%</strong></button>)}</div><div className="donut-wrap"><div className="relative"><svg viewBox="0 0 200 200" className="mx-auto h-48 w-48" aria-label="توزيع المبيعات حسب طريقة الدفع"><circle cx="100" cy="100" r="66" className="donut-track" strokeWidth="24" fill="none" stroke="rgba(255,255,255,0.05)" />{paymentTotal > 1 && donut.paths.map(item => { const isHovered = hoveredSegment === item.label; const muted = hoveredSegment && !isHovered; return <path key={item.label} d={arc(item.start, item.sweep)} stroke={item.color} strokeWidth={isHovered ? 28 : 24} opacity={muted ? 0.4 : 1} fill="none" strokeLinecap="butt" className="donut-segment transition-all" onMouseEnter={() => setHoveredSegment(item.label)} onMouseLeave={() => setHoveredSegment(null)} onClick={() => { soundEngine.playTap(); setHoveredSegment(item.label); }} />; })}{paymentTotal > 1 && paymentMix.some(item => item.value > 0) && paymentMix.filter(item => item.value > 0).length === 1 && <circle cx="100" cy="100" r="66" stroke={paymentMix.find(item => item.value > 0)?.color} strokeWidth="24" fill="none" />}{(() => { const selected = paymentMix.find(item => item.label === hoveredSegment); return selected ? <><text x="100" y="82" textAnchor="middle" className="donut-center-label">{selected.label}</text><text x="100" y="101" textAnchor="middle" className="donut-center-value" style={{ fontSize: 16 }}>{money(selected.value)}</text><text x="100" y="119" textAnchor="middle" className="donut-center-label">{Math.round(selected.value / paymentTotal * 100)}% · {invoices.filter(invoice => (selected.label === 'نقدي' ? invoice.payment_type === 'cash' || invoice.payment_type === 'نقدي' : invoice.payment_type === 'credit' || invoice.payment_type === 'آجل')).length} فواتير</text></> : <><text x="100" y="97" textAnchor="middle" className="donut-center-value text-slate-100">{invoices.length}</text><text x="100" y="116" textAnchor="middle" className="donut-center-label">فاتورة</text></>; })()}</svg>{hoveredSegment && <div className="pointer-events-none absolute left-1/2 top-0 z-10 w-max -translate-x-1/2 -translate-y-1 rounded-xl border border-white/[0.07] bg-[#141417]/95 px-3 py-2 text-xs text-slate-300 shadow-lg">{(() => { const selected = paymentMix.find(item => item.label === hoveredSegment)!; const count = invoices.filter(invoice => hoveredSegment === 'نقدي' ? invoice.payment_type === 'cash' || invoice.payment_type === 'نقدي' : invoice.payment_type === 'credit' || invoice.payment_type === 'آجل').length; return <><strong className="block text-slate-100">{selected.label}</strong><span>{money(selected.value)} · {Math.round(selected.value / paymentTotal * 100)}% · {count} فواتير</span></>; })()}</div>}</div></div></div><div className="performance-mini-grid mt-4 grid grid-cols-3 gap-2 border-t border-white/[0.07] pt-4"><div><span>متوسط الفاتورة</span><strong>{money(averageInvoice)}</strong></div><div><span>هامش الربح</span><strong className={profitMargin >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{profitMargin.toFixed(1)}%</strong></div><div><span>الأكثر مبيعاً</span><strong>{topProduct}</strong></div></div></CardContent></Card></section>
    <Card className="activity-card rounded-2xl border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="p-4 sm:p-5"><div className="activity-header mb-5 flex flex-wrap items-center justify-between gap-3"><div><p className="activity-kicker">آخر عمليات البيع</p><h2 className="mt-1 text-lg font-semibold">حركة اليوم</h2></div><div className="flex items-center gap-2"><span className="activity-count">{todayInvoices.length} عمليات</span><Button variant="ghost" size="sm" onClick={() => router.push('/dashboard/sales')}>عرض الكل <ArrowUpLeft className="mr-1 h-4 w-4" /></Button></div></div>{todayInvoices.length ? <div className="activity-table"><div className="activity-columns" aria-hidden="true"><span>الفاتورة</span><span>العميل</span><span>الوقت</span><span>طريقة الدفع</span><span>المبلغ</span><span /></div>{todayInvoices.map(invoice => <div key={invoice.id || invoice.created_at} className="activity-row"><span className="activity-invoice"><span className="activity-invoice-icon"><Receipt className="h-4 w-4" /></span>{invoice.invoice_number || 'فاتورة بيع'}</span><span className="activity-customer">{invoice.customer_name || 'عميل نقدي'}</span><span className="activity-time"><span className="block">{formatBaghdadDateTime(invoice.created_at).date}</span><span className="mt-0.5 flex items-center gap-1 text-xs text-slate-400"><Clock className="h-3 w-3" />{formatBaghdadDateTime(invoice.created_at).time}</span></span><span className={`activity-payment ${invoice.payment_type === 'credit' || invoice.payment_type === 'آجل' ? 'is-credit' : ''}`}>{invoice.payment_type === 'credit' || invoice.payment_type === 'آجل' ? 'آجل' : 'نقدي'}</span><strong className="activity-amount">{money(Number(invoice.total_amount || 0))}</strong><button type="button" onClick={() => void printDashboardInvoice(invoice)} aria-label="طباعة الفاتورة"><Printer className="h-4 w-4" /></button></div>)}</div> : <EmptyState title="لا توجد فواتير اليوم بعد" description="أنشئ أول فاتورة اليوم لتظهر حركة البيع هنا." actionLabel="إنشاء أول فاتورة" onAction={() => router.push('/dashboard/invoicing')} />}</CardContent></Card>
  </div>;
}
