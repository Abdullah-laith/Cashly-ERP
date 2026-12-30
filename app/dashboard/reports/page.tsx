'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { isMonthKey, previousPeriod } from '@/lib/month-selection';
import { ArrowDown, ArrowUp, ChevronLeft, Download, Printer, Search, MessageCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PeriodNavigator, localDateKey, type PeriodSelection } from '@/components/ui/PeriodNavigator';
import { ShowMore, useShown } from '@/components/ui/ShowMore';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { formatMoney, useCurrencySubscription } from '@/lib/currency';
import { exportReportWorkbook } from '@/lib/reports-export';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { friendlyError } from '@/lib/friendly-error';
import { getReportsData, sharesLabel, type ReportPeriodSelection, type ReportProductSales, type ReportsData, type ReportTotals } from '@/lib/reports';
import { useOrganization } from '@/components/organization-provider';
import { ReportPrint } from '@/components/reports/ReportPrint';
import { BusyHours, SellersCard } from '@/components/reports/SalesPatterns';
import { qtyLabel } from '@/lib/quantity';

const emptyData: ReportsData = { invoices: [], products: [], customerDebts: [], supplierDebt: null, sales: 0, grossSales: 0, discounts: 0, netSales: 0, expenses: 0, expenseRows: [], returns: 0, receivables: 0, invoiceCount: 0, paymentTotals: {}, productSales: [], topProducts: [], sellers: [], debtAges: [0, 0, 0, 0], previous: null };
const money = (value: number | undefined) => formatMoney(Number(value || 0));
const number = (value: number | undefined) => Math.round(Number(value || 0)).toLocaleString('en-US');
const tabs = [['profit', 'المبيعات والربح'], ['inventory', 'المخزون'], ['debts', 'الديون']] as const;
type Tab = typeof tabs[number][0];
const validTabs = new Set<Tab>(tabs.map(([tab]) => tab));

function selectionToPeriod(selection: PeriodSelection): ReportPeriodSelection | null {
  if (selection.mode === 'custom') return selection.startDate && selection.endDate ? { startDate: selection.startDate, endDate: selection.endDate } : null;
  // Use the navigated day/month/year, not just "the current one".
  if (selection.mode === 'daily') return { startDate: selection.date, endDate: selection.date };
  if (selection.mode === 'monthly') { const [year, month] = selection.month.split('-').map(Number); return { startDate: `${selection.month}-01`, endDate: `${selection.month}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}` }; }
  if (selection.mode === 'yearly') return { startDate: `${selection.year}-01-01`, endDate: `${selection.year}-12-31` };
  return 'all';
}

const monthTitle = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric', timeZone: 'Asia/Baghdad' });

function Kpi({ label, value, tone = 'slate', note }: { label: string; value: string; tone?: 'slate' | 'green' | 'orange'; note?: string }) {
  return <Card><CardContent className="p-4"><p className="text-sm text-slate-400">{label}</p><p className={`mt-2 text-lg font-bold tabular-nums sm:text-2xl ${tone === 'green' ? 'text-emerald-300' : tone === 'orange' ? 'text-orange-300' : 'text-slate-100'}`}>{value}</p>{note && <p className="mt-1 text-xs text-slate-400">{note}</p>}</CardContent></Card>;
}

const tableHead = 'border-b border-white/[0.07] bg-white/[0.03] text-xs font-semibold text-slate-400';
const tableRow = 'border-b border-white/[0.05] transition-colors hover:bg-white/[0.03]';
const rowLink = 'text-right font-semibold text-slate-100 hover:text-orange-300 hover:underline focus-visible:outline-2 focus-visible:outline-orange-400';
const dateOf = (iso: string) => formatBaghdadDateTime(iso).date;

