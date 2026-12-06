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
const categories = ['إيجار', 'رواتب', 'كهرباء ومولدة', 'نقل وتوصيل', 'صيانة', PROMO_CATEGORY, 'مصاريف نثرية', 'أخرى'];
const paymentMethods = ['نقداً', 'بطاقة', 'تحويل مصرفي'];
const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const monthFormatter = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric', timeZone: BAGHDAD_TIME_ZONE });
const arabicNumber = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،]/g, '').replace(/٫/g, '.');
const parseAmount = (value: string) => Number(arabicNumber(value)) || 0;

type VoucherForm = { type: 'expense' | 'receipt'; category: string; amount: string; date: string; paymentMethod: string; description: string };
type Voucher = { source?: 'legacy' | 'sale'; id: string; type: 'expense' | 'receipt'; amount: number | string; description?: string | null; category?: string | null; payment_method?: string | null; transaction_date?: string | null; created_at: string; account_id?: string | null; treasury_id?: string | null };
type PeriodMode = 'today' | 'month' | 'last_month' | 'custom' | 'all';
type ViewFilter = 'all' | 'expense' | 'receipt' | 'debt';

const initialForm = (type: 'expense' | 'receipt' = 'expense', category?: string): VoucherForm => ({ type, category: category || categoriesFor(type)[0], amount: '', date: new Date().toISOString().slice(0, 10), paymentMethod: paymentMethods[0], description: '' });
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

type LedgerMode = 'expenses' | 'cashbox';
const DEBT_CATEGORY = 'تسديد دين';
const DEBT_NOTE_PREFIX = 'تحصيل دفعة من العميل';
const RECEIPT_CATEGORIES = [DEBT_CATEGORY, 'إيداع', 'أخرى'];
// Receipts made by the debt RPCs carry no category, so recognise them by their note too.
const isDebtPayment = (v: Voucher) => v.type === 'receipt' && (v.category === DEBT_CATEGORY || ((!v.category || v.category === 'عام') && !!v.description?.startsWith(DEBT_NOTE_PREFIX)));
const categoryLabel = (v: Voucher) => isDebtPayment(v) ? DEBT_CATEGORY : v.category && v.category !== 'عام' ? v.category : '';
const categoryBadge = (label: string) => label === DEBT_CATEGORY ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300' : label === PROMO_CATEGORY ? 'border-orange-500/30 bg-orange-500/10 text-orange-300' : 'border-white/[0.10] bg-white/[0.04] text-slate-300';
const categoriesFor = (type: 'expense' | 'receipt') => type === 'receipt' ? RECEIPT_CATEGORIES : categories;

