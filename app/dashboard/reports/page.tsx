'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { isMonthKey, monthKeyToDate } from '@/lib/month-selection';
import { ChevronLeft, Download, Printer, Search, MessageCircle, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PeriodNavigator, createPeriodSelection, localDateKey, type PeriodSelection } from '@/components/ui/PeriodNavigator';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { exportToCSV } from '@/lib/export-csv';
import { getWhatsAppUrl } from '@/lib/support';
import { getReportsData, paymentKey, type ReportPeriodSelection, type ReportsData } from '@/lib/reports';
import { useOrganization } from '@/components/organization-provider';

const emptyData: ReportsData = { invoices: [], products: [], customerDebts: [], supplierDebt: null, sales: 0, netSales: 0, expenses: 0, receivables: 0, invoiceCount: 0, paymentTotals: {}, topProducts: [] };
const money = (value: number | undefined) => `${Math.round(Number(value || 0)).toLocaleString('en-US')} ${currencySymbol()}`;
const number = (value: number | undefined) => Math.round(Number(value || 0)).toLocaleString('en-US');
const tabs = [['profit', 'الأرباح والمبيعات'], ['inventory', 'جرد المخزون'], ['debts', 'الديون والتحصيل'], ['other', 'تقرير إضافي']] as const;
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

function Kpi({ label, value, tone = 'slate', note, onClick, hint }: { label: string; value: string; tone?: 'slate' | 'green' | 'red' | 'orange'; note?: string; onClick?: () => void; hint?: string }) {
  const body = <CardContent className="p-4"><p className="text-sm text-slate-400">{label}</p><p className={`mt-2 text-2xl font-bold tabular-nums ${tone === 'green' ? 'text-emerald-300' : tone === 'red' ? 'text-rose-300' : tone === 'orange' ? 'text-orange-300' : 'text-slate-100'}`}>{value}</p>{note && <p className="mt-1 text-xs text-slate-400">{note}</p>}</CardContent>;
  if (!onClick) return <Card>{body}</Card>;
  return <Card className="group relative transition-colors hover:border-white/[0.16]"><button type="button" onClick={onClick} title={hint} aria-label={`${label}: ${hint || ''}`} className="block w-full rounded-[inherit] text-right focus-visible:outline-2 focus-visible:outline-orange-400">{body}<ChevronLeft className="absolute left-3 top-4 h-4 w-4 text-slate-500 transition-colors group-hover:text-orange-300" /></button></Card>;
}

const tableHead = 'border-b border-white/[0.07] bg-white/[0.03] text-xs font-semibold text-slate-400';
const tableRow = 'border-b border-white/[0.05] transition-colors hover:bg-white/[0.03]';