export default function ReportsPage() {
  useCurrencySubscription();
  const router = useRouter(); const pathname = usePathname(); const params = useSearchParams();
  const { can, organization } = useOrganization();
  const canViewReports = can('view_reports'); const canViewProfit = can('view_dashboard_profits'); const canViewCost = can('view_cost_prices');
  const tabParam = params.get('tab') as Tab | null; const activeTab: Tab = tabParam && validTabs.has(tabParam) ? tabParam : 'profit';
  const [periodSelection, setPeriodSelection] = useSharedPeriod();
  const [data, setData] = useState<ReportsData>(emptyData); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [invoiceSearch, setInvoiceSearch] = useState(''); const [productSearch, setProductSearch] = useState(''); const [stockFilter, setStockFilter] = useState<StockFilter>('all'); const [slowDays, setSlowDays] = useState(60); const [paymentFilter, setPaymentFilter] = useState('');
  useEffect(() => {
    const period = params.get('period'); const month = params.get('month'); const date = params.get('date'); const from = params.get('from'); const to = params.get('to');
    if (period === 'today') { const selectedDate = date || localDateKey(new Date()); setPeriodSelection(current => ({ ...current, mode: 'daily', date: selectedDate, startDate: selectedDate, endDate: selectedDate })); }
    else if (period === 'custom' && from && to) setPeriodSelection(current => ({ ...current, mode: 'custom', startDate: from, endDate: to }));
    else if (month && isMonthKey(month)) setPeriodSelection(current => ({ ...current, mode: 'monthly', month }));
    else if (period === 'all') setPeriodSelection(current => ({ ...current, mode: 'all' }));
  }, [params, setPeriodSelection]);
  const reportPeriod = useMemo(() => selectionToPeriod(periodSelection), [periodSelection]);
  const [comparedWith, setComparedWith] = useState('');
  // Only the latest request may write: switching period (or a ?month= link) must not be overwritten by a slower earlier load.
  const loadSeq = useRef(0);
  const load = useCallback(async () => { if (!reportPeriod || !canViewReports) return; const seq = ++loadSeq.current; setLoading(true); setError(null); try { const before = previousPeriod(periodSelection); const next = await getReportsData(reportPeriod, { canViewProfit, canViewCost }, before); if (seq === loadSeq.current) { setData(next); setComparedWith(before?.label || ''); } } catch (reason) { if (seq === loadSeq.current) setError(friendlyError(reason, 'تعذر تحميل بيانات التقارير')); } finally { if (seq === loadSeq.current) setLoading(false); } }, [reportPeriod, periodSelection, canViewReports, canViewProfit, canViewCost]);
  useEffect(() => { void load(); }, [load]);
  const periodLabel = periodSelection.mode === 'custom' ? `${periodSelection.startDate} — ${periodSelection.endDate}` : periodSelection.mode === 'monthly' ? monthTitle.format(new Date(`${periodSelection.month}-15T12:00:00+03:00`)) : periodSelection.mode === 'yearly' ? `عام ${periodSelection.year}` : periodSelection.mode === 'all' ? 'كل الفترات' : periodSelection.date;
  const filteredInvoices = data.invoices.filter(row => (!paymentFilter || row.shares.some(([kind]) => kind === paymentFilter)) && `${row.invoiceNumber} ${row.customerName}`.toLowerCase().includes(invoiceSearch.toLowerCase()));
  const filteredProducts = data.products.filter(row => { const matchesSearch = `${row.name} ${row.code}`.toLowerCase().includes(productSearch.toLowerCase()); const matchesFilter = stockFilter === 'out' ? row.quantity <= 0 : stockFilter === 'low' ? row.quantity > 0 && row.quantity <= row.minQuantity : stockFilter === 'slow' ? isSlow(row, slowDays) : true; return matchesSearch && matchesFilter; });
  const periodSlug = periodSelection.mode === 'custom' ? `${periodSelection.startDate}_${periodSelection.endDate}` : periodSelection.mode === 'monthly' ? periodSelection.month : periodSelection.mode === 'yearly' ? String(periodSelection.year) : periodSelection.mode === 'all' ? 'all' : periodSelection.date;
  const exportReport = () => void exportReportWorkbook(data, { storeName: organization?.business_name || undefined, periodLabel, periodSlug, canViewCost, canViewProfit });
  const printReport = () => window.print();
  const setTab = (next: Tab) => router.replace(`${pathname}?tab=${next}`);
  const go = (target: GoTarget, value = '') => {
    if (target === 'invoices') document.getElementById('report-invoices')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (target === 'inventory') { setProductSearch(value); setStockFilter('all'); setTab('inventory'); }
    else if (target === 'debts') router.push('/dashboard/debts');
    // The picked period is shared by every page, so the links must not change it.
    else if (target === 'expenses') router.push('/dashboard/finance/expenses');
    else if (target === 'sale') router.push(`/dashboard/sales?q=${encodeURIComponent(value)}`);
  };

  if (!canViewReports) return <div dir="rtl" className="p-6"><Card><CardContent className="p-8 text-center"><h1 className="text-xl font-bold">ليس لديك صلاحية عرض التقارير</h1><p className="mt-2 text-sm text-slate-400">اطلب من صاحب المتجر تفعيل صلاحية التقارير لحسابك.</p></CardContent></Card></div>;
  return <div dir="rtl" className="reports-page space-y-5 p-4 sm:p-6">
    {!loading && <ReportPrint data={data} storeName={organization?.business_name || undefined} periodLabel={periodLabel} start={typeof reportPeriod === 'object' && reportPeriod ? reportPeriod.startDate : undefined} end={typeof reportPeriod === 'object' && reportPeriod ? reportPeriod.endDate : undefined} canViewCost={canViewCost} canViewProfit={canViewProfit} />}
    <header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-bold text-slate-100">التقارير</h1><p className="mt-1 text-sm text-slate-400">{activeTab === 'profit' ? 'شكد بعت، شكد صرفت، وشكد بقالك ربح.' : activeTab === 'inventory' ? 'البضاعة الموجودة بالمخزن هسه وقيمتها.' : 'الديون الباقية لك وعليك هسه.'}</p></div><div className="no-print flex gap-2"><Button variant="outline" onClick={exportReport} disabled={loading}><Download className="ml-2 h-4 w-4" />تصدير Excel</Button><Button onClick={printReport} disabled={loading}><Printer className="ml-2 h-4 w-4" />طباعة التقرير</Button></div></header>
    <nav className="no-print flex gap-6 overflow-x-auto border-b border-white/[0.07]" aria-label="تبويبات التقارير">{tabs.map(([key, label]) => <button key={key} type="button" onClick={() => setTab(key)} aria-current={activeTab === key ? 'page' : undefined} className={`-mb-px whitespace-nowrap border-b-2 px-1 pb-3 pt-1 text-sm font-semibold transition-colors ${activeTab === key ? 'border-orange-500 text-orange-300' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>{label}</button>)}</nav>
    {/* Stock and debts are always the current ones, so a period there would change nothing. */}
    {activeTab === 'profit' && <PeriodNavigator className="no-print p-2" value={periodSelection} onChange={setPeriodSelection} />}
    {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    {loading ? <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-12 text-center text-slate-400">جاري تحميل بيانات التقرير...</div> : activeTab === 'profit' ? <ProfitTab go={go} paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter} data={data} comparedWith={comparedWith} canViewProfit={canViewProfit} canViewCost={canViewCost} invoices={filteredInvoices} search={invoiceSearch} setSearch={setInvoiceSearch} periodLabel={periodLabel} /> : activeTab === 'inventory' ? <InventoryTab slowDays={slowDays} setSlowDays={setSlowDays} data={data} canViewCost={canViewCost} products={filteredProducts} search={productSearch} setSearch={setProductSearch} filter={stockFilter} setFilter={setStockFilter} /> : <DebtsTab data={data} go={go} />}
  </div>;
}

type GoTarget = 'invoices' | 'inventory' | 'debts' | 'expenses' | 'sale';
type Go = (target: GoTarget, value?: string) => void;
const payments = [['cash', 'نقدي', 'bg-emerald-500'], ['credit', 'آجل', 'bg-orange-500'], ['transfer', 'إلكتروني', 'bg-sky-400']] as const;

/** Up or down against the period before. `good` says which direction is good news; leave it out for a neutral figure. */
function Change({ now, before, good }: { now: number; before: number | undefined; good?: 'up' | 'down' }) {
  if (before === undefined || before <= 0) return <span className="text-slate-500">—</span>;
  const percent = Math.round((now - before) / before * 100);
  if (!percent) return <span className="text-slate-400">بدون تغيير</span>;
  const up = percent > 0;
  const Arrow = up ? ArrowUp : ArrowDown;
  return <span className={`inline-flex items-center gap-0.5 whitespace-nowrap font-semibold tabular-nums ${!good ? 'text-slate-300' : up === (good === 'up') ? 'text-emerald-300' : 'text-rose-300'}`}>
    <Arrow className="h-3.5 w-3.5" aria-hidden /><span className="sr-only">{up ? 'زاد' : 'نقص'} </span>{percent >= 1000 ? `${Math.round(now / before)} ضعف` : `${Math.abs(percent)}%`}
  </span>;
}

/** From everything sold down to the profit, one line per step, next to the period before. */
function Statement({ data, comparedWith, canViewProfit, canViewCost, periodLabel, go }: { data: ReportsData; comparedWith: string; canViewProfit: boolean; canViewCost: boolean; periodLabel: string; go: Go }) {
  // Nothing sold or spent before (a new store): a column of zeros says nothing.
  const before = data.previous && (data.previous.invoiceCount || data.previous.expenses) ? data.previous : null;
  const discounted = data.discounts > 0 || Number(before?.discounts) > 0;
  const lines = ([
    { key: 'grossSales', label: 'المبيعات قبل الخصم', show: discounted },
    { key: 'discounts', label: 'الخصومات', minus: true, show: discounted },
    { key: 'netSales', label: discounted ? 'صافي المبيعات' : 'المبيعات', good: 'up', total: true, show: true, target: 'invoices' },
    { key: 'cogs', label: 'كلفة البضاعة المباعة', minus: true, show: canViewCost },
    { key: 'grossProfit', label: 'ربح البيع', good: 'up', total: true, show: canViewProfit },
    { key: 'expenses', label: 'المصاريف', minus: true, good: 'down', show: true, target: 'expenses' },
  ] satisfies Array<{ key: keyof ReportTotals; label: string; minus?: boolean; total?: boolean; good?: 'up' | 'down'; show: boolean; target?: GoTarget }> as Array<{ key: keyof ReportTotals; label: string; minus?: boolean; total?: boolean; good?: 'up' | 'down'; show: boolean; target?: GoTarget }>).filter(line => line.show);
  const profit = data.profit || 0;
  const cell = 'whitespace-nowrap px-3 py-3 text-left tabular-nums sm:px-4';
  return <Card className="lg:col-span-2"><CardContent className="p-0">
    <div className="px-5 pb-3 pt-1"><h2 className="text-base font-bold text-slate-100">الخلاصة</h2><p className="mt-1 text-xs text-slate-400">{periodLabel}{before && comparedWith && ` · مقارنة ويا ${comparedWith}`}</p></div>
    <table className="w-full text-right text-sm">
      <thead><tr className={tableHead}><th className="px-5 py-2.5">البند</th><th className="px-4 py-2.5 text-left">المبلغ</th>{before && <><th className="hidden px-4 py-2.5 text-left md:table-cell">قبلها</th><th className="px-4 py-2.5 text-left">التغيّر</th></>}</tr></thead>
      <tbody>{lines.map(line => { const value = Number(data[line.key] || 0); return <tr key={line.key} className={`border-b border-white/[0.05] ${line.total ? 'bg-white/[0.02]' : ''}`}>
        <th scope="row" className={`bg-transparent px-4 py-3 sm:px-5 ${line.total ? 'font-bold text-slate-100' : 'font-normal text-slate-300'}`}>{line.target ? <button type="button" onClick={() => go(line.target!)} className="inline-flex items-center gap-1 text-right hover:text-orange-300 focus-visible:outline-2 focus-visible:outline-orange-400">{line.label}<ChevronLeft className="h-4 w-4 text-slate-500" aria-hidden /></button> : line.label}</th>
        <td className={`${cell} ${line.total ? 'text-base font-bold text-slate-100' : 'text-slate-300'}`}>{line.minus && value > 0 && <span className="text-slate-500" aria-label="ناقص">− </span>}{money(value)}</td>
        {before && <><td className={`${cell} hidden text-slate-400 md:table-cell`}>{money(before[line.key])}</td><td className={cell}><Change now={value} before={before[line.key]} good={line.good} /></td></>}
      </tr>; })}</tbody>
      {canViewProfit && <tfoot><tr className={profit >= 0 ? 'bg-emerald-500/10' : 'bg-rose-500/10'}>
        <th scope="row" className="bg-transparent px-4 py-4 text-base font-bold text-slate-100 sm:px-5">{profit >= 0 ? 'صافي الربح' : 'صافي الخسارة'}</th>
        <td className={`whitespace-nowrap px-3 py-4 text-left text-xl font-extrabold tabular-nums sm:px-4 sm:text-2xl ${profit >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{money(Math.abs(profit))}</td>
        {before && <><td className={`${cell} hidden text-slate-400 md:table-cell`}>{money(before.profit)}</td><td className={cell}><Change now={profit} before={before.profit} good="up" /></td></>}
      </tr></tfoot>}
    </table>
    <p className="px-5 pt-3 text-sm text-slate-400">{!canViewProfit ? 'الكلفة والربح مخفية حسب صلاحيات حسابك.' : data.netSales > 0 ? (profit >= 0 ? `من كل 100 تبيعها يبقالك ${(profit / data.netSales * 100).toFixed(1)} ربح صافي.` : 'الكلفة والمصاريف أكثر من المبيعات بهذه الفترة.') : 'ماكو مبيعات بهذه الفترة.'}</p>
  </CardContent></Card>;
}

const sorts = [['sales', 'الأكثر بيعاً'], ['profit', 'الأكثر ربحاً'], ['quantity', 'الأكثر كمية']] as const;

function ProductSales({ rows, canViewProfit, go }: { rows: ReportProductSales[]; canViewProfit: boolean; go: Go }) {
  const [sort, setSort] = useState<typeof sorts[number][0]>('sales');
  const list = useMemo(() => [...rows].sort((a, b) => Number(b[sort] || 0) - Number(a[sort] || 0)), [rows, sort]);
  const shown = useShown(5, sort);
  return <Card><CardContent className="p-0">
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-1"><div><h2 className="text-base font-bold text-slate-100">مبيعات المنتجات</h2><p className="mt-1 text-xs text-slate-400">{number(rows.length)} منتج انباع بهذه الفترة</p></div>
      <div className="no-print flex gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1" role="group" aria-label="ترتيب المنتجات">{sorts.filter(([key]) => key !== 'profit' || canViewProfit).map(([key, label]) => <button key={key} type="button" aria-pressed={sort === key} onClick={() => setSort(key)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${sort === key ? 'bg-white/[0.12] text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>)}</div>
    </div>
    {!rows.length ? <p className="px-5 py-8 text-center text-sm text-slate-400">لا توجد مبيعات في هذه الفترة</p> : <><div className="overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className={tableHead}><th className="px-4 py-2.5 sm:px-5">المنتج</th><th className="hidden px-4 py-2.5 text-left sm:table-cell">الكمية</th><th className="px-3 py-2.5 text-left sm:px-4">المبيعات</th>{canViewProfit && <th className="px-4 py-2.5 text-left">الربح</th>}</tr></thead><tbody>{list.slice(0, shown.count).map((row, index) => <tr key={`${row.name}-${index}`} className={tableRow}><td className="px-4 py-3 sm:px-5"><button type="button" onClick={() => go('inventory', row.name)} title="فتح المنتج بالمخزون" className={rowLink}>{row.name}</button><span className="mt-0.5 block text-xs tabular-nums text-slate-400 sm:hidden">{row.byWeight ? qtyLabel(row.quantity, true) : `${number(row.quantity)} قطعة`}</span></td><td className="hidden px-4 py-3 text-left tabular-nums text-slate-300 sm:table-cell">{qtyLabel(row.quantity, row.byWeight)}</td><td className="whitespace-nowrap px-3 py-3 text-left tabular-nums text-slate-100 sm:px-4">{money(row.sales)}</td>{canViewProfit && <td className={`whitespace-nowrap px-3 py-3 text-left tabular-nums sm:px-4 ${Number(row.profit) < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{money(row.profit)}</td>}</tr>)}</tbody></table></div><ShowMore total={list.length} {...shown} /></>}
  </CardContent></Card>;
}

function ProfitTab({ go, paymentFilter, setPaymentFilter, data, comparedWith, canViewProfit, canViewCost, invoices, search, setSearch, periodLabel }: { go: Go; paymentFilter: string; setPaymentFilter: (value: string) => void; data: ReportsData; comparedWith: string; canViewProfit: boolean; canViewCost: boolean; invoices: ReportsData['invoices']; search: string; setSearch: (value: string) => void; periodLabel: string }) {
  const average = (totals: ReportTotals) => totals.invoiceCount ? totals.netSales / totals.invoiceCount : 0;
  const paymentSum = payments.reduce((sum, [key]) => sum + (data.paymentTotals[key] || 0), 0);
  const shown = useShown(10, `${periodLabel}|${paymentFilter}|${search}`);
  return <div className="space-y-5">
    <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-3">
      <Statement data={data} comparedWith={comparedWith} canViewProfit={canViewProfit} canViewCost={canViewCost} periodLabel={periodLabel} go={go} />
      <div className="space-y-5">
        <Card><CardContent className="px-5 py-1"><dl className="divide-y divide-white/[0.05] text-sm">
          <div className="flex items-center justify-between gap-3 py-3"><dt className="text-slate-300">عدد الفواتير</dt><dd className="flex items-center gap-3 font-bold tabular-nums text-slate-100">{data.previous && <Change now={data.invoiceCount} before={data.previous.invoiceCount} good="up" />}{number(data.invoiceCount)}</dd></div>
          <div className="flex items-center justify-between gap-3 py-3"><dt className="text-slate-300">معدل الفاتورة</dt><dd className="flex items-center gap-3 font-bold tabular-nums text-slate-100">{data.previous && <Change now={average(data)} before={average(data.previous)} good="up" />}{money(average(data))}</dd></div>
          <div className="flex items-center justify-between gap-3 py-3"><dt className="text-slate-300">المرتجعات<span className="mt-0.5 block text-xs text-slate-500">مو محسوبة بالمبيعات</span></dt><dd className="flex items-center gap-3 whitespace-nowrap font-bold tabular-nums text-slate-100">{data.previous && <Change now={data.returns} before={data.previous.returns} good="down" />}{money(data.returns)}</dd></div>
        </dl></CardContent></Card>
        <Card><CardContent className="px-5 py-1"><h2 className="text-base font-bold text-slate-100">طرق الدفع</h2><ul className="-mx-2 mt-2 space-y-1">{payments.map(([key, label, color]) => { const value = data.paymentTotals[key] || 0; const pct = paymentSum ? value / paymentSum * 100 : 0; const active = paymentFilter === key; return <li key={key}><button type="button" aria-pressed={active} onClick={() => { setPaymentFilter(active ? '' : key); if (!active) go('invoices'); }} title="عرض فواتير هذه الطريقة" className={`w-full rounded-lg p-2 text-right transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-orange-400 ${active ? 'bg-white/[0.05] ring-1 ring-orange-500/40' : ''}`}><div className="flex items-baseline justify-between text-sm"><span className="text-slate-300">{label}</span><span className="font-semibold tabular-nums text-slate-100">{money(value)} <span className="text-xs font-normal text-slate-400">{pct.toFixed(0)}%</span></span></div><span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/[0.05]"><span className={`block h-full rounded-full ${color}`} style={{ width: `${pct}%` }} /></span></button></li>; })}</ul></CardContent></Card>
      </div>
    </div>
    <ProductSales rows={data.productSales} canViewProfit={canViewProfit} go={go} />
    {data.invoiceCount > 0 && <div className={`grid grid-cols-1 items-start gap-5 ${data.sellers.length > 1 ? 'lg:grid-cols-2' : ''}`}><BusyHours rows={data.invoices} />{data.sellers.length > 1 && <SellersCard rows={data.sellers} canViewProfit={canViewProfit} />}</div>}
    <Card id="report-invoices" className="scroll-mt-4"><CardContent className="p-0">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-1"><div><h2 className="text-base font-bold text-slate-100">الفواتير</h2><p className="mt-1 text-xs text-slate-400">{number(invoices.length)} فاتورة · {periodLabel}</p>{paymentFilter && <button type="button" onClick={() => setPaymentFilter('')} className="mt-2 inline-flex items-center gap-1 rounded-full border border-orange-500/30 bg-orange-500/10 px-2.5 py-0.5 text-xs font-semibold text-orange-300 hover:bg-orange-500/20">{payments.find(([key]) => key === paymentFilter)?.[1]}<X className="h-3 w-3" aria-label="إلغاء التصفية" /></button>}</div><SearchBox value={search} onChange={setSearch} placeholder="بحث برقم الفاتورة أو العميل" /></div>
      {invoices.length === 0 ? <p className="py-12 text-center text-sm text-slate-400">لا توجد فواتير مطابقة</p> : <><div className="overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className={tableHead}><th className="px-4 py-2.5 sm:px-5">الفاتورة</th><th className="hidden px-4 py-2.5 md:table-cell">التاريخ</th><th className="hidden px-4 py-2.5 md:table-cell">العميل</th><th className="hidden px-4 py-2.5 md:table-cell">الدفع</th><th className="px-3 py-2.5 text-left sm:px-4">المبيعات</th>{canViewCost && <th className="hidden px-4 py-2.5 text-left md:table-cell">الكلفة</th>}{canViewProfit && <th className="px-3 py-2.5 text-left sm:px-4">الربح</th>}</tr></thead><tbody>{invoices.slice(0, shown.count).map(row => <tr key={row.id} className={tableRow}><td className="px-4 py-3 sm:px-5"><button type="button" onClick={() => go('sale', row.invoiceNumber)} title="فتح الفاتورة بالمبيعات" className={`${rowLink} whitespace-nowrap`}>{row.invoiceNumber}</button><span className="mt-0.5 block text-xs text-slate-400 md:hidden">{row.customerName} · <span className="tabular-nums">{dateOf(row.createdAt)}</span></span></td><td className="hidden px-4 py-3 tabular-nums text-slate-300 md:table-cell">{dateOf(row.createdAt)}</td><td className="hidden px-4 py-3 text-slate-200 md:table-cell">{row.customerName}</td><td className="hidden px-4 py-3 text-slate-300 md:table-cell">{sharesLabel(row.shares)}</td><td className="whitespace-nowrap px-3 py-3 text-left tabular-nums text-slate-100 sm:px-4">{money(row.netSales)}</td>{canViewCost && <td className="hidden whitespace-nowrap px-4 py-3 text-left tabular-nums text-slate-400 md:table-cell">{money(row.cost)}</td>}{canViewProfit && <td className={`whitespace-nowrap px-3 py-3 text-left font-semibold tabular-nums sm:px-4 ${Number(row.profit) < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{money(row.profit)}</td>}</tr>)}</tbody></table></div><ShowMore total={invoices.length} {...shown} /></>}
    </CardContent></Card>
  </div>;
}

function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="flex w-full max-w-xs items-center gap-2 rounded-lg border border-white/[0.10] bg-white/[0.03] px-3 py-2 focus-within:border-orange-500/50"><Search className="h-4 w-4 shrink-0 text-slate-400" aria-hidden /><input value={value} onChange={event => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} className="w-full bg-transparent! text-sm text-slate-100 shadow-none! outline-none placeholder:text-slate-400" /></label>;
}

const stockFilters = [['all', 'الكل'], ['low', 'قرب يخلص'], ['out', 'خلصان'], ['slow', 'راكد']] as const;
type StockFilter = typeof stockFilters[number][0];
const slowSpans = [[30, 'شهر'], [60, 'شهرين'], [90, '3 شهور']] as const;
/** In stock, and nobody bought it for that long. */
const isSlow = (row: ReportsData['products'][number], days: number) => row.quantity > 0 && row.idleDays >= days;

function InventoryTab({ slowDays, setSlowDays, data, canViewCost, products, search, setSearch, filter, setFilter }: { slowDays: number; setSlowDays: (days: number) => void; data: ReportsData; canViewCost: boolean; products: ReportsData['products']; search: string; setSearch: (value: string) => void; filter: StockFilter; setFilter: (value: StockFilter) => void }) {
  const units = products.reduce((sum, row) => sum + row.quantity, 0); const cost = products.reduce((sum, row) => sum + row.quantity * (row.costPrice || 0), 0); const sales = products.reduce((sum, row) => sum + row.quantity * row.sellPrice, 0);
  // Where the money sits comes first; in the two alert lists, the emptiest.
  const list = useMemo(() => [...products].sort((a, b) => filter === 'all' || filter === 'slow' ? b.quantity * b.sellPrice - a.quantity * a.sellPrice : a.quantity - b.quantity), [products, filter]);
  const shown = useShown(15, `${filter}|${slowDays}|${search}`);
  const counts: Record<StockFilter, number> = { all: data.products.length, low: data.products.filter(row => row.quantity > 0 && row.quantity <= row.minQuantity).length, out: data.products.filter(row => row.quantity <= 0).length, slow: data.products.filter(row => isSlow(row, slowDays)).length };
  return <div className="space-y-5">
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-4"><Kpi label="القطع بالمخزن" value={number(units)} note={`${number(products.length)} منتج`} />{canViewCost && <Kpi label="قيمتها بسعر الشراء" value={money(cost)} />}<Kpi label="قيمتها بسعر البيع" value={money(sales)} />{canViewCost && <Kpi label="الربح المتوقع إذا انباعت كلها" value={money(sales - cost)} tone="green" />}</div>
    <Card><CardContent className="p-0">
      <div className="no-print flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-1"><div className="flex gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1" role="group" aria-label="تصفية المخزون">{stockFilters.map(([key, label]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${filter === key ? 'bg-white/[0.12] text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>{label} <span className="font-normal tabular-nums text-slate-400">{number(counts[key])}</span></button>)}</div><SearchBox value={search} onChange={setSearch} placeholder="بحث باسم المنتج أو الباركود" />{filter === 'slow' && <div className="flex w-full flex-wrap items-center gap-2 text-sm text-slate-400"><span>ما انباع من</span>{slowSpans.map(([days, label]) => <button key={days} type="button" aria-pressed={slowDays === days} onClick={() => setSlowDays(days)} className={`rounded-lg px-3 py-1 font-semibold transition-colors ${slowDays === days ? 'bg-white/[0.12] text-slate-100' : 'text-slate-400 hover:text-slate-200'}`}>{label}</button>)}<span>· فلوس واقفة بيه <b className="tabular-nums text-amber-300">{money(canViewCost ? cost : sales)}</b>{canViewCost ? '' : ' بسعر البيع'}</span></div>}</div>
      {!list.length ? <p className="py-12 text-center text-sm text-slate-400">{filter === 'all' ? 'لا توجد منتجات مطابقة' : filter === 'slow' ? 'ماكو بضاعة راكدة. كل شي عندك ديتحرك.' : 'ماكو منتجات بهذه الحالة'}</p> : <><div className="overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className={tableHead}><th className="px-4 py-2.5 sm:px-5">المنتج</th><th className="px-4 py-2.5 text-left">الكمية</th>{canViewCost && <th className="hidden px-4 py-2.5 text-left md:table-cell">سعر الشراء</th>}<th className="hidden px-4 py-2.5 text-left md:table-cell">سعر البيع</th>{canViewCost && <th className="hidden px-4 py-2.5 text-left md:table-cell">القيمة بالشراء</th>}<th className="px-4 py-2.5 text-left">القيمة بالبيع</th></tr></thead><tbody>{list.slice(0, shown.count).map(row => <tr key={row.id} className={tableRow}><td className="px-4 py-3 sm:px-5"><span className="block font-semibold text-slate-100">{row.name}</span>{filter === 'slow' ? <span className="mt-0.5 block text-xs tabular-nums text-amber-300">{row.everSold ? `آخر بيع قبل ${number(row.idleDays)} يوم` : `ما انباع من ${number(row.idleDays)} يوم`}</span> : row.code && <span className="mt-0.5 block text-xs tabular-nums text-slate-400">{row.code}</span>}</td><td className="whitespace-nowrap px-4 py-3 text-left tabular-nums">{row.quantity <= 0 ? <span className="rounded-full bg-rose-500/15 px-2 py-1 text-xs font-bold text-rose-300">خلصان</span> : row.quantity <= row.minQuantity ? <span className="rounded-full bg-amber-500/15 px-2 py-1 text-xs font-bold text-amber-300">باقي {qtyLabel(row.quantity, row.byWeight)}</span> : <span className="text-slate-100">{qtyLabel(row.quantity, row.byWeight)}</span>}</td>{canViewCost && <td className="hidden whitespace-nowrap px-4 py-3 text-left tabular-nums text-slate-300 md:table-cell">{money(row.costPrice)}</td>}<td className="hidden whitespace-nowrap px-4 py-3 text-left tabular-nums text-slate-300 md:table-cell">{money(row.sellPrice)}</td>{canViewCost && <td className="hidden whitespace-nowrap px-4 py-3 text-left tabular-nums text-slate-300 md:table-cell">{money(row.quantity * (row.costPrice || 0))}</td>}<td className="whitespace-nowrap px-4 py-3 text-left tabular-nums text-slate-100">{money(row.quantity * row.sellPrice)}</td></tr>)}</tbody></table></div><ShowMore total={list.length} {...shown} /></>}
    </CardContent></Card>
  </div>;
}

const ageRows = [['أقل من شهر', 'bg-slate-400'], ['من شهر لشهرين', 'bg-amber-300'], ['من شهرين لـ3 شهور', 'bg-amber-500'], ['أكثر من 3 شهور', 'bg-rose-500']] as const;

function DebtsTab({ data, go }: { data: ReportsData; go: Go }) {
  const shown = useShown(15, '');
  const owed = data.debtAges.reduce((sum, value) => sum + value, 0);
  return <div className="space-y-5">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Kpi label="إلك على الزبائن" value={money(data.customerDebts.reduce((sum, row) => sum + row.balance, 0))} tone="orange" note={`${number(data.customerDebts.length)} زبون`} /><Kpi label="عليك للموردين" value={data.supplierDebt === null ? 'غير متوفر' : money(data.supplierDebt)} /></div>
    {owed > 0 && <Card><CardContent className="px-5 py-1"><h2 className="text-base font-bold text-slate-100">عمر الديون</h2><p className="mt-1 text-xs text-slate-400">كل ما يكبر الدين يصير أصعب تستلمه. القسط اللي ما حان وقته ينحسب ويا الجديد.</p>
      <ul className="mt-3 grid gap-x-8 gap-y-3 pb-2 sm:grid-cols-2">{ageRows.map(([label, color], index) => { const value = data.debtAges[index]; const pct = value / owed * 100; return <li key={label}><div className="flex items-baseline justify-between text-sm"><span className="text-slate-300">{label}</span><span className="font-semibold tabular-nums text-slate-100">{money(value)} <span className="text-xs font-normal text-slate-400">{pct.toFixed(0)}%</span></span></div><span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/[0.05]"><span className={`block h-full rounded-full ${color}`} style={{ width: `${pct}%` }} /></span></li>; })}</ul>
    </CardContent></Card>}
    <Card><CardContent className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-1"><div><h2 className="text-base font-bold text-slate-100">الزبائن المديونين</h2><p className="mt-1 text-xs text-slate-400">الأكبر ديناً أولاً</p></div><Button variant="outline" className="no-print" onClick={() => go('debts')}>استلام دفعة<ChevronLeft className="mr-1 h-4 w-4" aria-hidden /></Button></div>
      {!data.customerDebts.length ? <p className="py-12 text-center text-sm text-slate-400">ماكو ديون على الزبائن.</p> : <><div className="overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className={tableHead}><th className="px-5 py-2.5">الزبون</th><th className="px-4 py-2.5 text-left">الباقي عليه</th><th className="hidden px-4 py-2.5 sm:table-cell">أقدم دين</th><th className="px-4 py-2.5">تذكير</th></tr></thead><tbody>{data.customerDebts.slice(0, shown.count).map(row => <tr key={row.id} className={tableRow}><td className="px-5 py-3"><span className="block font-semibold text-slate-100">{row.name}</span>{row.phone && <span className="mt-0.5 block text-xs tabular-nums text-slate-400">{row.phone}</span>}</td><td className="whitespace-nowrap px-4 py-3 text-left font-bold tabular-nums text-orange-300">{money(row.balance)}</td><td className="hidden px-4 py-3 tabular-nums text-slate-300 sm:table-cell">{row.oldestDays === null ? '—' : row.oldestDays < 1 ? 'جديد' : `${number(row.oldestDays)} يوم`}</td><td className="px-4 py-3">{row.phone ? <a className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-xs font-bold text-emerald-300" href={`https://wa.me/${normalizeCustomerPhone(row.phone).replace(/^0/, '964')}?text=${encodeURIComponent(`مرحباً ${row.name}، نذكّركم بلطف بأن الرصيد المتبقي هو ${money(row.balance)}. شكراً لكم.`)}`} target="_blank" rel="noreferrer"><MessageCircle className="h-3.5 w-3.5" aria-hidden />واتساب</a> : <span className="text-xs text-slate-500">بدون رقم</span>}</td></tr>)}</tbody></table></div><ShowMore total={data.customerDebts.length} {...shown} /></>}
    </CardContent></Card>
  </div>;
}
