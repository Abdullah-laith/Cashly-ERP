'use client';

import { friendlyError } from '@/lib/friendly-error';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Plus, Printer, Search, Trash2, WalletCards } from 'lucide-react';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { useToast } from '@/components/ui/toast-provider';
import { useOrganization } from '@/components/organization-provider';
import { logTransaction } from '@/lib/ledger';
import { isMonthKey, MONTH_SELECTION_STORAGE_KEY, monthKeyFromDate, monthKeyToDate } from '@/lib/month-selection';

type Voucher = {
  id: string;
  type: 'expense' | 'receipt';
  amount: number;
  description?: string | null;
  category?: string | null;
  payment_method?: string | null;
  transaction_date?: string | null;
  created_at: string;
};

type Expense = { id: string; title: string; amount: number; created_at: string };
type RecordItem = Voucher & { source: 'voucher' | 'expense' };
type ViewFilter = 'all' | 'expense' | 'receipt';

const monthLabel = (date: Date) => new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric' }).format(date);
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
const numberLabel = (value: number) => new Intl.NumberFormat('en-US').format(value);
const shortId = (id: string) => `#VCH-${id.replaceAll('-', '').slice(0, 6).toUpperCase()}`;

export default function AccountsPage() {
  useCurrencySubscription();
  const { showToast } = useToast();
  const { organizationId } = useOrganization();
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [selectedMonth, setSelectedMonth] = useState(() => new Date());
  const [monthMode, setMonthMode] = useState<'month' | 'all'>('month');

  useEffect(() => {
    const savedMonth = window.localStorage.getItem(MONTH_SELECTION_STORAGE_KEY);
    if (isMonthKey(savedMonth)) setSelectedMonth(monthKeyToDate(savedMonth));
  }, []);

  useEffect(() => {
    if (monthMode === 'month') window.localStorage.setItem(MONTH_SELECTION_STORAGE_KEY, monthKeyFromDate(selectedMonth));
  }, [monthMode, selectedMonth]);

  useEffect(() => {
    setNewExpense(current => ({ ...current, date: `${selectedMonth.getFullYear()}-${String(selectedMonth.getMonth() + 1).padStart(2, '0')}-01` }));
  }, [selectedMonth]);

  const [viewFilter, setViewFilter] = useState<ViewFilter>('all');
  const [search, setSearch] = useState('');
  const initialExpenseDate = () => `${selectedMonth.getFullYear()}-${String(selectedMonth.getMonth() + 1).padStart(2, '0')}-01`;
  const [newExpense, setNewExpense] = useState({ title: '', amount: '', date: initialExpenseDate() });

  const loadData = useCallback(async () => {
    let voucherQuery = supabase.from('vouchers').select('*').order('created_at', { ascending: false });
    let expenseQuery = supabase.from('expenses').select('id,title,amount,created_at').order('created_at', { ascending: false });
    if (organizationId) {
      voucherQuery = voucherQuery.eq('organization_id', organizationId);
      expenseQuery = expenseQuery.eq('organization_id', organizationId);
    }
    const [{ data: voucherData, error: voucherError }, { data: expenseData, error: expenseError }] = await Promise.all([voucherQuery, expenseQuery]);
    if (voucherError) showToast(`تعذر تحميل السندات: ${voucherError.message}`);
    if (expenseError) showToast(`تعذر تحميل المصروفات: ${expenseError.message}`);
    setVouchers((voucherData || []) as Voucher[]);
    setExpenses((expenseData || []) as Expense[]);
  }, [organizationId, showToast]);

  useEffect(() => { void loadData(); }, [loadData]);

  const records = useMemo<RecordItem[]>(() => [
    ...vouchers.map(item => ({ ...item, amount: Number(item.amount), source: 'voucher' as const })),
    ...expenses.map(item => ({
      id: item.id,
      type: 'expense' as const,
      amount: Number(item.amount),
      description: item.title,
      category: 'مصروف تشغيلي',
      payment_method: 'نقدي',
      transaction_date: item.created_at,
      created_at: item.created_at,
      source: 'expense' as const,
    })),
  ], [expenses, vouchers]);

  const filteredRecords = useMemo(() => records.filter(item => {
    const date = new Date(item.transaction_date || item.created_at);
    const inMonth = monthMode === 'all' || (date.getFullYear() === selectedMonth.getFullYear() && date.getMonth() === selectedMonth.getMonth());
    const typeMatches = viewFilter === 'all' || item.type === viewFilter;
    const haystack = `${item.id} ${item.description || ''} ${item.category || ''} ${item.payment_method || ''}`.toLowerCase();
    return inMonth && typeMatches && haystack.includes(search.trim().toLowerCase());
  }).sort((a, b) => new Date(b.transaction_date || b.created_at).getTime() - new Date(a.transaction_date || a.created_at).getTime()), [monthMode, records, search, selectedMonth, viewFilter]);

  const receipts = filteredRecords.filter(item => item.type === 'receipt');
  const payments = filteredRecords.filter(item => item.type === 'expense');
  const receiptTotal = receipts.reduce((sum, item) => sum + item.amount, 0);
  const paymentTotal = payments.reduce((sum, item) => sum + item.amount, 0);
  const netTotal = receiptTotal - paymentTotal;
  const total = receiptTotal + paymentTotal;

  const moveMonth = (offset: number) => setSelectedMonth(current => { const nextMonth = new Date(current.getFullYear(), current.getMonth() + offset, 1); setNewExpense(expense => ({ ...expense, date: `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01` })); return nextMonth; });
  const resetMonth = () => { const today = new Date(); setSelectedMonth(today); setMonthMode('month'); };
  const chooseMonth = (value: string) => { if (!isMonthKey(value)) return; const nextMonth = monthKeyToDate(value); setSelectedMonth(nextMonth); setMonthMode('month'); setNewExpense(current => ({ ...current, date: `${value}-01` })); };
  const deleteRecord = async (item: RecordItem) => {
    if (!window.confirm('هل أنت متأكد من حذف هذا السجل؟')) return;
    const table = item.source === 'expense' ? 'expenses' : 'vouchers';
    const { error } = await supabase.from(table).delete().eq('id', item.id);
    if (error) showToast(`تعذر حذف السجل: ${friendlyError(error)}`);
    else { showToast('تم حذف السجل'); void loadData(); }
  };

  const addExpense = async () => {
    const amount = Number(newExpense.amount);
    if (!newExpense.title.trim() || !amount) return showToast('يرجى إدخال بيان ومبلغ صحيح');
    const payload: Record<string, unknown> = { title: newExpense.title.trim(), amount, created_at: `${newExpense.date}T00:00:00+03:00` };
    if (organizationId) payload.organization_id = organizationId;
    const { data, error } = await supabase.from('expenses').insert(payload).select().single();
    if (error || !data) return showToast(`تعذر حفظ المصروف: ${friendlyError(error, 'خطأ غير معروف')}`);
    await logTransaction('EXPENSE', data.id, amount, `مصروف: ${newExpense.title.trim()}`);
    setNewExpense({ title: '', amount: '', date: initialExpenseDate() });
    showToast('تم تسجيل المصروف بنجاح');
    void loadData();
  };

  return (
    <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 md:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-1 text-sm font-bold text-orange-400">المالية والحسابات</p>
          <h1 className="text-3xl font-bold text-slate-100">سندات القبض والصرف</h1>
          <p className="mt-2 text-sm text-slate-400">تابع حركة الصندوق والمصروفات بوضوح حسب الشهر والتصنيف.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/dashboard/finance/vouchers/new?type=expense" className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-bold text-white transition hover:bg-orange-500"><Plus className="h-4 w-4" /> سند صرف</Link>
          <Link href="/dashboard/finance/vouchers/new?type=receipt" className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-bold text-white transition hover:bg-emerald-500"><Plus className="h-4 w-4" /> سند قبض</Link>
        </div>
      </header>

      <section className="rounded-2xl border border-white/[0.07] bg-[#141417] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => moveMonth(-1)} className="inline-flex items-center gap-1 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-[#1C1C20]"><ChevronRight className="h-4 w-4" /> الشهر السابق</button>
          <div className="flex items-center gap-2 text-lg font-bold text-slate-100"><CalendarDays className="h-5 w-5 text-orange-400" />{monthMode === 'all' ? 'كل الحركات' : monthLabel(selectedMonth)}</div>
          <label className="sr-only" htmlFor="accounts-month-picker">اختيار الشهر</label><input id="accounts-month-picker" type="month" value={`${selectedMonth.getFullYear()}-${String(selectedMonth.getMonth() + 1).padStart(2, '0')}`} onChange={event => chooseMonth(event.target.value)} className="rounded-lg border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm text-slate-200" aria-label="اختيار الشهر" />
          <button type="button" onClick={() => moveMonth(1)} className="inline-flex items-center gap-1 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-semibold text-slate-200 hover:bg-[#1C1C20]">الشهر التالي <ChevronLeft className="h-4 w-4" /></button>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 border-t border-white/[0.07] pt-3">
          <button type="button" onClick={resetMonth} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${monthMode === 'month' && selectedMonth.toDateString() === new Date().toDateString() ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300 hover:bg-[#1C1C20]'}`}>هذا الشهر</button>
          <button type="button" onClick={() => { setSelectedMonth(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)); setMonthMode('month'); }} className="rounded-lg bg-[#18181B] px-3 py-1.5 text-sm font-semibold text-slate-300 hover:bg-[#1C1C20]">الشهر السابق</button>
          <button type="button" onClick={() => setMonthMode('all')} className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${monthMode === 'all' ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300 hover:bg-[#1C1C20]'}`}>الكل</button>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-emerald-500/25 bg-[#141417] p-5"><p className="text-sm text-slate-400">إجمالي المقبوضات</p><p className="mt-2 text-2xl font-bold text-emerald-400">+{numberLabel(receiptTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{receipts.length} سند قبض</p></div>
        <div className="rounded-2xl border border-rose-500/25 bg-[#141417] p-5"><p className="text-sm text-slate-400">إجمالي المصروفات والمدفوعات</p><p className="mt-2 text-2xl font-bold text-rose-400">-{numberLabel(paymentTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{payments.length} سجل صرف</p></div>
        <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><p className="text-sm text-slate-400">صافي الحركة</p><p className={`mt-2 text-2xl font-bold ${netTotal >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{netTotal >= 0 ? '+' : '-'}{numberLabel(Math.abs(netTotal))} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">إجمالي الحركة {numberLabel(total)} {currencySymbol()}</p></div>
      </section>

      <section className="rounded-2xl border border-white/[0.07] bg-[#141417] p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap gap-2">
            {([['all', 'الكل'], ['expense', 'سندات الصرف / المصروفات'], ['receipt', 'سندات القبض']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setViewFilter(value)} className={`rounded-lg px-3 py-2 text-sm font-semibold ${viewFilter === value ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300 hover:bg-[#1C1C20]'}`}>{label}</button>)}
          </div>
          <div className="relative w-full lg:max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث بالبيان أو التصنيف أو رقم السند" className="border-white/[0.07] bg-[#18181B] pr-10 text-slate-100" /></div>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]">
        <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-right text-sm"><thead className="bg-[#18181B] text-xs text-slate-300"><tr className="border-b border-white/[0.07]"><th className="px-4 py-3">رقم السند</th><th className="px-4 py-3">النوع</th><th className="px-4 py-3">التاريخ</th><th className="px-4 py-3">التصنيف / البيان</th><th className="px-4 py-3">طريقة الدفع</th><th className="px-4 py-3">المبلغ</th><th className="px-4 py-3">الإجراءات</th></tr></thead>
          <tbody>{filteredRecords.map(item => <tr key={`${item.source}-${item.id}`} className="border-b border-white/[0.07] text-slate-200 hover:bg-[#1C1C20]"><td className="px-4 py-3 font-mono text-xs text-slate-300">{shortId(item.id)}</td><td className="px-4 py-3"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${item.type === 'receipt' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>{item.type === 'receipt' ? 'قبض' : 'صرف'}</span></td><td className="px-4 py-3 text-slate-300">{dateLabel(item.transaction_date || item.created_at)}</td><td className="px-4 py-3"><span className="font-semibold text-slate-100">{item.category || 'عام'}</span><span className="mt-1 block text-xs text-slate-400">{item.description || 'بدون بيان'}</span></td><td className="px-4 py-3"><span className="rounded-lg bg-[#18181B] px-2 py-1 text-xs text-slate-300">{item.payment_method || 'نقدي'}</span></td><td className={`px-4 py-3 font-bold ${item.type === 'receipt' ? 'text-emerald-400' : 'text-rose-400'}`}>{item.type === 'receipt' ? '+' : '-'}{numberLabel(item.amount)} {currencySymbol()}</td><td className="px-4 py-3"><div className="flex gap-1"><button type="button" title="طباعة" onClick={() => window.print()} className="rounded-lg p-2 text-slate-300 hover:bg-[#18181B] hover:text-white"><Printer className="h-4 w-4" /></button><button type="button" title="حذف" onClick={() => void deleteRecord(item)} className="rounded-lg p-2 text-rose-400 hover:bg-rose-500/10"><Trash2 className="h-4 w-4" /></button></div></td></tr>)}</tbody>
          {filteredRecords.length > 0 && <tfoot><tr className="bg-[#18181B] font-bold text-slate-100"><td colSpan={5} className="px-4 py-3">إجمالي السجلات الظاهرة</td><td className="px-4 py-3">{numberLabel(total)} {currencySymbol()}</td><td /></tr></tfoot>}
        </table></div>
        {filteredRecords.length === 0 && <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center"><FileText className="h-10 w-10 text-slate-400" /><h2 className="text-lg font-bold text-slate-100">لا توجد حركات مطابقة</h2><p className="text-sm text-slate-400">جرّب تغيير الشهر أو الفلتر أو كلمة البحث.</p></div>}
      </section>

      <section className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><div className="mb-4 flex items-center gap-2"><WalletCards className="h-5 w-5 text-orange-400" /><h2 className="text-lg font-bold text-slate-100">تسجيل مصروف سريع</h2></div><div className="grid gap-3 md:grid-cols-[1fr_1fr_11rem_auto]"><Input value={newExpense.title} onChange={event => setNewExpense({ ...newExpense, title: event.target.value })} placeholder="البيان / التصنيف" className="border-white/[0.07] bg-[#18181B] text-slate-100" /><CurrencyInput value={newExpense.amount} onValueChange={value => setNewExpense({ ...newExpense, amount: value })} placeholder={`المبلغ (${currencySymbol()})`} /><Input type="date" value={newExpense.date} onChange={event => setNewExpense({ ...newExpense, date: event.target.value })} className="border-white/[0.07] bg-[#18181B] text-slate-100" /><Button onClick={() => void addExpense()} className="bg-[#F97316] font-bold text-white hover:bg-orange-500"><Plus className="h-4 w-4" /> تسجيل المصروف</Button></div></section>
    </div>
  );
}
