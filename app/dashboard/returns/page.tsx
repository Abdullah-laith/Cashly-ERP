'use client';

import { friendlyError } from '@/lib/friendly-error';
import { SALES_ONLY } from '@/lib/old-debt';
import { currencyDecimals } from '@/lib/currency';
import { lineTotal, qtyLabel } from '@/lib/quantity';
import { isDebtSale, type Parts } from '@/lib/split-payment';
import { formatMoney, getSystemCurrency, useCurrencySubscription } from '@/lib/currency';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileText, MessageCircle, PackageCheck, PackageX, Printer, RotateCcw, Search, Undo2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Icon3D } from '@/components/ui/Icon3D';
import { EmptyState, TableSkeleton } from '@/components/ui/EmptyState';
import { PeriodNavigator, periodRange } from '@/components/ui/PeriodNavigator';
import { useSharedPeriod } from '@/lib/use-shared-period';

import { formatBaghdadDateTime } from '@/lib/date-format';
import { printInvoicePDF, printReportPDF, type InvoiceData } from '@/lib/print-engine';
import { shareInvoiceViaWhatsApp } from '@/lib/whatsapp-invoice';
import { soundEngine } from '@/lib/sound-engine';
import { useOrganization } from '@/components/organization-provider';
import { useToast } from '@/components/ui/toast-provider';
import { exportToExcel } from '@/lib/export-excel';
import { catalogPages, rowsOfInvoices } from '@/lib/catalog-pages';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';

type ReturnInvoice = {
  id: string;
  invoice_number?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_type?: 'online' | 'in_store' | null;
  order_type?: string | null;
  table_no?: string | null;
  payment_type?: string | null;
  payment_method?: string | null;
  payments?: Parts | null;
  total_amount: number | string;
  subtotal_amount?: number | string | null;
  discount_amount?: number | string | null;
  discount_mode?: 'amount' | 'percent' | null;
  shipping_amount?: number | string | null;
  remaining_debt?: number | string | null;
  return_previous_debt?: number | string | null;
  return_reason?: string | null;
  return_note?: string | null;
  returned_at?: string | null;
  created_at: string;
  warehouse_id?: string | null;
  stock_restored?: boolean | null;
  items?: Array<{ name: string; quantity: number; price?: number; weight?: boolean }>;
};

type Line = { name: string; qty: number; price: number; weight?: boolean; total?: number };
const line = (name: string, qty: number, price: number, weight: boolean): Line => ({ name, qty, price, weight, total: lineTotal(price, qty, currencyDecimals()) });
const money = (value: number) => formatMoney(value);
const customerTypeLabel = (type?: string | null) => type === 'online' ? 'أونلاين' : 'زيارة للمحل';

