'use client';

import { useEffect, useMemo, useState } from 'react';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { supabase } from '@/lib/supabase';
import { useOrganization } from '@/components/organization-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ClipboardCheck, Printer, RefreshCw, Wallet, TrendingDown, TrendingUp, Landmark } from 'lucide-react';
import { printReportPDF } from '@/lib/print-engine';
import { friendlyError } from '@/lib/friendly-error';
import { useToast } from '@/components/ui/toast-provider';

type ClosingReport = { id: string; created_at: string; employee_name: string; expected_balance: number; actual_balance: number; difference: number; notes?: string | null };
type Report = { openingBalance: number; cashSales: number; creditSales: number; electronicSales: number; debtPayments: number; returns: number; expenses: number };
const emptyReport: Report = { openingBalance: 0, cashSales: 0, creditSales: 0, electronicSales: 0, debtPayments: 0, returns: 0, expenses: 0 };
const numberValue = (value: string) => Number(value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،]/g, '')) || 0;

export default function CashClosingPage() {
  useCurrencySubscription();
  const { organization, organizationId } = useOrganization();
  const { toast } = useToast();
  const [report, setReport] = useState<Report>(emptyReport);
  const [actual, setActual] = useState('');
  const [notes, setNotes] = useState('');
  const [history, setHistory] = useState<ClosingReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const symbol = currencySymbol();
  const money = (value: number) => `${Math.round(value).toLocaleString('en-US')} ${symbol}`;
  const expected = report.openingBalance + report.cashSales + report.debtPayments - report.returns - report.expenses;
  const actualValue = numberValue(actual);
  const difference = actualValue - expected;
  const differenceLabel = actual === '' ? 'بانتظار الجرد' : difference === 0 ? 'مطابق 100%' : difference > 0 ? 'زيادة في الصندوق' : 'عجز في الصندوق';
  const differenceClass = actual === '' ? 'border-white/[0.07] bg-[#18181B] text-slate-300' : difference === 0 ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300' : difference > 0 ? 'border-blue-200 bg-[#18181B]0/15 text-slate-300' : 'border-rose-500/40 bg-rose-500/15 text-rose-300';

  const loadData = async () => {
    setLoading(true);
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const iso = start.toISOString();
    const [invoicesResult, returnsResult, vouchersResult, expensesResult, historyResult] = await Promise.all([
      supabase.from('invoices').select('total_amount, payment_type, payment_method, status, treasury_id').is('deleted_at', null).gte('created_at', iso),
      supabase.from('invoices').select('total_amount, payment_type, payment_method').is('deleted_at', null).eq('status', 'returned').gte('returned_at', iso),
      supabase.from('vouchers').select('amount, type, payment_method, transaction_date').gte('created_at', iso),
      supabase.from('expenses').select('amount').gte('created_at', iso),
      supabase.from('cash_closings').select('id, created_at, employee_name, expected_balance, actual_balance, difference, notes').order('created_at', { ascending: false }).limit(20),
    ]);
    const invoices = invoicesResult.data || [];
    const active = invoices.filter(invoice => invoice.status !== 'returned');
    // Drawer cash only: Ki Card / Zain Cash / balance are paid with payment_type 'cash' but never enter the drawer.
    const inDrawer = (invoice: { payment_type: string | null; payment_method?: string | null }) => invoice.payment_type === 'cash' && (!invoice.payment_method || invoice.payment_method === 'cash');
    // Cash taken today counts even if refunded later; the refund is subtracted once, on the day it is returned.
    const cashSales = invoices.filter(inDrawer).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
    const returned = (returnsResult.data || []).filter(inDrawer).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
    const creditSales = active.filter(invoice => invoice.payment_type === 'credit' || invoice.payment_type === 'آجل').reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
    const electronicSales = active.filter(invoice => (invoice.payment_type === 'cash' && !inDrawer(invoice)) || ['transfer', 'electronic', 'card', 'تحويل', 'بطاقة'].includes(String(invoice.payment_type))).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
    const vouchers = vouchersResult.data || [];
    const debtPayments = vouchers.filter(voucher => voucher.type === 'receipt' && voucher.payment_method !== 'بطاقة' && voucher.payment_method !== 'تحويل مصرفي').reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
    const voucherExpenses = vouchers.filter(voucher => voucher.type === 'expense').reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
    const expenses = (expensesResult.data || []).reduce((sum, expense) => sum + Number(expense.amount || 0), 0) + voucherExpenses;
    // Opening = cash counted at the last closing before today; treasuries.balance already includes today's receipts.
    const previousClosing = (historyResult.data || []).find(closing => new Date(closing.created_at) < start);
    setReport({ openingBalance: Number(previousClosing?.actual_balance || 0), cashSales, creditSales, electronicSales, debtPayments, returns: returned, expenses });
    setHistory((historyResult.data || []) as ClosingReport[]);
    setLoading(false);
  };
  useEffect(() => { void loadData(); }, [organizationId]);

  const cards = useMemo(() => [
    { label: 'الرصيد الافتتاحي', value: report.openingBalance, icon: Landmark, className: 'text-slate-300 bg-[#18181B]' },
    { label: 'المبيعات النقدية', value: report.cashSales, icon: Wallet, className: 'text-emerald-300 bg-emerald-500/15' },
    { label: 'تسديدات الديون النقدية', value: report.debtPayments, icon: TrendingUp, className: 'text-slate-300 bg-[#18181B]0/15' },
    { label: 'المرتجعات والمصروفات', value: report.returns + report.expenses, icon: TrendingDown, className: 'text-rose-300 bg-rose-500/15' },
  ], [report]);
  const printReport = () => void printReportPDF({ title: 'تقرير تقفيل الصندوق (Z-Report)', period: new Date().toLocaleDateString('ar-IQ'), organization, columns: [{ label: 'البند', key: 'label' }, { label: 'المبلغ', key: 'value', align: 'left' }], rows: [{ label: 'الرصيد الافتتاحي', value: money(report.openingBalance) }, { label: 'مبيعات نقدية', value: money(report.cashSales) }, { label: 'مبيعات آجلة / دين', value: money(report.creditSales) }, { label: 'تحويل إلكتروني', value: money(report.electronicSales) }, { label: 'تسديدات ديون نقدية', value: money(report.debtPayments) }, { label: 'مرتجعات نقدية', value: money(report.returns) }, { label: 'مصروفات تشغيلية', value: money(report.expenses) }], totalLabel: 'الرصيد المتوقع', totalValue: money(expected) });
  const confirmClosing = async () => {
    if (actual === '' || saving) return;
    setSaving(true);
    const employeeName = organization.business_name ? `${organization.business_name} / الكاشير` : 'الكاشير';
    const { data, error } = await supabase.from('cash_closings').insert({ organization_id: organizationId, employee_name: employeeName, expected_balance: expected, actual_balance: actualValue, difference, notes: notes.trim() || null }).select().single();
    if (error) toast.error(`تعذر حفظ التقفيل: ${friendlyError(error)}`);
    else if (data) setHistory(current => [data as ClosingReport, ...current]);
    setSaving(false);
    if (!error) { setActual(''); setNotes(''); }
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 md:p-8 print:bg-[#141417]">
    <div className="flex flex-wrap items-start justify-between gap-4 print:hidden"><div><p className="text-sm font-medium text-orange-300">المالية / الصندوق</p><h1 className="mt-1 text-3xl font-black">تقفيل الصندوق</h1><p className="mt-2 text-sm text-slate-400">راجع حركة اليوم، طابق النقد الفعلي، وأصدر تقرير Z-Report واضحاً.</p></div><Button variant="outline" onClick={() => void loadData()} disabled={loading}><RefreshCw className="ml-2 h-4 w-4" /> تحديث البيانات</Button></div>
    {loading ? <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-10 text-center text-slate-400">جاري تحميل حركة الصندوق...</div> : <>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">{cards.map(card => <Card key={card.label} className="border-white/[0.07] bg-[#141417] shadow-sm"><CardContent className="flex items-center justify-between p-5"><div><p className="text-sm text-slate-400">{card.label}</p><p className="mt-2 text-2xl font-black">{money(card.value)}</p></div><span className={`rounded-2xl p-3 ${card.className}`}><card.icon className="h-6 w-6" /></span></CardContent></Card>)}</div>
      <div className="grid gap-6 xl:grid-cols-[1.2fr_0.8fr]">
        <Card className="border-white/[0.07] bg-[#141417] shadow-sm"><CardHeader><CardTitle>ملخص الوردية / اليوم</CardTitle></CardHeader><CardContent className="space-y-3"><div className="grid gap-3 sm:grid-cols-3"><div className="rounded-xl bg-emerald-500/15 p-4"><p className="text-xs text-emerald-300">نقدي / كاش</p><p className="mt-1 font-bold text-emerald-300">{money(report.cashSales)}</p></div><div className="rounded-xl bg-orange-500/15 p-4"><p className="text-xs text-orange-300">آجل / دين</p><p className="mt-1 font-bold text-amber-800">{money(report.creditSales)}</p></div><div className="rounded-xl bg-orange-500/15 p-4"><p className="text-xs text-orange-300">تحويل إلكتروني</p><p className="mt-1 font-bold text-orange-200">{money(report.electronicSales)}</p></div></div><div className="divide-y divide-slate-100 rounded-xl border border-white/[0.07]"><div className="flex justify-between p-3"><span>المرتجعات النقدية</span><strong className="text-rose-300">- {money(report.returns)}</strong></div><div className="flex justify-between p-3"><span>المصروفات التشغيلية</span><strong className="text-rose-300">- {money(report.expenses)}</strong></div><div className="flex justify-between p-4 text-lg"><span className="font-bold">الرصيد المتوقع في الصندوق</span><strong className="text-emerald-300">{money(expected)}</strong></div></div></CardContent></Card>
        <Card className="border-orange-500/40 bg-[#141417] shadow-sm"><CardHeader><CardTitle className="flex items-center gap-2"><ClipboardCheck className="h-5 w-5 text-orange-500" /> الجرد والمطابقة الفعلية</CardTitle></CardHeader><CardContent className="space-y-4"><label className="block text-sm font-bold">المبلغ الفعلي المعدود في الصندوق<Input autoFocus type="number" min="0" value={actual} onChange={event => setActual(event.target.value)} className="mt-2 h-12 text-lg" placeholder="أدخل المبلغ بعد العد" /></label><div className={`rounded-xl border p-4 ${differenceClass}`}><div className="flex items-center justify-between"><span className="font-semibold">{differenceLabel}</span><strong className="text-xl">{actual === '' ? '—' : `${difference > 0 ? '+' : ''}${money(difference)}`}</strong></div></div><label className="block text-sm font-bold">ملاحظات الكاشير<textarea value={notes} onChange={event => setNotes(event.target.value)} className="mt-2 min-h-20 w-full rounded-xl border border-white/[0.07] p-3 font-normal" placeholder="سبب الفرق أو أي ملاحظة على الوردية..." /></label><div className="grid gap-2 sm:grid-cols-2 print:hidden"><Button onClick={() => void confirmClosing()} disabled={saving || actual === ''} className="bg-emerald-600 hover:bg-emerald-700">{saving ? 'جارٍ التأكيد...' : 'تأكيد وتقفيل الصندوق'}</Button><Button variant="outline" onClick={printReport}><Printer className="ml-2 h-4 w-4" /> طباعة تقرير التقفيل</Button></div></CardContent></Card>
      </div>
      <Card className="border-white/[0.07] bg-[#141417] shadow-sm"><CardHeader><CardTitle>سجل التقفيلات السابقة</CardTitle></CardHeader><CardContent><div className="overflow-x-auto"><table className="w-full min-w-[650px] text-right text-sm"><thead><tr className="border-b border-white/[0.07] text-slate-400"><th className="p-3">تاريخ التقفيل</th><th className="p-3">الموظف</th><th className="p-3">المتوقع</th><th className="p-3">الفعلي</th><th className="p-3">الفرق</th></tr></thead><tbody>{history.map(item => <tr key={item.id} className="border-b border-white/[0.07]"><td className="p-3">{new Date(item.created_at).toLocaleString('ar-IQ')}</td><td className="p-3">{item.employee_name}</td><td className="p-3">{money(item.expected_balance)}</td><td className="p-3">{money(item.actual_balance)}</td><td className={`p-3 font-bold ${item.difference === 0 ? 'text-emerald-300' : item.difference > 0 ? 'text-sky-300' : 'text-rose-300'}`}>{item.difference > 0 ? '+' : ''}{money(item.difference)}</td></tr>)}{history.length === 0 && <tr><td colSpan={5} className="p-8 text-center text-slate-400">لا توجد تقفيلات مسجلة بعد</td></tr>}</tbody></table></div></CardContent></Card>
    </>}
  </div>;
}
