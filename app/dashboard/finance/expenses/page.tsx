'use client';

import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Plus, Printer, Search, Trash2, X } from 'lucide-react';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { getVouchers } from '@/lib/finance';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { soundEngine } from '@/lib/sound-engine';
import { logAuditEvent } from '@/lib/audit';
import { friendlyError } from '@/lib/friendly-error';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useOrganization } from '@/components/organization-provider';

const PROMO_CATEGORY = 'ترويج وإعلانات';
const categories = ['إيجار', 'رواتب', 'كهرباء ومولدة', 'نقل وتوصيل', 'صيانة', PROMO_CATEGORY, 'مصاريف نثرية', 'مشتريات', 'أخرى'];
const paymentMethods = ['نقداً', 'بطاقة', 'تحويل مصرفي', 'آجل'];
const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const monthFormatter = new Intl.DateTimeFormat('ar-IQ', { month: 'long', year: 'numeric', timeZone: BAGHDAD_TIME_ZONE });
const arabicNumber = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،]/g, '').replace(/٫/g, '.');
const parseAmount = (value: string) => Number(arabicNumber(value)) || 0;

type VoucherForm = { type: 'expense' | 'receipt'; category: string; amount: string; date: string; paymentMethod: string; description: string };
type Voucher = { id: string; type: 'expense' | 'receipt'; amount: number | string; description?: string | null; category?: string | null; payment_method?: string | null; transaction_date?: string | null; created_at: string };
type PeriodMode = 'today' | 'month' | 'last_month' | 'custom' | 'all';
type ViewFilter = 'all' | 'expense' | 'receipt';