export default function ReportsPage() {
  useCurrencySubscription();
  const router = useRouter(); const pathname = usePathname(); const params = useSearchParams();
  const { can } = useOrganization();
  const canViewReports = can('view_reports'); const canViewProfit = can('view_dashboard_profits'); const canViewCost = can('view_cost_prices');
  const tabParam = params.get('tab') as Tab | null; const activeTab: Tab = tabParam && validTabs.has(tabParam) ? tabParam : 'profit';
  const [periodSelection, setPeriodSelection] = useState<PeriodSelection>(() => createPeriodSelection(new Date(), 'monthly'));
  const [data, setData] = useState<ReportsData>(emptyData); const [loading, setLoading] = useState(true); const [error, setError] = useState<string | null>(null); const [invoiceSearch, setInvoiceSearch] = useState(''); const [productSearch, setProductSearch] = useState(''); const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'out'>('all'); const [paymentFilter, setPaymentFilter] = useState('');
  useEffect(() => {
    const period = params.get('period'); const month = params.get('month'); const date = params.get('date'); const from = params.get('from'); const to = params.get('to');
    if (period === 'today') { const selectedDate = date || localDateKey(new Date()); setPeriodSelection(current => ({ ...current, mode: 'daily', date: selectedDate, startDate: selectedDate, endDate: selectedDate })); }
    else if (period === 'custom' && from && to) setPeriodSelection(current => ({ ...current, mode: 'custom', startDate: from, endDate: to }));
    else if (month && isMonthKey(month)) setPeriodSelection(current => ({ ...current, mode: 'monthly', month }));
    else if (period === 'all') setPeriodSelection(current => ({ ...current, mode: 'all' }));
  }, [params]);
  const reportPeriod = useMemo(() => selectionToPeriod(periodSelection), [periodSelection]);
  const load = useCallback(async () => { if (!reportPeriod || !canViewReports) return; setLoading(true); setError(null); try { setData(await getReportsData(reportPeriod, { canViewProfit, canViewCost })); } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر تحميل بيانات التقارير'); } finally { setLoading(false); } }, [reportPeriod, canViewReports, canViewProfit, canViewCost]);
  useEffect(() => { void load(); }, [load]);
  const periodLabel = periodSelection.mode === 'custom' ? `${periodSelection.startDate} — ${periodSelection.endDate}` : periodSelection.mode === 'monthly' ? monthTitle.format(new Date(`${periodSelection.month}-15T12:00:00+03:00`)) : periodSelection.mode === 'yearly' ? `عام ${periodSelection.year}` : periodSelection.mode === 'all' ? 'كل الفترات' : periodSelection.date;
  const filteredInvoices = data.invoices.filter(row => (!paymentFilter || paymentKey(row.paymentType) === paymentFilter) && `${row.invoiceNumber} ${row.customerName} ${row.paymentType}`.toLowerCase().includes(invoiceSearch.toLowerCase()));
  const filteredProducts = data.products.filter(row => { const matchesSearch = `${row.name} ${row.code}`.toLowerCase().includes(productSearch.toLowerCase()); const matchesFilter = stockFilter === 'out' ? row.quantity <= 0 : stockFilter === 'low' ? row.quantity > 0 && row.quantity <= row.minQuantity : true; return matchesSearch && matchesFilter; });
  const exportOpenTab = () => { if (activeTab === 'profit') exportToCSV('cashly-profit-report.csv', ['الفاتورة', 'التاريخ', 'العميل', 'طريقة الدفع', 'صافي المبيعات', ...(canViewCost ? ['التكلفة'] : []), ...(canViewProfit ? ['ربح الفاتورة'] : [])], filteredInvoices.map(row => [row.invoiceNumber, row.createdAt, row.customerName, row.paymentType, row.netSales, ...(canViewCost ? [row.cost] : []), ...(canViewProfit ? [row.profit] : [])])); else if (activeTab === 'inventory') exportToCSV('cashly-inventory-report.csv', ['المنتج', 'الباركود', 'الكمية', ...(canViewCost ? ['سعر التكلفة', 'إجمالي التكلفة'] : []), 'سعر البيع', 'القيمة البيعية'], filteredProducts.map(row => [row.name, row.code, row.quantity, ...(canViewCost ? [row.costPrice, row.quantity * (row.costPrice || 0)] : []), row.sellPrice, row.quantity * row.sellPrice])); else if (activeTab === 'debts') exportToCSV('cashly-debts-report.csv', ['العميل', 'الهاتف', 'الرصيد', 'آخر فاتورة'], data.customerDebts.map(row => [row.name, row.phone, row.balance, row.lastInvoiceDate || ''])); };
  const printReport = () => window.print();
  const setTab = (next: Tab) => router.replace(`${pathname}?tab=${next}`);
  const periodQuery = reportPeriod && typeof reportPeriod === 'object' ? `period=custom&from=${reportPeriod.startDate}&to=${reportPeriod.endDate}` : 'period=all';
  const go = (target: GoTarget, value = '') => {
    if (target === 'invoices' || target === 'products') document.getElementById(`report-${target}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (target === 'inventory') { setProductSearch(value); setStockFilter('all'); setTab('inventory'); }
    else if (target === 'debts') setTab('debts');
    else if (target === 'expenses') router.push(`/dashboard/finance/expenses?${periodQuery}`);
    else if (target === 'sale') router.push(`/dashboard/sales?q=${encodeURIComponent(value)}&period=all`);
  };
  const profit = data.profit || 0; const margin = data.netSales ? profit / data.netSales * 100 : 0;

  if (!canViewReports) return <div dir="rtl" className="p-6"><Card><CardContent className="p-8 text-center"><h1 className="text-xl font-bold">ليس لديك صلاحية عرض التقارير</h1><p className="mt-2 text-sm text-slate-400">اطلب من صاحب المتجر تفعيل صلاحية التقارير لحسابك.</p></CardContent></Card></div>;
  return <div dir="rtl" className="reports-page space-y-5 p-4 sm:p-6">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><h1 className="text-2xl font-bold text-slate-100">التقارير المالية والإدارية</h1><p className="mt-1 text-sm text-slate-400">بيانات مباشرة من فواتير المتجر ومخزونه وحساباته.</p></div><div className="no-print flex gap-2"><Button variant="outline" onClick={exportOpenTab}><Download className="ml-2 h-4 w-4" />تصدير Excel (CSV)</Button><Button onClick={printReport}><Printer className="ml-2 h-4 w-4" />طباعة التقرير</Button></div></header>
    <nav className="no-print flex gap-6 overflow-x-auto border-b border-white/[0.07]" aria-label="تبويبات التقارير">{tabs.map(([key, label]) => <button key={key} type="button" onClick={() => setTab(key)} aria-current={activeTab === key ? 'page' : undefined} className={`-mb-px whitespace-nowrap border-b-2 px-1 pb-3 pt-1 text-sm font-semibold transition-colors ${activeTab === key ? 'border-orange-500 text-orange-300' : 'border-transparent text-slate-400 hover:text-slate-200'}`}>{label}</button>)}</nav>
    <PeriodNavigator className="no-print p-2" value={periodSelection} onChange={setPeriodSelection} />
    {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    {loading ? <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-12 text-center text-slate-400">جاري تحميل بيانات التقرير...</div> : activeTab === 'profit' ? <ProfitTab go={go} paymentFilter={paymentFilter} setPaymentFilter={setPaymentFilter} data={data} canViewProfit={canViewProfit} canViewCost={canViewCost} invoices={filteredInvoices} search={invoiceSearch} setSearch={setInvoiceSearch} periodLabel={periodLabel} profit={profit} margin={margin} /> : activeTab === 'inventory' ? <InventoryTab data={data} canViewCost={canViewCost} products={filteredProducts} search={productSearch} setSearch={setProductSearch} filter={stockFilter} setFilter={setStockFilter} /> : activeTab === 'debts' ? <DebtsTab data={data} /> : <Card><CardContent className="p-10 text-center"><h2 className="text-xl font-bold">التقرير الإضافي قيد التجهيز</h2><p className="mt-2 text-sm text-slate-400">سيظهر هنا التبويب الرابع بعد تحديد مواصفاته.</p></CardContent></Card>}
  </div>;
}

type GoTarget = 'invoices' | 'products' | 'inventory' | 'debts' | 'expenses' | 'sale';

function ProfitTab({ go, paymentFilter, setPaymentFilter, data, canViewProfit, canViewCost, invoices, search, setSearch, periodLabel, profit, margin }: { go: (target: GoTarget, value?: string) => void; paymentFilter: string; setPaymentFilter: (value: string) => void; data: ReportsData; canViewProfit: boolean; canViewCost: boolean; invoices: ReportsData['invoices']; search: string; setSearch: (value: string) => void; periodLabel: string; profit: number; margin: number }) {
  const averageInvoice = data.invoiceCount ? data.netSales / data.invoiceCount : 0;
  const cogs = data.cogs || 0;
  const sales = data.netSales || 0;
  const share = (value: number) => sales > 0 ? value / sales * 100 : 0;
  const rows = [
    { label: 'صافي المبيعات', value: sales, bar: 'bg-orange-500', text: 'text-slate-100', show: true, target: 'invoices' as GoTarget, hint: 'عرض الفواتير' },
    { label: 'تكلفة البضاعة', value: cogs, bar: 'bg-zinc-400', text: 'text-zinc-300', show: canViewCost, target: 'inventory' as GoTarget, hint: 'فتح جرد المخزون' },
    { label: 'المصاريف التشغيلية', value: data.expenses, bar: 'bg-rose-400', text: 'text-rose-300', show: true, target: 'expenses' as GoTarget, hint: 'فتح صفحة المصاريف' },
    { label: profit >= 0 ? 'صافي الربح' : 'صافي الخسارة', value: Math.abs(profit), bar: profit >= 0 ? 'bg-emerald-500' : 'bg-rose-500', text: profit >= 0 ? 'text-emerald-300' : 'text-rose-300', show: canViewProfit, target: 'products' as GoTarget, hint: 'أكثر المنتجات مبيعاً' },
  ].filter(row => row.show);
  const scale = Math.max(sales, cogs + data.expenses, 1);
  const segments = [{ value: canViewCost ? cogs : 0, color: 'bg-zinc-400', label: 'التكلفة' }, { value: data.expenses, color: 'bg-rose-400', label: 'المصاريف' }, { value: canViewProfit ? Math.max(0, profit) : 0, color: 'bg-emerald-500', label: 'الربح' }];
  const payments = [['cash', 'نقدي', 'bg-emerald-500'], ['credit', 'آجل', 'bg-orange-500'], ['transfer', 'تحويل', 'bg-sky-400']] as const;
  const paymentSum = payments.reduce((sum, [key]) => sum + (data.paymentTotals[key] || 0), 0);
  return <div id="printable-report" className="space-y-5">
    <div className="print-report-heading hidden rounded-2xl border border-slate-200 bg-white p-5 text-slate-900"><div className="flex items-start justify-between gap-4"><div><p className="text-xs font-bold text-orange-600">Cashly ERP</p><h1 className="mt-1 text-2xl font-black">تقرير الأداء المالي</h1><p className="mt-1 text-sm">الفترة: {periodLabel} · تاريخ الإصدار: {new Date().toLocaleString('ar-IQ-u-nu-latn')}</p></div></div></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi onClick={() => go('invoices')} hint="عرض الفواتير" label="صافي المبيعات" value={money(sales)} note={`${data.invoiceCount.toLocaleString('en-US')} فاتورة`} />
      <Kpi onClick={() => go('invoices')} hint="عرض الفواتير" label="متوسط الفاتورة" value={money(averageInvoice)} note="لكل فاتورة في هذه الفترة" />
      <Kpi onClick={() => go(canViewCost ? 'inventory' : 'expenses')} hint={canViewCost ? 'فتح جرد المخزون' : 'فتح صفحة المصاريف'} label={canViewCost ? 'التكلفة والمصاريف' : 'المصاريف'} value={money((canViewCost ? cogs : 0) + data.expenses)} note={canViewCost ? `${share(cogs + data.expenses).toFixed(1)}% من المبيعات` : undefined} tone="red" />
      <Kpi onClick={() => go('products')} hint="أكثر المنتجات مبيعاً" label="صافي الربح" value={canViewProfit ? money(profit) : 'محجوب'} tone={profit >= 0 ? 'green' : 'red'} note={canViewProfit ? `هامش ${margin.toFixed(1)}%` : 'تحتاج صلاحية رؤية الأرباح'} />
    </div>
    <Card><CardContent className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-base font-bold text-slate-100">من المبيعات إلى الربح</h2><p className="mt-1 text-xs text-slate-400">كم يبقى من كل دينار مبيعات بعد التكلفة والمصاريف · {periodLabel}</p></div>{canViewProfit && <span className={`rounded-full border px-3 py-1 text-sm font-semibold tabular-nums ${profit >= 0 ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : 'border-rose-500/30 bg-rose-500/10 text-rose-300'}`}>هامش الربح {margin.toFixed(1)}%</span>}</div>
      {sales <= 0 && data.expenses <= 0 ? <p className="py-10 text-center text-sm text-slate-400">لا توجد مبيعات أو مصاريف في هذه الفترة</p> : <>
        <div className="mt-5 flex h-3 overflow-hidden rounded-full bg-white/[0.05]" role="img" aria-label="توزيع المبيعات بين التكلفة والمصاريف والربح">{segments.filter(seg => seg.value > 0).map(seg => <span key={seg.label} className={`${seg.color} h-full`} style={{ width: `${seg.value / scale * 100}%` }} title={`${seg.label}: ${number(seg.value)}`} />)}</div>
        <ul className="mt-5 divide-y divide-white/[0.05]">{rows.map(row => <li key={row.label}><button type="button" onClick={() => go(row.target)} title={row.hint} className="group w-full rounded-lg px-2 text-right transition-colors hover:bg-white/[0.03] focus-visible:outline-2 focus-visible:outline-orange-400 grid grid-cols-[9rem_1fr_auto_1rem] items-center gap-4 py-3 sm:grid-cols-[11rem_1fr_9rem_4rem_1rem]">
          <span className="flex items-center gap-2 text-sm text-slate-300"><span className={`h-2.5 w-2.5 rounded-full ${row.bar}`} />{row.label}</span>
          <span className="h-2 overflow-hidden rounded-full bg-white/[0.05]"><span className={`block h-full rounded-full ${row.bar}`} style={{ width: `${Math.max(1, row.value / scale * 100)}%` }} /></span>
          <span className={`text-left text-sm font-bold tabular-nums ${row.text}`}>{money(row.value)}</span>
          <span className="hidden text-left text-xs tabular-nums text-slate-500 sm:block">{share(row.value).toFixed(1)}%</span>
          <ChevronLeft className="h-4 w-4 text-slate-600 transition-colors group-hover:text-orange-300" />
        </button></li>)}</ul>
      </>}
    </CardContent></Card>
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
      <Card><CardContent className="p-5"><h2 className="text-base font-bold text-slate-100">طرق الدفع</h2><ul className="mt-3 space-y-1">{payments.map(([key, label, color]) => { const value = data.paymentTotals[key] || 0; const pct = paymentSum ? value / paymentSum * 100 : 0; const active = paymentFilter === key; return <li key={key}><button type="button" aria-pressed={active} onClick={() => { setPaymentFilter(active ? '' : key); go('invoices'); }} title="تصفية الفواتير بطريقة الدفع" className={`w-full rounded-lg p-2 text-right transition-colors hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-orange-400 ${active ? 'bg-white/[0.05] ring-1 ring-orange-500/40' : ''}`}><div className="flex items-baseline justify-between text-sm"><span className="text-slate-300">{label}</span><span className="font-semibold tabular-nums text-slate-100">{money(value)} <span className="text-xs font-normal text-slate-500">{pct.toFixed(0)}%</span></span></div><span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/[0.05]"><span className={`block h-full rounded-full ${color}`} style={{ width: `${pct}%` }} /></span></button></li>; })}</ul></CardContent></Card>
      <Card id="report-products" className="scroll-mt-4 lg:col-span-2"><CardContent className="p-5"><h2 className="text-base font-bold text-slate-100">أكثر 5 منتجات مبيعاً</h2>{data.topProducts.length === 0 ? <p className="py-8 text-center text-sm text-slate-400">لا توجد مبيعات في هذه الفترة</p> : <div className="mt-3 overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr className={tableHead}><th className="w-10 p-2.5">#</th><th className="p-2.5">المنتج</th><th className="p-2.5">الكمية</th><th className="p-2.5">المبيعات</th>{canViewProfit && <th className="p-2.5">الربح</th>}</tr></thead><tbody>{data.topProducts.map((row, index) => <tr key={row.name} onClick={() => go('inventory', row.name)} title="فتح المنتج في جرد المخزون" className={`${tableRow} cursor-pointer`}><td className="p-2.5 tabular-nums text-slate-500">{index + 1}</td><td className="p-2.5 font-medium text-slate-100">{row.name}</td><td className="p-2.5 tabular-nums text-slate-300">{number(row.quantity)}</td><td className="p-2.5 tabular-nums text-slate-200">{money(row.sales)}</td>{canViewProfit && <td className="p-2.5 tabular-nums text-emerald-300">{money(row.profit)}</td>}</tr>)}</tbody></table></div>}</CardContent></Card>
    </div>
    <Card id="report-invoices" className="scroll-mt-4"><CardContent className="p-0"><div className="no-print flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] p-4"><div><h2 className="text-base font-bold text-slate-100">الفواتير</h2><p className="mt-0.5 text-xs text-slate-400">{invoices.length.toLocaleString('en-US')} فاتورة · {periodLabel}</p>{paymentFilter && <button type="button" onClick={() => setPaymentFilter('')} className="mt-2 inline-flex items-center gap-1 rounded-full border border-orange-500/30 bg-orange-500/10 px-2.5 py-0.5 text-xs font-semibold text-orange-300 hover:bg-orange-500/20">{payments.find(([key]) => key === paymentFilter)?.[1]}<X className="h-3 w-3" aria-label="إلغاء التصفية" /></button>}</div><label className="flex w-full max-w-xs items-center gap-2 rounded-lg border border-white/[0.10] bg-white/[0.03] px-3 py-2"><Search className="h-4 w-4 text-slate-400" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث برقم الفاتورة أو العميل" className="w-full bg-transparent text-sm text-slate-100 outline-none placeholder:text-slate-500" /></label></div>{invoices.length === 0 ? <p className="py-12 text-center text-sm text-slate-400">لا توجد فواتير مطابقة</p> : <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-right text-sm"><thead><tr className={tableHead}>{['الفاتورة', 'التاريخ', 'العميل', 'طريقة الدفع', 'صافي المبيعات', ...(canViewCost ? ['التكلفة'] : []), ...(canViewProfit ? ['ربح الفاتورة'] : [])].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{invoices.map(row => <tr key={row.id} onClick={() => go('sale', row.invoiceNumber)} title="فتح الفاتورة في المبيعات" className={`${tableRow} cursor-pointer`}><td className="p-3 font-semibold text-slate-100">{row.invoiceNumber}</td><td className="p-3 tabular-nums text-slate-300">{new Date(row.createdAt).toLocaleDateString('en-US')}</td><td className="p-3 text-slate-200">{row.customerName}</td><td className="p-3 text-slate-300">{payments.find(([key]) => key === paymentKey(row.paymentType))?.[1] || row.paymentType}</td><td className="p-3 tabular-nums text-slate-100">{money(row.netSales)}</td>{canViewCost && <td className="p-3 tabular-nums text-slate-400">{money(row.cost)}</td>}{canViewProfit && <td className={`p-3 font-semibold tabular-nums ${(row.profit || 0) < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>{money(row.profit)}</td>}</tr>)}</tbody><tfoot className="border-t border-white/[0.10] bg-white/[0.03] font-bold text-slate-100"><tr><td className="p-3" colSpan={4}>الإجمالي</td><td className="p-3 tabular-nums">{money(invoices.reduce((sum, row) => sum + row.netSales, 0))}</td>{canViewCost && <td className="p-3 tabular-nums text-slate-300">{money(invoices.reduce((sum, row) => sum + (row.cost || 0), 0))}</td>}{canViewProfit && <td className="p-3 tabular-nums text-emerald-300">{money(invoices.reduce((sum, row) => sum + (row.profit || 0), 0))}</td>}</tr></tfoot></table></div>}</CardContent></Card>
  </div>;
}

function InventoryTab({ data, canViewCost, products, search, setSearch, filter, setFilter }: { data: ReportsData; canViewCost: boolean; products: ReportsData['products']; search: string; setSearch: (value: string) => void; filter: 'all' | 'low' | 'out'; setFilter: (value: 'all' | 'low' | 'out') => void }) {
  const totalUnits = products.reduce((sum, row) => sum + row.quantity, 0); const cost = products.reduce((sum, row) => sum + row.quantity * (row.costPrice || 0), 0); const sales = products.reduce((sum, row) => sum + row.quantity * row.sellPrice, 0);
  return <div className="space-y-5"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"><Kpi label="إجمالي المنتجات والقطع" value={number(totalUnits)} note={`${number(data.products.length)} منتج`} /><Kpi label="رأس المال بالمخزن" value={canViewCost ? money(cost) : 'محجوب'} /><Kpi label="القيمة البيعية المتوقعة" value={money(sales)} /><Kpi label="الربح المتوقع من المخزون" value={canViewCost ? money(sales - cost) : 'محجوب'} tone="green" /></div><Card><CardContent className="p-4"><div className="no-print flex flex-wrap items-center gap-2"><div className="flex flex-1 items-center gap-2 rounded-lg border border-white/[0.10] bg-white/[0.03] px-3 py-2"><Search className="h-4 w-4 text-slate-400" /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث باسم المنتج أو الباركود" className="w-full bg-transparent text-sm outline-none" /></div>{[['all', 'الكل'], ['low', 'نواقص المخزون'], ['out', 'نفد من المخزن']].map(([key, label]) => <button key={key} type="button" onClick={() => setFilter(key as 'all' | 'low' | 'out')} className={`rounded-lg px-3 py-2 text-sm font-semibold ${filter === key ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300'}`}>{label}</button>)}</div><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[760px] text-right text-sm"><thead><tr className={tableHead}>{['المنتج', 'الباركود', 'الكمية', ...(canViewCost ? ['سعر التكلفة', 'إجمالي التكلفة'] : []), 'سعر البيع', 'القيمة البيعية', 'الحالة'].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{products.map(row => { const status = row.quantity <= 0 ? 'نافد' : row.quantity <= row.minQuantity ? 'قليل' : 'متوفر'; return <tr key={row.id} className={tableRow}><td className="p-3 font-semibold">{row.name}</td><td className="p-3">{row.code || '—'}</td><td className="p-3 tabular-nums">{number(row.quantity)}</td>{canViewCost && <><td className="p-3 tabular-nums">{money(row.costPrice)}</td><td className="p-3 tabular-nums">{money(row.quantity * (row.costPrice || 0))}</td></>}<td className="p-3 tabular-nums">{money(row.sellPrice)}</td><td className="p-3 tabular-nums">{money(row.quantity * row.sellPrice)}</td><td className="p-3"><span className={`rounded-full px-2 py-1 text-xs font-bold ${status === 'متوفر' ? 'bg-emerald-500/15 text-emerald-300' : status === 'قليل' ? 'bg-orange-500/15 text-orange-300' : 'bg-rose-500/15 text-rose-300'}`}>{status}</span></td></tr>; })}</tbody></table></div></CardContent></Card></div>;
}

function DebtsTab({ data }: { data: ReportsData }) {
  return <div className="space-y-5"><div className="grid grid-cols-1 gap-3 sm:grid-cols-3"><Kpi label="إجمالي ديون العملاء (لنا)" value={money(data.customerDebts.reduce((sum, row) => sum + row.balance, 0))} tone="orange" /><Kpi label="إجمالي ديون الموردين (علينا)" value={data.supplierDebt === null ? 'غير متوفر' : money(data.supplierDebt)} /><Kpi label="عدد الحسابات المدينة" value={number(data.customerDebts.length)} /></div><Card><CardContent className="p-0"><div className="border-b border-white/[0.07] p-4"><h2 className="font-bold">العملاء المدينون</h2><p className="mt-1 text-xs text-slate-400">مرتبة من الرصيد الأكبر إلى الأصغر.</p></div><div className="overflow-x-auto"><table className="w-full min-w-[650px] text-right text-sm"><thead><tr className={tableHead}>{['العميل', 'الهاتف', 'المبلغ المتبقي', 'آخر حركة', 'تذكير'].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead><tbody>{data.customerDebts.map(row => <tr key={row.id} className={tableRow}><td className="p-3 font-semibold">{row.name}</td><td className="p-3">{row.phone || '—'}</td><td className="p-3 font-bold tabular-nums text-orange-300">{money(row.balance)}</td><td className="p-3">{row.lastInvoiceDate ? new Date(row.lastInvoiceDate).toLocaleDateString('en-US') : '—'}</td><td className="p-3">{row.phone && <a className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/15 px-2 py-1 text-xs font-bold text-emerald-300" href={getWhatsAppUrl(`مرحباً ${row.name}، نذكّركم بلطف بأن الرصيد المتبقي هو ${number(row.balance)}. شكراً لكم.`)} target="_blank" rel="noreferrer"><MessageCircle className="h-3.5 w-3.5" />واتساب</a>}</td></tr>)}</tbody></table></div></CardContent></Card></div>;
}