export default function ReturnsPage() {
  useCurrencySubscription();
  const { organization, organizationId, user } = useOrganization();
  const { showToast } = useToast();
  const [periodSelection, setPeriodSelection] = useSharedPeriod();
  const [invoices, setInvoices] = useState<ReturnInvoice[]>([]);
  const [totalPeriodInvoices, setTotalPeriodInvoices] = useState(0);
  const [searchTerm, setSearchTerm] = useState('');
  const [customerFilter, setCustomerFilter] = useState<'all' | 'online' | 'in_store'>('all');
  const [loading, setLoading] = useState(true);
  const [undoing, setUndoing] = useState<string | null>(null);

  const range = useMemo(() => periodRange(periodSelection), [periodSelection]);
  const startDateIso = range?.start.toISOString() ?? '';
  const endDateIso = range?.end.toISOString() ?? '';

  const loadSeq = useRef(0);
  const loadData = useCallback(async () => {
    const seq = ++loadSeq.current;
    const cacheKey = `returns:${organizationId}:${user?.id}:${startDateIso}:${endDateIso}`;
    const cached = getCached<{ invoices: ReturnInvoice[]; totalPeriodInvoices: number }>(cacheKey);
    if (cached) { setInvoices(cached.invoices); setTotalPeriodInvoices(cached.totalPeriodInvoices); setLoading(false); }
    else setLoading(true);
    try {
      const returned = catalogPages<ReturnInvoice>((from, to) => {
        let query = supabase.from('invoices').select('*').eq('status', 'returned').is('deleted_at', null);
        if (startDateIso && endDateIso) query = query.gte('returned_at', startDateIso).lte('returned_at', endDateIso);
        return query.order('returned_at', { ascending: false }).order('id').range(from, to);
      });
      let totalQuery = supabase.from('invoices').select('id', { count: 'exact', head: true }).is('deleted_at', null).neq('status', 'returned').or(SALES_ONLY);
      if (startDateIso && endDateIso) {
        totalQuery = totalQuery.gte('created_at', startDateIso).lte('created_at', endDateIso);
      }
      const [{ data, error }, { count, error: totalError }] = await Promise.all([returned, totalQuery]);
      if (error) showToast(`تعذر تحميل الطلبات الراجعة: ${friendlyError(error)}`);
      if (totalError) showToast(`تعذر حساب إجمالي الفواتير: ${friendlyError(totalError)}`);
      const rows = data || [];
      if (rows.length) {
        const { data: items, error: itemsError } = await rowsOfInvoices(rows.map(row => row.id), (ids, from, to) => supabase.from('invoice_items').select('id, invoice_id, product_id, quantity, price, products(name, by_weight)').in('invoice_id', ids).order('id').range(from, to));
        if (itemsError) showToast(`تعذر تحميل تفاصيل المنتجات: ${friendlyError(itemsError)}`);
        const grouped = new Map<string, ReturnInvoice['items']>();
        for (const item of (items || []) as any[]) {
          const product = Array.isArray(item.products) ? item.products[0] : item.products;
          const current = grouped.get(item.invoice_id) || [];
          current.push({ name: product?.name || 'مبيعات عامة', quantity: Number(item.quantity || 0), price: Number(item.price || 0), weight: Boolean(product?.by_weight) });
          grouped.set(item.invoice_id, current);
        }
        for (const row of rows) row.items = grouped.get(row.id) || [];
      }
      // A newer period selection started its own load; drop this stale result.
      if (seq !== loadSeq.current || error) return;
      setCached(cacheKey, { invoices: rows, totalPeriodInvoices: count || 0 });
      setInvoices(rows);
      setTotalPeriodInvoices(count || 0);
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [endDateIso, showToast, startDateIso, organizationId, user?.id]);

  useEffect(() => { void loadData(); }, [loadData]);

  const visibleInvoices = useMemo(() => {
    const rawSearch = searchTerm.trim().toLowerCase();
    const numericSearch = rawSearch.replace(/^inv[-\s#]*/i, '').replace(/^0+/, '');
    return invoices.filter(invoice => {
      const invoiceNumber = (invoice.invoice_number || '').toLowerCase();
      const invoiceDigits = invoiceNumber.replace(/^inv[-\s#]*/i, '').replace(/^0+/, '');
      const matchesSearch = `${invoice.customer_name || ''} ${invoice.customer_phone || ''}`.toLowerCase().includes(rawSearch) || invoiceNumber.includes(rawSearch) || (numericSearch.length > 0 && invoiceDigits === numericSearch);
      return matchesSearch && (customerFilter === 'all' || (invoice.customer_type || 'in_store') === customerFilter);
    });
  }, [customerFilter, invoices, searchTerm]);

  const totalReturned = visibleInvoices.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
  const reason = visibleInvoices.reduce((best, invoice) => {
    const key = invoice.return_reason || 'غير محدد';
    best[key] = (best[key] || 0) + 1;
    return best;
  }, {} as Record<string, number>);
  const topReason = Object.entries(reason).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';
  const returnRate = (totalPeriodInvoices + invoices.length) ? (invoices.length / (totalPeriodInvoices + invoices.length)) * 100 : 0;

  const loadLines = async (invoice: ReturnInvoice): Promise<Line[]> => {
    if (invoice.items?.length) return invoice.items.map(item => line(item.name, item.quantity, Number(item.price || 0), Boolean(item.weight)));
    const { data, error } = await supabase.from('invoice_items').select('quantity, price, products(name, by_weight)').eq('invoice_id', invoice.id);
    if (error) {
      showToast(`تعذر تحميل تفاصيل الفاتورة: ${friendlyError(error)}`);
      return [];
    }
    return ((data || []) as any[]).map(item => { const product = Array.isArray(item.products) ? item.products[0] : item.products; return line(product?.name || 'مبيعات عامة', Number(item.quantity || 0), Number(item.price || 0), Boolean(product?.by_weight)); });
  };

  const printInvoice = async (invoice: ReturnInvoice) => {
    const lines = await loadLines(invoice);
    const data: InvoiceData = {
      invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at,
      customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || undefined,
      customerType: invoice.customer_type || 'in_store', orderType: invoice.order_type, tableNo: invoice.table_no, paymentMethod: invoice.payment_method, paymentType: isDebtSale(invoice) ? 'credit' : 'cash', payments: invoice.payments || undefined,
      lines, subtotal: Number(invoice.subtotal_amount ?? invoice.total_amount ?? 0), discount: Number(invoice.discount_amount || 0), discountMode: invoice.discount_mode || 'amount', shipping: Number(invoice.shipping_amount || 0), total: Number(invoice.total_amount || 0), currency: getSystemCurrency(),
      returnReason: invoice.return_reason || 'غير محدد', returnNote: invoice.return_note || undefined, returnedAt: invoice.returned_at || undefined,
    };
    soundEngine.playPrint();
    await printInvoicePDF(data, organization);
  };

  const undoReturn = async (invoice: ReturnInvoice) => {
    if (undoing) return;
    setUndoing(invoice.id);
    const { error } = await supabase.rpc('undo_return_invoice_atomic', { p_invoice_id: invoice.id });
    if (error) {
      soundEngine.playError();
      showToast(`تعذر استعادة الطلب: ${friendlyError(error)}`);
    }
    else { invalidateCache('returns'); invalidateCache('sales'); invalidateCache('dashboard'); soundEngine.playSave(); showToast('تمت استعادة الفاتورة كمباعة'); setInvoices(prev => prev.filter(row => row.id !== invoice.id)); }
    setUndoing(null);
  };

  const exportReturns = () => { soundEngine.playPrint(); void exportToExcel({ fileName: 'returns_report.xlsx', sheetName: 'الطلبات الراجعة', title: 'تقرير الطلبات الراجعة', columns: [{ header: 'الفاتورة', key: 'invoice' }, { header: 'العميل', key: 'customer' }, { header: 'السبب', key: 'reason' }, { header: 'المبلغ', key: 'total', numeric: true }, { header: 'وقت الإرجاع', key: 'returnedAt' }], rows: visibleInvoices.map(invoice => ({ invoice: invoice.invoice_number || invoice.id.slice(0, 8), customer: invoice.customer_name || 'عميل نقدي', reason: invoice.return_reason || 'غير محدد', total: Number(invoice.total_amount || 0), returnedAt: invoice.returned_at || invoice.created_at })), summaryRow: { invoice: 'الإجمالي', customer: '', reason: '', total: totalReturned, returnedAt: '' } }); };

  const printReport = async () => {
    await printReportPDF({
      title: 'تقرير الطلبات الراجعة', period: periodSelection.mode === 'all' ? 'كل الفترات' : 'الفترة المحددة', organization,
      summary: [['عدد الطلبات الراجعة', invoices.length], ['إجمالي قيمة الراجع', money(totalReturned)], ['نسبة الراجع', `${returnRate.toFixed(1)}%`], ['أكثر سبب تكراراً', topReason]].map(([label, value]) => ({ label: String(label), value: String(value) })),
      columns: [{ label: 'الفاتورة', key: 'invoice' }, { label: 'العميل', key: 'customer' }, { label: 'السبب', key: 'reason' }, { label: 'المبلغ', key: 'total', align: 'left' }],
      rows: visibleInvoices.map(invoice => ({ invoice: invoice.invoice_number || invoice.id.slice(0, 8), customer: invoice.customer_name || '-', reason: invoice.return_reason || 'غير محدد', total: money(Number(invoice.total_amount || 0)) })),
      totalLabel: 'إجمالي قيمة الراجع', totalValue: money(totalReturned),
    });
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 sm:p-8">
    <div className="flex flex-wrap items-start justify-between gap-4"><div className="flex items-center gap-3"><Icon3D icon={RotateCcw} tone="rose" size="lg" /><div><h1 className="text-2xl font-bold">الطلبات الراجعة</h1><p className="mt-1 text-sm text-slate-400">تابع الطلبات التي لم يستلمها الزبون أو تم إرجاعها.</p></div></div><div className="flex flex-wrap gap-2"><Button variant="outline" onClick={exportReturns}>تصدير Excel</Button><Button variant="outline" onClick={() => void printReport()}><FileText className="ml-2 h-4 w-4" /> طباعة تقرير الراجع PDF</Button></div></div>
    <PeriodNavigator value={periodSelection} onChange={setPeriodSelection} />
    <div className="flex flex-wrap items-center gap-3"><div className="relative min-w-64 flex-1"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={searchTerm} onChange={event => setSearchTerm(event.target.value)} placeholder="بحث بالاسم أو الهاتف أو رقم الفاتورة" className="bg-[#141417] pr-10" /></div><div className="flex rounded-xl border border-white/[0.07] bg-[#141417] p-1">{([['all', 'الكل'], ['online', 'أونلاين'], ['in_store', 'زيارة للمحل']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setCustomerFilter(value)} className={`rounded-lg px-3 py-2 text-sm font-semibold ${customerFilter === value ? 'bg-orange-500 text-white' : 'text-slate-300 hover:bg-orange-500/15'}`}>{label}</button>)}</div></div>
    <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"><SummaryCard title="عدد الطلبات الراجعة" value={invoices.length.toLocaleString('en-US')} note="في الفترة المحددة" icon={RotateCcw} tone="rose" /><SummaryCard title="إجمالي قيمة الراجع" value={money(totalReturned)} note="قيمة الفواتير الراجعة" icon={PackageX} tone="amber" /><SummaryCard title="نسبة الراجع" value={`${returnRate.toFixed(1)}%`} note="من إجمالي فواتير الفترة" icon={FileText} tone="violet" /><SummaryCard title="أكثر سبب تكراراً" value={topReason} note="السبب الأكثر ظهوراً" icon={PackageCheck} tone="blue" /></section>
    <Card className="overflow-hidden border border-white/[0.07] bg-[#141417] shadow-xl"><CardContent className="p-0">{loading ? <TableSkeleton columns={7} /> : !visibleInvoices.length ? <EmptyState title="ممتاز! لا توجد طلبات راجعة في هذه الفترة" description="ستظهر الطلبات الراجعة هنا عند تسجيلها." icon={PackageCheck} /> : <div className="overflow-x-auto"><table className="min-w-[1080px] w-full text-sm"><thead><tr className="border-b border-white/[0.07] bg-[#18181B] text-right text-slate-400"><th className="px-4 py-3">الفاتورة / وقت الإرجاع</th><th className="px-4 py-3">الزبون</th><th className="px-4 py-3">المنتجات</th><th className="px-4 py-3">السبب</th><th className="px-4 py-3">حالة المخزون</th><th className="px-4 py-3">المبلغ</th><th className="px-4 py-3">إجراءات</th></tr></thead><tbody>{visibleInvoices.map(invoice => <tr key={invoice.id} className="border-b border-white/[0.07] align-top"><td className="px-4 py-4 font-semibold">{invoice.invoice_number || invoice.id.slice(0, 8)}<span className="mt-1 block text-xs font-normal text-slate-400">{formatBaghdadDateTime(invoice.returned_at || invoice.created_at).date} · {formatBaghdadDateTime(invoice.returned_at || invoice.created_at).time}</span></td><td className="px-4 py-4"><strong>{invoice.customer_name || 'عميل نقدي'}</strong><span className="mt-1 block text-xs text-slate-400">{invoice.customer_phone || '—'} · {customerTypeLabel(invoice.customer_type)}</span></td><td className="max-w-64 px-4 py-4"><div className="flex flex-wrap gap-1">{invoice.items?.length ? invoice.items.map((item, index) => <Badge key={`${item.name}-${index}`} variant="secondary" className="text-xs">{item.name} ×{qtyLabel(item.quantity, item.weight)}</Badge>) : <span className="text-xs text-slate-400">مبيعات عامة</span>}</div></td><td className="px-4 py-4"><Badge className="border border-rose-500/30 bg-rose-500/15 text-rose-300">{invoice.return_reason || 'غير محدد'}</Badge>{invoice.return_note && <p className="mt-2 max-w-40 text-xs text-slate-400">{invoice.return_note}</p>}</td><td className="px-4 py-4">{invoice.stock_restored ? <Badge className="bg-emerald-500/15 text-emerald-300"><PackageCheck className="ml-1 h-3 w-3" /> أُعيد للمخزن</Badge> : <Badge className="bg-[#18181B] text-slate-300"><PackageX className="ml-1 h-3 w-3" /> لم يُعد</Badge>}</td><td className="px-4 py-4 font-bold text-rose-300">{money(Number(invoice.total_amount || 0))}</td><td className="px-4 py-4"><div className="flex flex-wrap gap-1"><Button size="sm" variant="outline" disabled={undoing === invoice.id} onClick={() => void undoReturn(invoice)} title="استعادة كمباع" className="gap-1 text-emerald-300"><Undo2 className="h-4 w-4" /> استعادة</Button><Button size="sm" variant="outline" onClick={async () => { const lines = await loadLines(invoice); shareInvoiceViaWhatsApp({ invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at, customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || undefined, customerType: invoice.customer_type || 'in_store', paymentMethod: invoice.payment_method, paymentType: isDebtSale(invoice) ? 'credit' : 'cash', payments: invoice.payments || undefined, lines, subtotal: Number(invoice.subtotal_amount ?? invoice.total_amount ?? 0), discount: Number(invoice.discount_amount || 0), discountMode: invoice.discount_mode || 'amount', shipping: Number(invoice.shipping_amount || 0), total: Number(invoice.total_amount || 0), currency: getSystemCurrency() }, organization); }} className="gap-1 text-emerald-300"><MessageCircle className="h-4 w-4" /> واتساب</Button><Button size="sm" variant="outline" onClick={() => void printInvoice(invoice)} title="طباعة PDF" className="gap-1 text-slate-300"><Printer className="h-4 w-4" /> PDF</Button></div></td></tr>)}</tbody></table></div>}</CardContent></Card>
  </div>;
}

function SummaryCard({ title, value, note, icon, tone }: { title: string; value: string; note: string; icon: any; tone: 'rose' | 'amber' | 'violet' | 'blue' }) {
  return <Card className="card-3d border border-white/[0.07] bg-[#141417] shadow-lg"><CardContent className="flex items-start justify-between gap-3 p-4"><div className="min-w-0"><p className="text-sm text-slate-400">{title}</p><p className="mt-2 truncate text-xl font-bold text-slate-100">{value}</p><p className="mt-1 truncate text-xs text-slate-400">{note}</p></div><Icon3D icon={icon} tone={tone} /></CardContent></Card>;
}