export default function VoucherLedger({ mode }: { mode: LedgerMode }) {
  const isExpenses = mode === 'expenses';
  const basePath = isExpenses ? '/dashboard/finance/expenses' : '/dashboard/accounts';
  useCurrencySubscription();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { organizationId, organization } = useOrganization();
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
  const [viewFilter, setViewFilter] = useState<ViewFilter>(isExpenses ? 'expense' : 'all');
  const [search, setSearch] = useState('');

  const loadVouchers = useCallback(async () => {
    try {
      const [expenseRows, receiptRows, legacyRows, treasuryRows, customerRows, supplierRows] = await Promise.all([
        getVouchers('expense'), getVouchers('receipt'), supabase.from('expenses').select('id,title,amount,created_at').order('created_at', { ascending: false }), supabase.from('treasuries').select('id, name').order('name'), supabase.from('customers').select('id, name').is('deleted_at', null).order('name'), supabase.from('suppliers').select('id, name').is('deleted_at', null).order('name'),
      ]);
      // Older operating expenses live in the legacy `expenses` table; the dashboard already counts them, so list them too.
      const legacy: Voucher[] = (legacyRows.data || []).map(row => ({ source: 'legacy' as const, id: row.id, type: 'expense' as const, amount: row.amount, description: row.title, category: 'مصروف تشغيلي', payment_method: 'نقدي', transaction_date: null, created_at: row.created_at }));
      // Cash box view: drawer cash sales come in, cash refunds go out (same rule as the closing page).
      let sales: Voucher[] = [];
      if (!isExpenses) {
        const [{ data: invoiceRows }, { data: outflowRows }, { data: purchaseRows }] = await Promise.all([
          supabase.from('invoices').select('id, invoice_number, total_amount, refunded_amount, payment_type, payment_method, status, returned_at, created_at').is('deleted_at', null).eq('payment_type', 'cash'),
          supabase.from('vouchers').select('*').in('type', ['refund', 'supplier_payment']).order('created_at', { ascending: false }),
          supabase.from('purchases').select('id, supplier_name, product_name, total_cost, created_at').eq('payment_type', 'cash').eq('money_applied', true).is('deleted_at', null),
        ]);
        const drawer = (invoiceRows || []).filter(row => !row.payment_method || row.payment_method === 'cash');
        // Partial refunds and supplier payments are their own vouchers; show them as money out.
        const outflows = (outflowRows || []).map((row): Voucher => ({ ...row, source: 'sale' as const, type: 'expense' as const, category: row.type === 'refund' ? 'مرتجع جزئي' : 'تسديد مورد' }));
        const purchases = (purchaseRows || []).map((row): Voucher => ({ source: 'sale' as const, id: `purchase-${row.id}`, type: 'expense' as const, amount: row.total_cost, description: [row.product_name, row.supplier_name].filter(Boolean).join(' · '), category: 'مشتريات نقدية', payment_method: 'نقداً', transaction_date: null, created_at: row.created_at }));
        sales = drawer.map((row): Voucher => ({ source: 'sale' as const, id: `sale-${row.id}`, type: 'receipt' as const, amount: Number(row.total_amount || 0) + Number(row.refunded_amount || 0), description: row.invoice_number, category: 'مبيعات نقدية', payment_method: 'نقداً', transaction_date: null, created_at: row.created_at }))
          .concat(drawer.filter(row => row.status === 'returned' && row.returned_at).map((row): Voucher => ({ source: 'sale' as const, id: `refund-${row.id}`, type: 'expense' as const, amount: row.total_amount, description: row.invoice_number, category: 'مرتجع نقدي', payment_method: 'نقداً', transaction_date: null, created_at: row.returned_at as string }))).concat(outflows, purchases);
      }
      // Cash box view lists only money that really moves the box (same rule as voucher_cash_sign in the DB); the expenses page keeps every method.
      const inBox = (v: { payment_method?: string | null }) => isExpenses || !v.payment_method?.trim() || ['نقداً', 'نقدي', 'نقدا', 'cash'].includes(v.payment_method.trim());
      setVouchers([...expenseRows, ...receiptRows, ...legacy, ...sales].filter(inBox) as Voucher[]);
      setTreasuries(treasuryRows.data || []); setTreasuryId(current => current || treasuryRows.data?.[0]?.id || '');
      setParties((customerRows.data || []).map(item => ({ ...item, partyType: 'customer' })).concat((supplierRows.data || []).map(item => ({ ...item, partyType: 'supplier' }))));
    } catch (loadError) { setError(friendlyError(loadError, 'تعذر تحميل السندات')); soundEngine.playError(); }
  }, [isExpenses]);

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
    if (!isExpenses) { if (filter === 'expense' || filter === 'receipt' || filter === 'debt') setViewFilter(filter); else if (filter === 'all') setViewFilter('all'); }
    const action = searchParams.get('action');
    if (action === 'new-expense' || (action === 'new-receipt' && !isExpenses)) { setForm(initialForm(action === 'new-receipt' ? 'receipt' : 'expense', action === 'new-receipt' ? DEBT_CATEGORY : undefined)); setShowForm(true); }
  }, [searchParams, today, loadVouchers, isExpenses]);

  const updateUrl = (mode: PeriodMode, month = selectedMonth, from = customStart, to = customEnd) => {
    const params = new URLSearchParams();
    if (mode === 'today') params.set('period', 'today');
    else if (mode === 'last_month') params.set('period', 'last_month');
    else if (mode === 'custom') { params.set('period', 'custom'); params.set('from', from); params.set('to', to); }
    else if (mode === 'all') params.set('period', 'all');
    else params.set('month', monthKey(month));
    router.replace(`${basePath}?${params.toString()}`, { scroll: false });
  };
  const selectPeriod = (mode: PeriodMode) => { const nextMonth = mode === 'last_month' ? monthStart(monthKey(new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1))) : mode === 'month' ? monthStart(monthKey(new Date())) : selectedMonth; setPeriodMode(mode); setSelectedMonth(nextMonth); updateUrl(mode, nextMonth); };
  const moveMonth = (offset: number) => { const next = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + offset, 1); setSelectedMonth(next); setPeriodMode('month'); updateUrl('month', next); };

  const partyName = useCallback((v: Voucher) => parties.find(party => party.id === v.account_id)?.name || (isDebtPayment(v) ? v.description?.slice(DEBT_NOTE_PREFIX.length).trim() : '') || '', [parties]);
  const treasuryName = useCallback((v: Voucher) => treasuries.find(item => item.id === v.treasury_id)?.name || '', [treasuries]);
  const filteredVouchers = useMemo(() => vouchers.filter(voucher => {
    const date = valueDateKey(voucher.transaction_date || voucher.created_at);
    const month = monthKey(selectedMonth);
    const inPeriod = periodMode === 'all' || (periodMode === 'today' ? date === today : periodMode === 'custom' ? date >= customStart && date <= customEnd : date.slice(0, 7) === month);
    const typeMatches = isExpenses ? voucher.type === 'expense' : viewFilter === 'all' || (viewFilter === 'debt' ? isDebtPayment(voucher) : voucher.type === viewFilter);
    const query = `${voucher.id} ${categoryLabel(voucher)} ${partyName(voucher)} ${voucher.description || ''} ${voucher.payment_method || ''}`.toLowerCase();
    return inPeriod && typeMatches && query.includes(search.trim().toLowerCase());
  }).sort((a, b) => new Date(b.transaction_date || b.created_at).getTime() - new Date(a.transaction_date || a.created_at).getTime()), [customEnd, customStart, isExpenses, partyName, periodMode, search, selectedMonth, today, viewFilter, vouchers]);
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
  const printVoucher = (voucher: Voucher) => {
    const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string));
    const isReceipt = voucher.type === 'receipt';
    const title = isReceipt ? 'سند قبض' : 'سند صرف';
    const treasury = treasuryName(voucher);
    const logo = organization?.logo_url ? `<img class="logo" src="${esc(organization.logo_url)}" alt="" />` : '';
    const party = partyName(voucher);
    const rows: Array<[string, string]> = [['التصنيف', categoryLabel(voucher) || 'غير مصنّف'], ...(party ? [[isReceipt ? 'المستلَم منه' : 'المصروف له', party] as [string, string]] : []), ['طريقة الدفع', voucher.payment_method || 'نقدي'], ...(treasury ? [['الخزينة', treasury] as [string, string]] : []), ['البيان', voucher.description && voucher.description !== voucher.category && voucher.description !== `${DEBT_NOTE_PREFIX} ${party}` ? voucher.description : '—']];
    const html = `<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${title}</title><style>
      @page { size: A5 landscape; margin: 10mm; }
      * { box-sizing: border-box; } body { margin: 0; font-family: 'IBM Plex Sans Arabic', sans-serif; color: #111; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      .voucher { border: 1.5px solid #111; border-radius: 8px; padding: 16px 20px; }
      .head { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding-bottom: 12px; border-bottom: 1.5px solid #111; }
      .brand { display: flex; align-items: center; gap: 10px; } .logo { height: 40px; width: 40px; object-fit: contain; }
      .org { font-size: 16px; font-weight: 700; } .kind { font-size: 22px; font-weight: 700; }
      .meta { display: flex; gap: 24px; margin: 12px 0; font-size: 13px; color: #444; } .meta b { color: #111; }
      .amount { display: flex; justify-content: space-between; align-items: center; margin: 4px 0 12px; padding: 10px 16px; border: 1.5px solid #111; border-radius: 6px; background: #f2f2f2; }
      .amount span { font-size: 13px; color: #444; } .amount strong { font-size: 24px; direction: ltr; }
      table { width: 100%; border-collapse: collapse; font-size: 14px; } td { padding: 7px 4px; border-bottom: 1px solid #ccc; vertical-align: top; } td:first-child { width: 22%; color: #555; }
      .sign { display: flex; justify-content: space-between; margin-top: 34px; font-size: 13px; color: #444; } .sign div { width: 36%; border-top: 1px solid #111; padding-top: 6px; text-align: center; }
    </style></head><body><div class="voucher">
      <div class="head"><div class="brand">${logo}<div class="org">${esc(organization?.business_name || 'Cashly')}</div></div><div class="kind">${title}</div></div>
      <div class="meta"><div>رقم السند: <b>${esc(shortVoucherId(voucher.id))}</b></div><div>التاريخ: <b>${esc(dateLabel(voucher.transaction_date || voucher.created_at))}</b></div></div>
      <div class="amount"><span>المبلغ</span><strong>${numberLabel(Number(voucher.amount || 0))} ${esc(currencySymbol())}</strong></div>
      <table>${rows.map(([label, value]) => `<tr><td>${label}</td><td>${esc(value)}</td></tr>`).join('')}</table>
      <div class="sign"><div>المستلم</div><div>المحاسب</div></div>
    </div></body></html>`;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0;';
    frame.srcdoc = html;
    frame.onload = () => { frame.contentWindow?.focus(); frame.contentWindow?.print(); setTimeout(() => frame.remove(), 1500); };
    document.body.appendChild(frame);
  };
  const deleteVoucher = async (voucher: Voucher) => {
    if (!window.confirm('هل أنت متأكد من حذف هذا السند؟')) return;
    const { error: deleteError } = await supabase.from(voucher.source === 'legacy' ? 'expenses' : 'vouchers').delete().eq('id', voucher.id);
    if (deleteError) { setError(friendlyError(deleteError, 'تعذر حذف السند')); soundEngine.playError(); return; }
    setVouchers(current => current.filter(item => item.id !== voucher.id)); invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard');
  };

  return <div dir="rtl" className="space-y-5 text-slate-100">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-1 text-sm font-bold text-orange-400">المالية والحسابات</p><h1 className="text-3xl font-bold">{isExpenses ? 'المصاريف' : 'حركة الصندوق'}</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">{isExpenses ? 'سجّل وتابع مصاريف المحل والترويج والإعلانات حسب الفترة' : 'كل النقد الداخل والخارج من الصندوق: المبيعات النقدية، التحصيل، المصاريف والمرتجعات'}</p></div><div className="flex flex-wrap gap-2">{!isExpenses && <Button type="button" onClick={() => { setError(''); setForm(initialForm('receipt', 'إيداع')); setShowForm(true); }} className="bg-emerald-600 text-white hover:bg-emerald-500"><Plus className="ml-2 h-4 w-4" /> قبض مبلغ (داخل)</Button>}<Button type="button" onClick={() => { setError(''); setForm(initialForm('expense')); setShowForm(true); }} className="bg-orange-500 text-white hover:bg-orange-400"><Plus className="ml-2 h-4 w-4" /> {isExpenses ? 'تسجيل مصروف' : 'صرف مبلغ (خارج)'}</Button></div></header>
    {error && !showForm && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    <section className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-white/[0.07] bg-[#141417] p-1.5" aria-label="فلترة حسب الفترة">
      {([['today', 'اليوم'], ['month', 'هذا الشهر'], ['last_month', 'الشهر السابق'], ['custom', 'فترة مخصصة'], ['all', 'الكل']] as const).map(([mode, label]) => <button key={mode} type="button" onClick={() => selectPeriod(mode)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${periodMode === mode ? 'bg-orange-500 text-[#1A1209]' : 'text-slate-300 hover:bg-white/[0.06]'}`}>{label}</button>)}
      {periodMode === 'custom' ? <><span className="mx-1 h-5 w-px bg-white/[0.1]" /><input type="date" aria-label="من تاريخ" value={customStart} max={customEnd} onChange={event => { setCustomStart(event.target.value); updateUrl('custom', selectedMonth, event.target.value, customEnd); }} className="h-8 rounded-lg border border-white/[0.1] bg-[#18181B] px-2 text-sm text-slate-100" /><span className="text-sm text-slate-500">إلى</span><input type="date" aria-label="إلى تاريخ" value={customEnd} min={customStart} onChange={event => { setCustomEnd(event.target.value); updateUrl('custom', selectedMonth, customStart, event.target.value); }} className="h-8 rounded-lg border border-white/[0.1] bg-[#18181B] px-2 text-sm text-slate-100" /></>
      : (periodMode === 'month' || periodMode === 'last_month') ? <><span className="mx-1 h-5 w-px bg-white/[0.1]" /><button type="button" aria-label="الشهر السابق" onClick={() => moveMonth(-1)} className="grid h-8 w-8 place-items-center rounded-lg text-slate-300 hover:bg-white/[0.06]"><ChevronRight className="h-4 w-4" /></button><label className="relative grid h-8 min-w-36 cursor-pointer place-items-center rounded-lg px-3 text-sm font-semibold text-slate-100 hover:bg-white/[0.06]"><span className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-orange-400" />{monthFormatter.format(selectedMonth)}</span><input type="month" value={monthKey(selectedMonth)} onChange={event => { const next = monthStart(event.target.value); setSelectedMonth(next); setPeriodMode('month'); updateUrl('month', next); }} className="absolute inset-0 cursor-pointer opacity-0" aria-label="اختيار شهر" /></label><button type="button" aria-label="الشهر التالي" onClick={() => moveMonth(1)} className="grid h-8 w-8 place-items-center rounded-lg text-slate-300 hover:bg-white/[0.06]"><ChevronLeft className="h-4 w-4" /></button></>
      : null}
    </section>
    {!isExpenses && <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الفترة"><div className="rounded-2xl border border-emerald-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">إجمالي المقبوضات</p><p className="mt-2 text-2xl font-bold tabular-nums text-emerald-400">+{numberLabel(receiptTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{receipts.length.toLocaleString('en-US')} سند قبض</p></div><div className="rounded-2xl border border-rose-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">إجمالي المصروفات والمدفوعات</p><p className="mt-2 text-2xl font-bold tabular-nums text-rose-400">-{numberLabel(expenseTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{expenses.length.toLocaleString('en-US')} سند صرف</p></div><div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">صافي الحركة</p><p className={`mt-2 text-2xl font-bold tabular-nums ${netTotal >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>{netTotal >= 0 ? '+' : '-'}{numberLabel(Math.abs(netTotal))} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{filteredVouchers.length.toLocaleString('en-US')} حركة ظاهرة</p></div></section>}
    {isExpenses && <section className="grid gap-4 md:grid-cols-2" aria-label="المصاريف حسب التصنيف"><div className="rounded-2xl border border-rose-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">إجمالي المصاريف · {periodLabel}</p><p className="mt-2 text-2xl font-bold tabular-nums text-rose-400">-{numberLabel(expenseTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{expenses.length.toLocaleString('en-US')} مصروف</p></div><div className="rounded-2xl border border-orange-500/25 bg-[#141417] p-5 shadow-[0_2px_12px_-3px_rgba(0,0,0,0.3)]"><p className="text-sm text-slate-400">{PROMO_CATEGORY} · {periodLabel}</p><p className="mt-2 text-2xl font-bold tabular-nums text-orange-300">{numberLabel(promoTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{expenseTotal > 0 ? `${Math.round(promoTotal / expenseTotal * 100)}% من إجمالي المصاريف` : 'لا مصاريف في هذه الفترة'}</p></div><div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5 md:col-span-2"><p className="mb-3 text-sm text-slate-400">تفصيل المصاريف حسب التصنيف</p>{byCategory.length === 0 ? <p className="text-sm text-slate-500">لا توجد مصاريف في هذه الفترة</p> : <ul className="space-y-2">{byCategory.map(([name, total]) => <li key={name} className="grid grid-cols-[8rem_1fr_auto] items-center gap-3 text-sm"><span className={`truncate ${name === PROMO_CATEGORY ? 'font-semibold text-orange-300' : 'text-slate-300'}`}>{name}</span><span className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]"><span className="block h-full rounded-full bg-orange-500/80" style={{ width: `${Math.max(2, Math.round(total / (expenseTotal || 1) * 100))}%` }} /></span><span className="tabular-nums text-slate-200">{numberLabel(total)} {currencySymbol()}</span></li>)}</ul>}</div></section>}
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] p-4">
        <div><h2 className="text-base font-semibold text-slate-100">{isExpenses ? 'سجل المصاريف' : 'سجل الحركات'}</h2><p className="mt-0.5 text-xs text-slate-400">{filteredVouchers.length.toLocaleString('en-US')} {isExpenses ? 'مصروف' : 'حركة'} · {periodLabel}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {!isExpenses && <div className="flex gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1">{([['all', 'الكل'], ['receipt', 'الداخل'], ['expense', 'الخارج'], ['debt', 'تسديدات الديون']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setViewFilter(value)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${viewFilter === value ? 'bg-orange-500 text-[#1A1209]' : 'text-slate-300 hover:bg-white/[0.06]'}`}>{label}</button>)}</div>}
          <div className="relative w-56"><Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={isExpenses ? 'بحث بالتصنيف أو البيان' : 'بحث بالبيان'} className="h-9 border-white/[0.1] bg-[#18181B] pr-9 text-slate-100 placeholder:text-slate-500" /></div>
        </div>
      </div>
      {filteredVouchers.length === 0 ? <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center"><FileText className="h-10 w-10 text-slate-500" strokeWidth={1.5} /><h3 className="text-base font-semibold text-slate-100">لا توجد حركات مطابقة</h3><p className="text-sm text-slate-400">جرّب تغيير الفترة أو كلمة البحث</p></div> : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-right text-sm">
        <thead><tr className="border-b border-white/[0.07] bg-[#1C1C20] text-xs text-slate-300">{!isExpenses && <th className="px-4 py-3 font-semibold">النوع</th>}<th className="px-4 py-3 font-semibold">التصنيف / السبب</th><th className="px-4 py-3 font-semibold">العميل / الجهة</th><th className="px-4 py-3 font-semibold">الصندوق وطريقة الدفع</th><th className="px-4 py-3 font-semibold">التاريخ ورقم السند</th><th className="px-4 py-3 font-semibold">المبلغ</th><th className="w-24 px-4 py-3 font-semibold">الإجراءات</th></tr></thead>
        <tbody>{filteredVouchers.map(voucher => { const label = categoryLabel(voucher); const name = partyName(voucher); const note = voucher.description && voucher.description !== voucher.category && voucher.description !== `${DEBT_NOTE_PREFIX} ${name}` && voucher.description !== DEBT_NOTE_PREFIX ? voucher.description : ''; const treasury = treasuryName(voucher); return <tr key={voucher.id} className="border-b border-white/[0.07] align-middle transition-colors odd:bg-white/[0.015] hover:bg-white/[0.035]">
          {!isExpenses && <td className="px-4 py-3.5"><span className={`rounded-full border px-2.5 py-1 text-xs font-semibold ${voucher.type === 'receipt' ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-400' : 'border-rose-500/25 bg-rose-500/10 text-rose-300'}`}>{voucher.type === 'receipt' ? 'قبض' : 'صرف'}</span></td>}
          <td className="px-4 py-3.5">{label ? <span className={`inline-block rounded-full border px-2.5 py-1 text-xs font-semibold ${categoryBadge(label)}`}>{label}</span> : <span className="text-xs text-slate-500">غير مصنّف</span>}</td>
          <td className="px-4 py-3.5"><span className="block max-w-xs truncate font-semibold text-slate-100">{name || '—'}</span>{note && <span className="mt-0.5 block max-w-xs truncate text-xs text-slate-400">{note}</span>}</td>
          <td className="whitespace-nowrap px-4 py-3.5"><span className="block text-slate-200">{voucher.payment_method || 'نقدي'}</span>{treasury && <span className="mt-0.5 block text-xs text-slate-400">{treasury}</span>}</td>
          <td className="whitespace-nowrap px-4 py-3.5"><span className="block tabular-nums text-slate-100">{dateLabel(voucher.transaction_date || voucher.created_at)}</span><span className="mt-0.5 block font-mono text-[11px] text-slate-500">{shortVoucherId(voucher.id)}</span></td>
          <td className={`whitespace-nowrap px-4 py-3.5 text-base font-semibold tabular-nums ${voucher.type === 'receipt' ? 'text-emerald-400' : 'text-rose-400'}`}>{voucher.type === 'receipt' ? '+' : '-'}{numberLabel(Number(voucher.amount || 0))} <span className="text-xs font-normal text-slate-400">{currencySymbol()}</span></td>
          <td className="px-4 py-3.5"><div className="flex gap-1.5"><Button type="button" variant="ghost" size="icon" aria-label="طباعة السند" title="طباعة" onClick={() => printVoucher(voucher)}><Printer className="h-4 w-4" /></Button>{voucher.source !== 'sale' && <Button type="button" variant="ghost" size="icon" aria-label="حذف السند" title="حذف" onClick={() => void deleteVoucher(voucher)}><Trash2 className="h-4 w-4" /></Button>}</div></td>
        </tr>; })}</tbody>
        <tfoot><tr className="bg-[#18181B] font-semibold text-slate-100"><td colSpan={isExpenses ? 4 : 5} className="px-4 py-3">إجمالي السجلات الظاهرة</td><td colSpan={2} className="px-4 py-3 tabular-nums">{!isExpenses && <><span className="text-emerald-400">+{numberLabel(receiptTotal)}</span> <span className="text-slate-500">/</span> </>}<span className="text-rose-400">-{numberLabel(expenseTotal)}</span> <span className="text-xs font-normal text-slate-400">{currencySymbol()}</span></td></tr></tfoot>
      </table></div>}
    </section>
    {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"><form onSubmit={saveVoucher} className="w-full max-w-2xl space-y-5 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl"><div className="flex items-center justify-between"><h2 className="text-xl font-bold">{form.type === 'receipt' ? 'قبض مبلغ (داخل)' : isExpenses ? 'تسجيل مصروف جديد' : 'صرف مبلغ (خارج)'}</h2><Button type="button" variant="ghost" size="icon" aria-label="إغلاق" onClick={() => { setError(''); setShowForm(false); }}><X className="h-4 w-4" /></Button></div><div className="grid gap-4 md:grid-cols-2"><label className="space-y-1 text-sm font-semibold">التصنيف<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>{categoriesFor(form.type).map(category => <option key={category}>{category}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">المبلغ ({currencySymbol()})<CurrencyInput placeholder="مثال: ١٥٠٬٠٠٠" value={form.amount} onValueChange={value => setForm({ ...form, amount: value })} required /></label><label className="space-y-1 text-sm font-semibold">التاريخ<Input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} required /></label><label className="space-y-1 text-sm font-semibold">الخزينة / الصندوق<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={treasuryId} onChange={event => setTreasuryId(event.target.value)}><option value="">الصندوق الافتراضي</option>{treasuries.map(treasury => <option key={treasury.id} value={treasury.id}>{treasury.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">الطرف المرتبط<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={`${partyType}:${partyId}`} onChange={event => { const [nextType, nextId] = event.target.value.split(':'); setPartyType(nextType as 'customer' | 'supplier'); setPartyId(nextId || ''); }}><option value="customer:">بدون طرف مرتبط</option>{parties.map(party => <option key={`${party.partyType}:${party.id}`} value={`${party.partyType}:${party.id}`}>{party.partyType === 'customer' ? 'عميل' : 'مورد'} · {party.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">طريقة الدفع<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.paymentMethod} onChange={event => setForm({ ...form, paymentMethod: event.target.value })}>{paymentMethods.map(method => <option key={method}>{method}</option>)}</select></label><label className="space-y-1 text-sm font-semibold md:col-span-2">البيان / الملاحظات<textarea className="min-h-24 w-full rounded-xl border border-white/[0.07] bg-[#18181B] p-3 font-normal" placeholder="اكتب تفاصيل الحركة..." value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label></div>{error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm font-semibold text-rose-300">{error}</p>}<Button type="submit" disabled={isSubmitting} className={`w-full text-white ${form.type === 'receipt' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-orange-500 hover:bg-orange-400'}`}>{isSubmitting ? 'جارٍ الحفظ...' : form.type === 'receipt' ? 'حفظ القبض' : isExpenses ? 'حفظ المصروف' : 'حفظ الصرف'}</Button></form></div>}
  </div>;
}