const initialForm = (type: 'expense' | 'receipt' = 'expense'): VoucherForm => ({ type, category: categories[0], amount: '', date: new Date().toISOString().slice(0, 10), paymentMethod: paymentMethods[0], description: '' });
const localDateKey = (date: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: BAGHDAD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};
const monthKey = (date: Date) => localDateKey(date).slice(0, 7);
const monthStart = (key: string) => new Date(`${key}-01T00:00:00+03:00`);
const shortVoucherId = (id: string) => `#VCH-${id.replaceAll('-', '').slice(0, 6).toUpperCase()}`;
const dateLabel = (value: string) => new Intl.DateTimeFormat('en-US', { timeZone: BAGHDAD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
const valueDateKey = (value: string) => /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : localDateKey(new Date(value));

export default function ExpensesPage() {
  useCurrencySubscription();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { organizationId } = useOrganization();
  const today = localDateKey(new Date());
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [parties, setParties] = useState<any[]>([]);
  const [partyType, setPartyType] = useState<'customer' | 'supplier'>('customer');
  const [partyId, setPartyId] = useState('');
  const [treasuryId, setTreasuryId] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<VoucherForm>(() => initialForm());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [periodMode, setPeriodMode] = useState<PeriodMode>('month');
  const [selectedMonth, setSelectedMonth] = useState(() => monthStart(monthKey(new Date())));
  const [customStart, setCustomStart] = useState(today);
  const [customEnd, setCustomEnd] = useState(today);
  const [viewFilter, setViewFilter] = useState<ViewFilter>('expense');
  const [search, setSearch] = useState('');

  const loadVouchers = useCallback(async () => {
    try {
      const [expenseRows, receiptRows, treasuryRows, customerRows, supplierRows] = await Promise.all([
        getVouchers('expense'), getVouchers('receipt'), supabase.from('treasuries').select('id, name').order('name'), supabase.from('customers').select('id, name').is('deleted_at', null).order('name'), supabase.from('suppliers').select('id, name').is('deleted_at', null).order('name'),
      ]);
      setVouchers([...expenseRows, ...receiptRows] as Voucher[]);
      setTreasuries(treasuryRows.data || []); setTreasuryId(current => current || treasuryRows.data?.[0]?.id || '');
      setParties((customerRows.data || []).map(item => ({ ...item, partyType: 'customer' })).concat((supplierRows.data || []).map(item => ({ ...item, partyType: 'supplier' }))));
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'تعذر تحميل السندات'); soundEngine.playError(); }
  }, []);

  useEffect(() => {
    void loadVouchers();
    const period = searchParams.get('period');
    const month = searchParams.get('month');
    if (period === 'today') setPeriodMode('today');
    else if (period === 'last_month') { setPeriodMode('last_month'); setSelectedMonth(monthStart(monthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1)))); }
    else if (period === 'custom') { setPeriodMode('custom'); setCustomStart(searchParams.get('from') || today); setCustomEnd(searchParams.get('to') || today); }
    else if (period === 'all') setPeriodMode('all');
    else if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) { setPeriodMode('month'); setSelectedMonth(monthStart(month)); }
    else setPeriodMode('month');
    const filter = searchParams.get('type');
    if (filter === 'expense' || filter === 'receipt') setViewFilter(filter);
    else if (filter === 'all') setViewFilter('all');
    if (searchParams.get('action') === 'new-receipt' || searchParams.get('action') === 'new-expense') { setForm(initialForm(searchParams.get('action') === 'new-receipt' ? 'receipt' : 'expense')); setShowForm(true); }
  }, [searchParams, today, loadVouchers]);

  const updateUrl = (mode: PeriodMode, month = selectedMonth, from = customStart, to = customEnd) => {
    const params = new URLSearchParams();
    if (mode === 'today') params.set('period', 'today');
    else if (mode === 'last_month') params.set('period', 'last_month');
    else if (mode === 'custom') { params.set('period', 'custom'); params.set('from', from); params.set('to', to); }
    else if (mode === 'all') params.set('period', 'all');
    else params.set('month', monthKey(month));
    router.replace(`/dashboard/finance/expenses?${params.toString()}`, { scroll: false });
  };
  const selectPeriod = (mode: PeriodMode) => { const nextMonth = mode === 'last_month' ? monthStart(monthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1))) : mode === 'month' ? monthStart(monthKey(new Date())) : selectedMonth; setPeriodMode(mode); setSelectedMonth(nextMonth); updateUrl(mode, nextMonth); };
  const moveMonth = (offset: number) => { const next = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + offset, 1); setSelectedMonth(next); setPeriodMode('month'); updateUrl('month', next); };

  const filteredVouchers = useMemo(() => vouchers.filter(voucher => {
    const date = valueDateKey(voucher.transaction_date || voucher.created_at);
    const month = monthKey(selectedMonth);
    const inPeriod = periodMode === 'all' || (periodMode === 'today' ? date === today : periodMode === 'custom' ? date >= customStart && date <= customEnd : date.slice(0, 7) === month);
    const typeMatches = viewFilter === 'all' || voucher.type === viewFilter;
    const query = `${voucher.id} ${voucher.category || ''} ${voucher.description || ''} ${voucher.payment_method || ''}`.toLowerCase();
    return inPeriod && typeMatches && query.includes(search.trim().toLowerCase());
  }).sort((a, b) => new Date(b.transaction_date || b.created_at).getTime() - new Date(a.transaction_date || a.created_at).getTime()), [customEnd, customStart, periodMode, search, selectedMonth, today, viewFilter, vouchers]);
  const receipts = filteredVouchers.filter(voucher => voucher.type === 'receipt');
  const expenses = filteredVouchers.filter(voucher => voucher.type === 'expense');
  const receiptTotal = receipts.reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const expenseTotal = expenses.reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0);
  const netTotal = receiptTotal - expenseTotal;
  const byCategory = Object.entries(expenses.reduce<Record<string, number>>((acc, voucher) => { const key = voucher.category || 'عام'; acc[key] = (acc[key] || 0) + Number(voucher.amount || 0); return acc; }, {})).sort((a, b) => b[1] - a[1]);
  const promoTotal = byCategory.find(([name]) => name === PROMO_CATEGORY)?.[1] || 0;
  const periodLabel = periodMode === 'today' ? 'اليوم' : periodMode === 'last_month' ? 'الشهر السابق' : periodMode === 'custom' ? `${customStart} — ${customEnd}` : periodMode === 'all' ? 'كل الفترات' : monthFormatter.format(selectedMonth);
  const numberLabel = (value: number) => amountFormatter.format(value);

  const saveVoucher = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (isSubmitting) return;
    const amount = parseAmount(form.amount); if (amount <= 0) { setError('أدخل مبلغاً صحيحاً أكبر من صفر'); soundEngine.playError(); return; }
    setIsSubmitting(true); setError('');
    const payload: Record<string, unknown> = { type: form.type, amount, description: form.description.trim() || form.category, category: form.category, payment_method: form.paymentMethod, transaction_date: form.date, treasury_id: treasuryId || null, account_id: partyId || null };
    if (organizationId) payload.organization_id = organizationId;
    try {
      const { data, error: saveError } = await supabase.from('vouchers').insert(payload).select().single();
      if (saveError) throw saveError;
      await logAuditEvent({ action: 'create_voucher', entityType: 'voucher', entityId: data?.id, details: { type: form.type, category: form.category, amount, payment_method: form.paymentMethod } });
      invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard'); soundEngine.playSave();
      setVouchers(current => [data as Voucher, ...current]); setForm(initialForm()); setPartyId(''); setShowForm(false);
    } catch (saveError) { console.error('voucher save failed', saveError); setError(friendlyError(saveError, 'تعذر حفظ السند')); soundEngine.playError(); } finally { setIsSubmitting(false); }
  };
  const deleteVoucher = async (voucher: Voucher) => {
    if (!window.confirm('هل أنت متأكد من حذف هذا السند؟')) return;
    const { error: deleteError } = await supabase.from('vouchers').delete().eq('id', voucher.id);
    if (deleteError) { setError(`تعذر حذف السند: ${deleteError.message}`); soundEngine.playError(); return; }
    setVouchers(current => current.filter(item => item.id !== voucher.id)); invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard');
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 md:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-1 text-sm font-bold text-orange-400">المالية والحسابات</p><h1 className="text-3xl font-bold">سندات القبض والصرف</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">لتسجيل دفعات تسديد الديون الواردة من العملاء أو المدفوعات الصادرة للموردين بدون فاتورة.</p></div><div className="flex flex-wrap gap-2"><Button type="button" onClick={() => { setError(''); setForm(initialForm('receipt')); setShowForm(true); }} className="bg-emerald-600 text-white hover:bg-emerald-500"><Plus className="ml-2 h-4 w-4" /> سند قبض</Button><Button type="button" onClick={() => { setError(''); setForm(initialForm('expense')); setShowForm(true); }} className="bg-orange-500 text-white hover:bg-orange-400"><Plus className="ml-2 h-4 w-4" /> سند صرف</Button></div></header>
    {error && !showForm && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    <section className="space-y-4 rounded-2xl border border-white/[0.07] bg-[#141417] p-4" aria-label="فلترة السندات حسب الفترة"><div className="flex flex-wrap items-center gap-2"><CalendarDays className="h-5 w-5 text-orange-400" /><span className="font-bold">الفترة: {periodLabel}</span></div><div className="flex flex-wrap gap-2">{([['today', 'اليوم'], ['month', 'هذا الشهر'], ['last_month', 'الشهر السابق'], ['custom', 'فترة مخصصة'], ['all', 'الكل']] as const).map(([mode, label]) => <button key={mode} type="button" onClick={() => selectPeriod(mode)} className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${periodMode === mode ? 'bg-orange-500 text-white shadow-[0_8px_24px_rgba(249,115,22,0.2)]' : 'bg-[#18181B] text-slate-300 hover:bg-orange-500/15 hover:text-orange-200'}`}>{label}</button>)}</div>{periodMode === 'custom' && <div className="flex flex-wrap items-end gap-3 border-t border-white/[0.07] pt-3"><label className="grid gap-1 text-xs font-semibold text-slate-300">من<input type="date" value={customStart} max={customEnd} onChange={event => { setCustomStart(event.target.value); updateUrl('custom', selectedMonth, event.target.value, customEnd); }} className="h-10 rounded-lg border border-white/[0.07] bg-[#18181B] px-3 text-sm text-slate-100" /></label><label className="grid gap-1 text-xs font-semibold text-slate-300">إلى<input type="date" value={customEnd} min={customStart} onChange={event => { setCustomEnd(event.target.value); updateUrl('custom', selectedMonth, customStart, event.target.value); }} className="h-10 rounded-lg border border-white/[0.07] bg-[#18181B] px-3 text-sm text-slate-100" /></label></div>}{periodMode !== 'today' && periodMode !== 'custom' && periodMode !== 'all' && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.07] pt-3"><button type="button" onClick={() => moveMonth(-1)} className="inline-flex items-center gap-1 rounded-lg border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-semibold text-slate-300 hover:border-orange-400 hover:text-orange-200"><ChevronRight className="h-4 w-4" /> الشهر السابق</button><label className="relative cursor-pointer rounded-lg border border-white/[0.07] bg-[#18181B] px-4 py-2 text-sm font-bold text-slate-200 hover:border-orange-400"><span>{monthFormatter.format(selectedMonth)}</span><input type="month" value={monthKey(selectedMonth)} onChange={event => { const next = monthStart(event.target.value); setSelectedMonth(next); setPeriodMode('month'); updateUrl('month', next); }} className="absolute inset-0 cursor-pointer opacity-0" aria-label="اختيار شهر" /></label><button type="button" onClick={() => moveMonth(1)} className="inline-flex items-center gap-1 rounded-lg border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-semibold text-slate-300 hover:border-orange-400 hover:text-orange-200">الشهر التالي <ChevronLeft className="h-4 w-4" /></button></div>}</section>
    <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الفترة"><div className="rounded-2xl border border-emerald-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">إجمالي المقبوضات</p><p className="mt-2 text-2xl font-bold tabular-nums text-emerald-400">+{numberLabel(receiptTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{receipts.length.toLocaleString('en-US')} سند قبض</p></div><div className="rounded-2xl border border-rose-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">إجمالي المصروفات والمدفوعات</p><p className="mt-2 text-2xl font-bold tabular-nums text-rose-400">-{numberLabel(expenseTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{expenses.length.toLocaleString('en-US')} سند صرف</p></div><div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">صافي الحركة</p><p className={`mt-2 text-2xl font-bold tabular-nums ${netTotal >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{netTotal >= 0 ? '+' : '-'}{numberLabel(Math.abs(netTotal))} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{filteredVouchers.length.toLocaleString('en-US')} حركة ظاهرة</p></div></section>
    <section className="grid gap-4 md:grid-cols-3" aria-label="المصاريف حسب التصنيف"><div className="rounded-2xl border border-orange-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">{PROMO_CATEGORY} · {periodLabel}</p><p className="mt-2 text-2xl font-bold tabular-nums text-orange-300">{numberLabel(promoTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{expenseTotal > 0 ? `${Math.round(promoTotal / expenseTotal * 100)}% من إجمالي المصاريف` : 'لا مصاريف في هذه الفترة'}</p></div><div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5 md:col-span-2"><p className="mb-3 text-sm text-slate-400">تفصيل المصاريف حسب التصنيف</p>{byCategory.length === 0 ? <p className="text-sm text-slate-500">لا توجد مصاريف في هذه الفترة</p> : <ul className="space-y-2">{byCategory.map(([name, total]) => <li key={name} className="grid grid-cols-[8rem_1fr_auto] items-center gap-3 text-sm"><span className={`truncate ${name === PROMO_CATEGORY ? 'font-semibold text-orange-300' : 'text-slate-300'}`}>{name}</span><span className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]"><span className="block h-full rounded-full bg-orange-500/80" style={{ width: `${Math.max(2, Math.round(total / (expenseTotal || 1) * 100))}%` }} /></span><span className="tabular-nums text-slate-200">{numberLabel(total)} {currencySymbol()}</span></li>)}</ul>}</div></section>
    <section className="rounded-2xl border border-white/[0.07] bg-[#141417] p-4"><div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"><div className="flex flex-wrap gap-2">{([['all', 'الكل'], ['expense', 'سندات الصرف'], ['receipt', 'سندات القبض']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setViewFilter(value)} className={`rounded-lg px-3 py-2 text-sm font-semibold ${viewFilter === value ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300 hover:bg-orange-500/15 hover:text-orange-200'}`}>{label}</button>)}</div><div className="relative w-full lg:max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="بحث بالبيان أو رقم السند" className="border-white/[0.07] bg-[#18181B] pr-10 text-slate-100 placeholder:text-slate-500" /></div></div></section>
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]"><div className="overflow-x-auto"><table className="w-full min-w-[980px] table-fixed text-right text-sm"><thead className="bg-[#18181B] text-xs text-slate-300"><tr className="border-b border-white/[0.07]"><th className="w-[15%] px-4 py-3 text-right">رقم السند</th><th className="w-[10%] px-4 py-3 text-right">النوع</th><th className="w-[14%] px-4 py-3 text-right">التاريخ</th><th className="w-[24%] px-4 py-3 text-right">التصنيف / البيان</th><th className="w-[15%] px-4 py-3 text-right">طريقة الدفع</th><th className="w-[14%] px-4 py-3 text-right">المبلغ</th><th className="w-[8%] px-4 py-3 text-right">الإجراءات</th></tr></thead><tbody>{filteredVouchers.map(voucher => <tr key={voucher.id} className="border-b border-white/[0.07] text-slate-200 transition hover:bg-[#1C1C20]"><td className="px-4 py-3 text-right font-mono text-xs text-slate-300">{shortVoucherId(voucher.id)}</td><td className="px-4 py-3 text-right"><span className={`rounded-full px-2.5 py-1 text-xs font-bold ${voucher.type === 'receipt' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-rose-500/15 text-rose-400'}`}>{voucher.type === 'receipt' ? 'قبض' : 'صرف'}</span></td><td className="px-4 py-3 text-right tabular-nums text-slate-300">{dateLabel(voucher.transaction_date || voucher.created_at)}</td><td className="px-4 py-3 text-right"><span className="font-semibold text-slate-100">{voucher.category || 'عام'}</span><span className="mt-1 block truncate text-xs text-slate-400">{voucher.description || 'بدون بيان'}</span></td><td className="px-4 py-3 text-right"><span className="rounded-lg bg-[#18181B] px-2 py-1 text-xs text-slate-300">{voucher.payment_method || 'نقدي'}</span></td><td className={`px-4 py-3 text-right font-bold tabular-nums ${voucher.type === 'receipt' ? 'text-emerald-400' : 'text-rose-400'}`}>{voucher.type === 'receipt' ? '+' : '-'}{numberLabel(Number(voucher.amount || 0))} {currencySymbol()}</td><td className="px-4 py-3 text-right"><div className="flex gap-1"><button type="button" title="طباعة" aria-label="طباعة السند" onClick={() => window.print()} className="rounded-lg p-2 text-slate-300 hover:bg-[#18181B] hover:text-white"><Printer className="h-4 w-4" /></button><button type="button" title="حذف" aria-label="حذف السند" onClick={() => void deleteVoucher(voucher)} className="rounded-lg p-2 text-rose-400 hover:bg-rose-500/10"><Trash2 className="h-4 w-4" /></button></div></td></tr>)}</tbody><tfoot><tr className="bg-[#18181B] font-bold text-slate-100"><td colSpan={5} className="px-4 py-3 text-right">إجمالي السجلات الظاهرة</td><td className="px-4 py-3 text-right tabular-nums"><span className="text-emerald-400">+{numberLabel(receiptTotal)}</span> <span className="text-slate-500">/</span> <span className="text-rose-400">-{numberLabel(expenseTotal)}</span> {currencySymbol()}</td><td /></tr></tfoot></table></div>{filteredVouchers.length === 0 && <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center"><FileText className="h-10 w-10 text-slate-500" /><h2 className="text-lg font-bold text-slate-100">لا توجد حركات مطابقة</h2><p className="text-sm text-slate-400">جرّب تغيير الفترة أو نوع السند أو كلمة البحث.</p></div>}</section>
    {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"><form onSubmit={saveVoucher} className="w-full max-w-2xl space-y-5 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl"><div className="flex items-center justify-between"><h2 className="text-xl font-bold">{form.type === 'receipt' ? 'إضافة سند قبض جديد' : 'إضافة سند صرف جديد'}</h2><Button type="button" variant="ghost" size="icon" aria-label="إغلاق" onClick={() => { setError(''); setShowForm(false); }}><X className="h-4 w-4" /></Button></div><div className="grid gap-4 md:grid-cols-2"><label className="space-y-1 text-sm font-semibold">نوع السند / التصنيف<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>{categories.map(category => <option key={category}>{category}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">المبلغ ({currencySymbol()})<CurrencyInput placeholder="مثال: ١٥٠٬٠٠٠" value={form.amount} onValueChange={value => setForm({ ...form, amount: value })} required /></label><label className="space-y-1 text-sm font-semibold">التاريخ<Input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} required /></label><label className="space-y-1 text-sm font-semibold">الخزينة / الصندوق<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={treasuryId} onChange={event => setTreasuryId(event.target.value)}><option value="">الصندوق الافتراضي</option>{treasuries.map(treasury => <option key={treasury.id} value={treasury.id}>{treasury.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">الطرف المرتبط<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={`${partyType}:${partyId}`} onChange={event => { const [nextType, nextId] = event.target.value.split(':'); setPartyType(nextType as 'customer' | 'supplier'); setPartyId(nextId || ''); }}><option value="customer:">بدون طرف مرتبط</option>{parties.map(party => <option key={`${party.partyType}:${party.id}`} value={`${party.partyType}:${party.id}`}>{party.partyType === 'customer' ? 'عميل' : 'مورد'} · {party.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">طريقة الدفع<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.paymentMethod} onChange={event => setForm({ ...form, paymentMethod: event.target.value })}>{paymentMethods.map(method => <option key={method}>{method}</option>)}</select></label><label className="space-y-1 text-sm font-semibold md:col-span-2">البيان / الملاحظات<textarea className="min-h-24 w-full rounded-xl border border-white/[0.07] bg-[#18181B] p-3 font-normal" placeholder="اكتب تفاصيل الحركة..." value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label></div>{error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm font-semibold text-rose-300">{error}</p>}<Button type="submit" disabled={isSubmitting} className={`w-full text-white ${form.type === 'receipt' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-orange-500 hover:bg-orange-400'}`}>{isSubmitting ? 'جارٍ الحفظ...' : 'حفظ السند'}</Button></form></div>}
  </div>;
}
