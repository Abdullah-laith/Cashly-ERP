'use client';
import HelpTip from '@/components/HelpTip';

import { FormEvent, Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { formatBaghdadDateTime, utc } from '@/lib/date-format';
import { ArrowDownLeft, ArrowUpRight, FileText, Plus, Printer, Search, Trash2, X } from 'lucide-react';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { cashDays } from '@/lib/cash-drawer';
import { catalogPages } from '@/lib/catalog-pages';
import { voucherDateFilter } from '@/lib/reports';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { soundEngine } from '@/lib/sound-engine';
import { friendlyError } from '@/lib/friendly-error';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useOrganization } from '@/components/organization-provider';
import { baghdadDayKey as localDateKey, createPeriodSelection, isMonthKey, monthKeyFromDate as monthKey, periodRange, shiftMonthKey } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { PeriodNavigator } from '@/components/ui/PeriodNavigator';
import { ShowMore, useShown } from '@/components/ui/ShowMore';

const PROMO_CATEGORY = 'ترويج وإعلانات';
const UNSORTED = 'غير مصنّف';
const categories = ['إيجار', 'رواتب', 'كهرباء ومولدة', 'نقل وتوصيل', 'صيانة', PROMO_CATEGORY, 'مصاريف نثرية', 'أخرى'];
const paymentMethods = ['نقداً', 'بطاقة', 'تحويل مصرفي'];
const BAGHDAD_TIME_ZONE = 'Asia/Baghdad';
const amountFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const monthFormatter = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric', timeZone: BAGHDAD_TIME_ZONE });
const arabicNumber = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،,]/g, '').replace(/٫/g, '.');
const parseAmount = (value: string) => Number(arabicNumber(value)) || 0;

type VoucherForm = { type: 'expense' | 'receipt'; category: string; amount: string; date: string; paymentMethod: string; description: string };
type Voucher = { source?: 'legacy' | 'sale'; id: string; type: 'expense' | 'receipt'; amount: number | string; description?: string | null; category?: string | null; payment_method?: string | null; transaction_date?: string | null; created_at: string; account_id?: string | null; treasury_id?: string | null };
type ViewFilter = 'all' | 'expense' | 'receipt' | 'debt';

const initialForm = (type: 'expense' | 'receipt' = 'expense', category?: string): VoucherForm => ({ type, category: category || categoriesFor(type)[0], amount: '', date: localDateKey(), paymentMethod: paymentMethods[0], description: '' });
const monthStart = (key: string) => new Date(`${key}-01T00:00:00+03:00`);
const shortVoucherId = (id: string) => `#VCH-${id.replaceAll('-', '').slice(0, 6).toUpperCase()}`;
const dateLabel = (value: string) => formatBaghdadDateTime(value).date;
const dayFormatter = new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: BAGHDAD_TIME_ZONE });
const valueDateKey = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : localDateKey(new Date(value));
// The expenses and purchases tables keep UTC times without saying so.

type LedgerMode = 'expenses' | 'cashbox';
const DEBT_CATEGORY = 'تسديد دين';
const DEBT_NOTE_PREFIX = 'تحصيل دفعة من العميل';
// Debt payments are recorded on the debts page: a plain receipt would not lower what the customer owes.
const RECEIPT_CATEGORIES = ['إيداع', 'أخرى'];
// Part of an invoice or of goods sent back to a supplier: undone from there, never deleted alone.
const LINKED_CATEGORIES = ['دفعة فاتورة', 'مرتجع مشتريات'];
const canDrop = (v: Voucher) => v.source !== 'sale' && !LINKED_CATEGORIES.includes(v.category || '');
// Receipts made by the debt RPCs carry no category, so recognise them by their note too.
const isDebtPayment = (v: Voucher) => v.type === 'receipt' && (v.category === DEBT_CATEGORY || ((!v.category || v.category === 'عام') && !!v.description?.startsWith(DEBT_NOTE_PREFIX)));
const categoryLabel = (v: Voucher) => isDebtPayment(v) ? DEBT_CATEGORY : v.category && v.category !== 'عام' ? v.category : '';
const categoriesFor = (type: 'expense' | 'receipt') => type === 'receipt' ? RECEIPT_CATEGORIES : categories;

/** Where the money came from or went. Picking a line narrows the list below to it; picking it again clears that. */
function CategoryList({ rows, total, bars, picked, onPick }: { rows: Array<[string, number]>; total: number; bars?: boolean; picked: string; onPick: (value: string) => void }) {
  if (!rows.length) return <p className="text-sm text-slate-400">ماكو حركة بهذه الفترة.</p>;
  return <ul className="-mx-2">{rows.map(([name, sum]) => <li key={name}>
    <button type="button" aria-pressed={picked === name} disabled={name === UNSORTED} title={name === UNSORTED ? undefined : `عرض ${name} فقط`} onClick={() => onPick(picked === name ? '' : name)} className={`grid w-full items-center gap-3 rounded-lg px-2 py-1.5 text-right text-sm transition-colors enabled:hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-orange-400 ${bars ? 'grid-cols-[7rem_1fr_auto]' : 'grid-cols-[1fr_auto]'} ${picked === name ? 'bg-white/[0.07]' : ''}`}>
      <span className="truncate text-slate-300">{name}</span>
      {bars && <span className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]"><span className="block h-full rounded-full bg-rose-400/80" style={{ width: `${Math.max(2, sum / (total || 1) * 100)}%` }} /></span>}
      <span className="tabular-nums text-slate-100">{amountFormatter.format(sum)}{bars && <span className="inline-block w-11 text-left text-xs text-slate-400">{Math.round(sum / (total || 1) * 100)}%</span>}</span>
    </button>
  </li>)}</ul>;
}

export default function VoucherLedger({ mode }: { mode: LedgerMode }) {
  const isExpenses = mode === 'expenses';
  useCurrencySubscription();
  const searchParams = useSearchParams();
  const { organizationId, organization, can } = useOrganization();
  const canCustomers = can('manage_customers');
  const canSuppliers = can('manage_purchases');
  const summaryOnly = !can('view_sales') || !can('view_cost_prices') || !canSuppliers;
  const [summarized, setSummarized] = useState(false);
  const today = localDateKey(new Date());
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [loadedParties, setParties] = useState<any[]>([]);
  const parties = useMemo(() => loadedParties.filter(p => p.partyType === 'customer' ? canCustomers : canSuppliers),
    [loadedParties, canCustomers, canSuppliers]);
  const [partyId, setPartyId] = useState('');
  const [treasuryId, setTreasuryId] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<VoucherForm>(() => initialForm());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  // Sent as the row id, so pressing save again after a lost answer cannot record the money twice.
  const requestId = useRef('');
  const [period, setPeriod] = useSharedPeriod();
  const [viewFilter, setViewFilter] = useState<ViewFilter>(isExpenses ? 'expense' : 'all');
  const [search, setSearch] = useState('');
  const range = useMemo(() => periodRange(period), [period]);
  const startIso = range?.start.toISOString() ?? '';
  const endIso = range?.end.toISOString() ?? '';

  const openForm = (next: VoucherForm) => { requestId.current = crypto.randomUUID(); setError(''); setPartyId(''); setForm(next); setShowForm(true); };

  const loadSeq = useRef(0);
  const loadVouchers = useCallback(async () => {
    const seq = ++loadSeq.current;
    const inRange = (column: string) => `and(${column}.gte.${startIso},${column}.lte.${endIso})`;
    const checked = <T,>(result: { data: T[] | null; error: unknown }) => { if (result.error) throw result.error; return result.data || []; };
    try {
      const [voucherRows, legacyRows, treasuryRows, customerRows, supplierRows] = (await Promise.all([
        catalogPages<any>((a, b) => {
          const query = supabase.from('vouchers').select('*').in('type', isExpenses ? ['expense'] : ['expense', 'receipt', 'refund', 'supplier_payment']);
          return (startIso ? query.or(voucherDateFilter(startIso, endIso)) : query).order('created_at', { ascending: false }).order('id').range(a, b);
        }),
        catalogPages<any>((a, b) => {
          const query = supabase.from('expenses').select('id,title,amount,created_at');
          return (startIso ? query.gte('created_at', startIso).lte('created_at', endIso) : query).order('created_at', { ascending: false }).order('id').range(a, b);
        }),
        supabase.from('treasuries').select('id, name, is_default').order('is_default', { ascending: false }).order('name'),
        canCustomers ? catalogPages<any>((a, b) => supabase.from('customers').select('id, name').is('deleted_at', null).order('name').order('id').range(a, b)) : { data: [], error: null },
        canSuppliers ? catalogPages<any>((a, b) => supabase.from('suppliers').select('id, name').is('deleted_at', null).order('name').order('id').range(a, b)) : { data: [], error: null },
      ])).map(checked<any>);
      // Older operating expenses live in the legacy `expenses` table; the dashboard already counts them, so list them too.
      const legacy: Voucher[] = legacyRows.map(row => ({ source: 'legacy' as const, id: row.id, type: 'expense' as const, amount: row.amount, description: row.title, category: 'مصروف تشغيلي', payment_method: 'نقدي', transaction_date: null, created_at: utc(row.created_at) }));
      const own = voucherRows.filter(row => row.type === 'expense' || row.type === 'receipt');
      // Cash box view: drawer cash sales come in, cash refunds go out (same rule as the closing page).
      let sales: Voucher[] = [];
      if (!isExpenses) {
        const days = summaryOnly ? await cashDays() : null;
        if (seq !== loadSeq.current) return;
        setSummarized(days !== null);
        const [invoiceRows, purchaseRows] = days ? [[], []] : (await Promise.all([
          catalogPages<any>((a, b) => {
            const query = supabase.from('invoices').select('id, invoice_number, total_amount, refunded_amount, payment_type, payment_method, status, returned_at, created_at').is('deleted_at', null).eq('payment_type', 'cash');
            return (startIso ? query.or(`${inRange('created_at')},${inRange('returned_at')}`) : query).order('created_at', { ascending: false }).order('id').range(a, b);
          }),
          catalogPages<any>((a, b) => {
            const query = supabase.from('purchases').select('id, supplier_name, product_name, total_cost, created_at').eq('payment_type', 'cash').eq('money_applied', true).is('deleted_at', null);
            return (startIso ? query.gte('created_at', startIso).lte('created_at', endIso) : query).order('created_at', { ascending: false }).order('id').range(a, b);
          }),
        ])).map(checked<any>);
        const drawer = invoiceRows.filter(row => !row.payment_method || row.payment_method === 'cash');
        // Partial refunds and supplier payments are their own vouchers; show them as money out.
        const outflows = voucherRows.filter(row => row.type === 'refund' || row.type === 'supplier_payment').map((row): Voucher => ({ ...row, source: 'sale' as const, type: 'expense' as const, category: row.type === 'supplier_payment' ? 'تسديد مورد' : row.category && row.category !== 'عام' ? row.category : 'مرتجع جزئي' }));
        const purchases = purchaseRows.map((row): Voucher => ({ source: 'sale' as const, id: `purchase-${row.id}`, type: 'expense' as const, amount: row.total_cost, description: [row.product_name, row.supplier_name].filter(Boolean).join(' · '), category: 'مشتريات نقدية', payment_method: 'نقداً', transaction_date: null, created_at: utc(row.created_at) }));
        sales = drawer.map((row): Voucher => ({ source: 'sale' as const, id: `sale-${row.id}`, type: 'receipt' as const, amount: Number(row.total_amount || 0) + Number(row.refunded_amount || 0), description: row.invoice_number, category: 'مبيعات نقدية', payment_method: 'نقداً', transaction_date: null, created_at: row.created_at }))
          .concat(drawer.filter(row => row.status === 'returned' && row.returned_at).map((row): Voucher => ({ source: 'sale' as const, id: `refund-${row.id}`, type: 'expense' as const, amount: row.total_amount, description: row.invoice_number, category: 'مرتجع نقدي', payment_method: 'نقداً', transaction_date: null, created_at: row.returned_at as string }))).concat(outflows, purchases);
        if (days) {
          for (const day of days) {
            for (const [key, category] of [['cash', 'مبيعات نقدية'], ['refunds', 'مرتجع نقدي'], ['purchases', 'مشتريات نقدية']] as const) {
              if (!day[key]) continue;
              sales.push({ source: 'sale', id: key + day.d, type: key === 'cash' ? 'receipt' : 'expense',
                amount: day[key], description: 'مجموع اليوم', category, payment_method: 'نقداً',
                transaction_date: day.d, created_at: day.d + 'T12:00:00+03:00' });
            }
          }
        }
      }
      // Cash box view lists only money that really moves the box (same rule as voucher_cash_sign in the DB); the expenses page keeps every method.
      const inBox = (v: { payment_method?: string | null }) => isExpenses || !v.payment_method?.trim() || ['نقداً', 'نقدي', 'نقدا', 'cash'].includes(v.payment_method.trim());
      // A newer period started its own load; drop this one.
      if (seq !== loadSeq.current) return;
      setVouchers([...own, ...legacy, ...sales].filter(inBox) as Voucher[]);
      setTreasuries(treasuryRows); setTreasuryId(current => current || treasuryRows[0]?.id || '');
      setParties(customerRows.map(item => ({ ...item, partyType: 'customer' })).concat(supplierRows.map(item => ({ ...item, partyType: 'supplier' }))));
      setLoadError('');
    } catch (failure) {
      if (seq !== loadSeq.current) return;
      setVouchers([]); setLoadError(friendlyError(failure, 'تعذر تحميل السندات')); soundEngine.playError();
    }
  }, [isExpenses, summaryOnly, organizationId, canCustomers, canSuppliers, startIso, endIso]);

  useEffect(() => {
    void loadVouchers();
  }, [loadVouchers]);
  useEffect(() => {
    const period = searchParams.get('period');
    const month = searchParams.get('month');
    if (period === 'today') setPeriod(createPeriodSelection(new Date(), 'daily'));
    else if (period === 'last_month') setPeriod(current => ({ ...current, mode: 'monthly', month: shiftMonthKey(monthKey(), -1) }));
    else if (period === 'custom') setPeriod(current => ({ ...current, mode: 'custom', startDate: searchParams.get('from') || today, endDate: searchParams.get('to') || today }));
    else if (period === 'all') setPeriod(current => ({ ...current, mode: 'all' }));
    else if (isMonthKey(month)) setPeriod(current => ({ ...current, mode: 'monthly', month }));
    const filter = searchParams.get('type');
    if (!isExpenses) { if (filter === 'expense' || filter === 'receipt' || filter === 'debt') setViewFilter(filter); else if (filter === 'all') setViewFilter('all'); }
    const action = searchParams.get('action');
    if (action === 'new-expense' || (action === 'new-receipt' && !isExpenses)) { requestId.current = crypto.randomUUID(); setForm(initialForm(action === 'new-receipt' ? 'receipt' : 'expense')); setShowForm(true); }
  }, [searchParams, today, isExpenses, setPeriod]);

  const startKey = range ? localDateKey(range.start) : '';
  const endKey = range ? localDateKey(range.end) : '';
  const partyName = useCallback((v: Voucher) => parties.find(party => party.id === v.account_id)?.name || (isDebtPayment(v) ? v.description?.slice(DEBT_NOTE_PREFIX.length).split(' · ')[0].trim() : '') || '', [parties]);
  const noteOf = (v: Voucher, name: string) => v.description && v.description !== v.category ? v.description.replace(isDebtPayment(v) ? (name && v.description.startsWith(`${DEBT_NOTE_PREFIX} ${name}`) ? `${DEBT_NOTE_PREFIX} ${name}` : DEBT_NOTE_PREFIX) : '', '').replace(/^[\s·]+/, '') : '';
  const treasuryName = useCallback((v: Voucher) => treasuries.find(item => item.id === v.treasury_id)?.name || '', [treasuries]);
  const periodVouchers = useMemo(() => vouchers.map(v => {
    if (!canCustomers && isDebtPayment(v)) return { ...v, description: DEBT_NOTE_PREFIX };
    if (!canSuppliers && v.category === 'تسديد مورد') return { ...v, description: null };
    return v;
  }).filter(voucher => {
    const date = valueDateKey(voucher.transaction_date || voucher.created_at);
    return (!isExpenses || voucher.type === 'expense') && (!range || (date >= startKey && date <= endKey));
  }).sort((a, b) => new Date(b.transaction_date || b.created_at).getTime() - new Date(a.transaction_date || a.created_at).getTime()), [endKey, isExpenses, range, startKey, vouchers, canCustomers, canSuppliers]);
  // The totals on top cover the whole period; the filter and the search only narrow the list.
  const filteredVouchers = useMemo(() => periodVouchers.filter(voucher => {
    if (viewFilter !== 'all' && !isExpenses && !(viewFilter === 'debt' ? isDebtPayment(voucher) : voucher.type === viewFilter)) return false;
    return `${voucher.id} ${categoryLabel(voucher)} ${partyName(voucher)} ${voucher.description || ''} ${voucher.payment_method || ''}`.toLowerCase().includes(search.trim().toLowerCase());
  }), [periodVouchers, isExpenses, partyName, search, viewFilter]);
  const shown = useShown(30, `${startKey}|${endKey}|${viewFilter}|${search}`);
  const totalOf = (list: Voucher[], type: Voucher['type']) => list.reduce((sum, voucher) => voucher.type === type ? sum + Number(voucher.amount || 0) : sum, 0);
  const dayTotals = useMemo(() => {
    const days = new Map<string, { receipt: number; expense: number }>();
    for (const voucher of filteredVouchers) {
      const key = valueDateKey(voucher.transaction_date || voucher.created_at);
      const day = days.get(key) || { receipt: 0, expense: 0 };
      day[voucher.type] += Number(voucher.amount || 0);
      days.set(key, day);
    }
    return days;
  }, [filteredVouchers]);
  const receiptTotal = totalOf(periodVouchers, 'receipt');
  const expenseTotal = totalOf(periodVouchers, 'expense');
  const netTotal = receiptTotal - expenseTotal;
  const byCategory = (type: Voucher['type']) => Object.entries(periodVouchers.reduce<Record<string, number>>((sums, voucher) => { if (voucher.type !== type) return sums; const key = categoryLabel(voucher) || UNSORTED; sums[key] = (sums[key] || 0) + Number(voucher.amount || 0); return sums; }, {})).sort((a, b) => b[1] - a[1]);
  const periodLabel = period.mode === 'all' ? 'كل الفترات' : period.mode === 'custom' ? `${period.startDate} — ${period.endDate}` : period.mode === 'monthly' ? monthFormatter.format(monthStart(period.month)) : period.mode === 'yearly' ? `عام ${period.year}` : period.date === today ? 'اليوم' : period.date;
  const numberLabel = (value: number) => amountFormatter.format(value);

  const saveVoucher = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (isSubmitting) return;
    const payer = form.type === 'receipt' ? partyId : '';
    if (payer && !parties.some(p => p.id === payer && p.partyType === 'customer')) {
      setPartyId('');
      setError('الطرف المختار لم يعد متاحاً. راجع السند قبل الحفظ.');
      return;
    }
    const amount = parseAmount(form.amount); if (amount <= 0) { setError('أدخل مبلغاً صحيحاً أكبر من صفر'); soundEngine.playError(); return; }
    setIsSubmitting(true); setError('');
    requestId.current ||= crypto.randomUUID();
    const payload: Record<string, unknown> = { id: requestId.current, type: form.type, amount, description: form.description.trim() || form.category, category: form.category, payment_method: form.paymentMethod, transaction_date: form.date, treasury_id: treasuryId || null, account_id: payer || null };
    if (organizationId) payload.organization_id = organizationId;
    try {
      const { error: saveError } = await supabase.from('vouchers').insert(payload);
      if (saveError?.code === '23505') {
        // The first press was saved but its answer never arrived.
        const { data: saved } = await supabase.from('vouchers').select('amount').eq('id', requestId.current).maybeSingle();
        if (Number(saved?.amount) !== amount) { requestId.current = crypto.randomUUID(); void loadVouchers(); throw new Error('المحاولة السابقة محفوظة بمبلغ مختلف. راجع القائمة قبل الحفظ مرة ثانية.'); }
      } else if (saveError) throw saveError;
      invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard'); soundEngine.playSave();
      requestId.current = ''; setForm(initialForm()); setPartyId(''); setShowForm(false);
      await loadVouchers();
    } catch (saveError) { console.error('voucher save failed', saveError); setError(friendlyError(saveError, 'تعذر حفظ السند')); soundEngine.playError(); } finally { setIsSubmitting(false); }
  };
  const printVoucher = (voucher: Voucher) => {
    const esc = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char] as string));
    const isReceipt = voucher.type === 'receipt';
    const title = isReceipt ? 'سند قبض' : 'سند صرف';
    const treasury = treasuryName(voucher);
    const logo = organization?.logo_url ? `<img class="logo" src="${esc(organization.logo_url)}" alt="" />` : '';
    const party = partyName(voucher);
    const rows: Array<[string, string]> = [['التصنيف', categoryLabel(voucher) || 'غير مصنّف'], ...(party ? [[isReceipt ? 'المستلَم منه' : 'المصروف له', party] as [string, string]] : []), ['طريقة الدفع', voucher.payment_method || 'نقدي'], ...(treasury ? [['الخزينة', treasury] as [string, string]] : []), ['البيان', noteOf(voucher, party) || '—']];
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
    if (!can('delete_records') || !canDrop(voucher)) return;
    if (!window.confirm(isDebtPayment(voucher) ? 'حذف سند تسديد الدين يرجّع المبلغ ديناً على الزبون ويخصمه من الصندوق. هل تريد الحذف؟' : 'هل أنت متأكد من حذف هذا السند؟')) return;
    setError('');
    const { error: deleteError } = await supabase.from(voucher.source === 'legacy' ? 'expenses' : 'vouchers').delete().eq('id', voucher.id);
    if (deleteError) { setError(friendlyError(deleteError, 'تعذر حذف السند')); soundEngine.playError(); return; }
    setVouchers(current => current.filter(item => item.id !== voucher.id)); invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard');
  };

  return <div dir="rtl" className="space-y-5 text-slate-100">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><div className="flex items-center gap-1"><h1 className="text-2xl font-bold">{isExpenses ? 'المصاريف' : 'حركة الصندوق'}</h1><HelpTip title={isExpenses ? 'المصاريف' : 'حركة الصندوق'}>{isExpenses ? 'سجّل مصاريف المتجر، مثل الإيجار. اختر الصندوق الذي دُفع منه المبلغ، ولا تسجّل نفس المصروف مرة ثانية كسند صرف.' : 'سند القبض يسجّل مبلغاً استلمته، وسند الصرف يسجّل مبلغاً دفعته. لتحصيل دين مرتبط بفاتورة استخدم قسم الديون والتحصيل حتى ينخفض رصيد الزبون.'}</HelpTip></div><p className="mt-1 text-sm text-slate-400">{isExpenses ? 'وين راحت مصاريف المحل بهذه الفترة.' : 'كل نقد دخل الصندوق أو طلع منه، يوم بيوم.'}</p></div><div className="flex flex-wrap gap-2">{!isExpenses && <Button type="button" variant="outline" onClick={() => openForm(initialForm('receipt'))}><ArrowDownLeft className="ml-2 h-4 w-4 text-emerald-400" aria-hidden /> قبض مبلغ</Button>}<Button type="button" onClick={() => openForm(initialForm('expense'))} className="bg-orange-500 text-white hover:bg-orange-400"><Plus className="ml-2 h-4 w-4" /> {isExpenses ? 'تسجيل مصروف' : 'صرف مبلغ'}</Button></div></header>
    {summarized && !isExpenses && <p className="text-sm text-orange-300">حركة البيع والمرتجعات والمشتريات معروضة كمجاميع يومية حسب صلاحياتك.</p>}
    {!showForm && (error || loadError) && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error || loadError}</p>}
    <PeriodNavigator className="p-2" value={period} onChange={setPeriod} />
    {isExpenses ? <section aria-label="المصاريف حسب التصنيف" className="grid gap-x-10 gap-y-4 rounded-2xl border border-white/[0.07] bg-[#141417] p-5 md:grid-cols-[14rem_1fr]">
      <div><p className="text-sm text-slate-400">مجموع المصاريف</p><p className="mt-1 text-2xl font-bold tabular-nums text-rose-300">{numberLabel(expenseTotal)} <span className="text-sm">{currencySymbol()}</span></p><p className="mt-1 text-xs text-slate-400">{periodVouchers.length.toLocaleString('en-US')} مصروف · {periodLabel}</p></div>
      <CategoryList rows={byCategory('expense')} total={expenseTotal} bars picked={search} onPick={setSearch} />
    </section> : <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الفترة">
      <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><p className="text-sm text-slate-400">دخل للصندوق</p><p className="mb-3 mt-1 text-2xl font-bold tabular-nums text-emerald-300">{numberLabel(receiptTotal)} <span className="text-sm">{currencySymbol()}</span></p><CategoryList rows={byCategory('receipt')} total={receiptTotal} picked={search} onPick={setSearch} /></div>
      <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><p className="text-sm text-slate-400">طلع من الصندوق</p><p className="mb-3 mt-1 text-2xl font-bold tabular-nums text-rose-300">{numberLabel(expenseTotal)} <span className="text-sm">{currencySymbol()}</span></p><CategoryList rows={byCategory('expense')} total={expenseTotal} picked={search} onPick={setSearch} /></div>
      <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5"><p className="text-sm text-slate-400">الفرق</p><p className={`mb-3 mt-1 text-2xl font-bold tabular-nums ${netTotal >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{netTotal < 0 && '-'}{numberLabel(Math.abs(netTotal))} <span className="text-sm">{currencySymbol()}</span></p><p className="text-sm leading-6 text-slate-400">{netTotal >= 0 ? 'دخل أكثر من اللي طلع' : 'طلع أكثر من اللي دخل'} بـ{periodLabel}. هذا مو رصيد الصندوق، الرصيد بصفحة <Link href="/dashboard/closing" className="font-semibold text-slate-200 underline underline-offset-4 hover:text-orange-300">تقفيل الصندوق</Link>.</p></div>
    </section>}
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.07] p-4">
        <div><h2 className="text-base font-semibold text-slate-100">{isExpenses ? 'سجل المصاريف' : 'سجل الحركات'}</h2><p className="mt-0.5 text-xs text-slate-400">{filteredVouchers.length.toLocaleString('en-US')} {isExpenses ? 'مصروف' : 'حركة'} · {periodLabel}</p></div>
        <div className="flex flex-wrap items-center gap-2">
          {!isExpenses && <div className="flex gap-1 rounded-xl border border-white/[0.07] bg-black/20 p-1">{([['all', 'الكل'], ['receipt', 'الداخل'], ['expense', 'الخارج'], ['debt', 'تسديدات الديون']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setViewFilter(value)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${viewFilter === value ? 'bg-orange-500 text-[#1A1209]' : 'text-slate-300 hover:bg-white/[0.06]'}`}>{label}</button>)}</div>}
          <div className="relative w-56"><Search className="pointer-events-none absolute right-3 top-2.5 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={isExpenses ? 'بحث بالتصنيف أو البيان' : 'بحث بالبيان'} className="h-9 border-white/[0.1] bg-[#18181B] pr-9 text-slate-100 placeholder:text-slate-500" /></div>
        </div>
      </div>
      {filteredVouchers.length === 0 ? <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center"><FileText className="h-10 w-10 text-slate-500" strokeWidth={1.5} /><h3 className="text-base font-semibold text-slate-100">لا توجد حركات مطابقة</h3><p className="text-sm text-slate-400">جرّب تغيير الفترة أو كلمة البحث</p></div> : <><div className="overflow-x-auto"><table className="w-full text-right text-sm">
        <thead><tr className="border-b border-white/[0.07] bg-[#1C1C20] text-xs text-slate-300"><th className="px-3 py-3 font-semibold sm:px-4">{isExpenses ? 'التصنيف' : 'الحركة'}</th><th className="hidden px-4 py-3 font-semibold sm:table-cell">البيان</th>{isExpenses && <><th className="hidden px-4 py-3 font-semibold md:table-cell">الدفع</th><th className="hidden px-4 py-3 font-semibold sm:table-cell">التاريخ</th></>}<th className="px-2 py-3 text-left font-semibold sm:px-4">المبلغ</th><th className="w-20 px-1 py-3 sm:w-24 sm:px-4"><span className="sr-only">الإجراءات</span></th></tr></thead>
        <tbody>{filteredVouchers.slice(0, shown.count).map((voucher, index, list) => {
          const name = partyName(voucher); const note = noteOf(voucher, name); const income = voucher.type === 'receipt';
          const label = categoryLabel(voucher) || UNSORTED;
          const date = voucher.transaction_date || voucher.created_at; const day = valueDateKey(date); const totals = dayTotals.get(day);
          const number = voucher.source === 'sale' ? '' : shortVoucherId(voucher.id);
          const treasury = treasuries.length > 1 ? treasuryName(voucher) : '';
          const text = <>{name && <span className="font-semibold text-slate-100">{name}</span>}{name && note && ' · '}{note}{!name && !note && '—'}</>;
          return <Fragment key={voucher.id}>
            {!isExpenses && (index === 0 || valueDateKey(list[index - 1].transaction_date || list[index - 1].created_at) !== day) && <tr className="border-b border-white/[0.07] bg-white/[0.04]"><td colSpan={4} className="px-3 py-2.5 sm:px-4"><div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1"><span className="font-bold text-slate-100">{dayFormatter.format(new Date(`${day}T12:00:00+03:00`))}</span><span className="flex gap-4 text-xs font-semibold tabular-nums">{!!totals?.receipt && <span className="text-emerald-300">دخل {numberLabel(totals.receipt)}</span>}{!!totals?.expense && <span className="text-rose-300">طلع {numberLabel(totals.expense)}</span>}</span></div></td></tr>}
            <tr className="border-b border-white/[0.05] transition-colors hover:bg-white/[0.035]">
              <td className="px-3 py-2.5 sm:px-4"><span className="flex items-center gap-2 font-semibold text-slate-100">{!isExpenses && (income ? <ArrowDownLeft className="h-4 w-4 shrink-0 text-emerald-400" aria-label="داخل" /> : <ArrowUpRight className="h-4 w-4 shrink-0 text-rose-400" aria-label="خارج" />)}{label}</span><span className="mt-0.5 block max-w-36 truncate text-xs text-slate-400 sm:hidden">{isExpenses && <span className="tabular-nums">{dateLabel(date)} · </span>}{text}</span></td>
              <td className="hidden px-4 py-2.5 text-slate-300 sm:table-cell"><span className="block max-w-sm truncate">{text}</span>{(number || treasury) && <span className="mt-0.5 block text-xs text-slate-500">{[treasury, number].filter(Boolean).join(' · ')}</span>}</td>
              {isExpenses && <><td className="hidden whitespace-nowrap px-4 py-2.5 text-slate-300 md:table-cell">{['cash', 'نقدي', 'نقدا', ''].includes((voucher.payment_method || '').trim()) ? 'نقداً' : voucher.payment_method}</td><td className="hidden whitespace-nowrap px-4 py-2.5 tabular-nums text-slate-300 sm:table-cell">{dateLabel(date)}</td></>}
              <td className={`whitespace-nowrap px-2 py-2.5 text-left font-bold tabular-nums sm:px-4 ${isExpenses ? 'text-slate-100' : income ? 'text-emerald-300' : 'text-rose-300'}`}>{!isExpenses && (income ? '+' : '-')}{numberLabel(Number(voucher.amount || 0))} <span className="text-xs font-normal text-slate-400">{currencySymbol()}</span></td>
              <td className="px-1 py-2.5 sm:px-4"><div className="flex justify-end sm:gap-1"><Button type="button" variant="ghost" size="icon" aria-label="طباعة السند" title="طباعة" onClick={() => printVoucher(voucher)}><Printer className="h-4 w-4" /></Button>{can('delete_records') && canDrop(voucher) && <Button type="button" variant="ghost" size="icon" aria-label="حذف السند" title="حذف" onClick={() => void deleteVoucher(voucher)}><Trash2 className="h-4 w-4" /></Button>}</div></td>
            </tr>
          </Fragment>;
        })}</tbody>
      </table></div>
      <ShowMore total={filteredVouchers.length} {...shown} />
      {(search.trim() || (!isExpenses && viewFilter !== 'all')) && <p className="flex flex-wrap justify-between gap-3 border-t border-white/[0.07] bg-[#18181B] px-4 py-3 text-sm font-semibold text-slate-200"><span>مجموع هذه النتائج</span><span className="flex gap-4 tabular-nums">{!isExpenses && viewFilter !== 'expense' && <span className="text-emerald-300">دخل {numberLabel(totalOf(filteredVouchers, 'receipt'))}</span>}{(isExpenses || viewFilter === 'all' || viewFilter === 'expense') && <span className="text-rose-300">{!isExpenses && 'طلع '}{numberLabel(totalOf(filteredVouchers, 'expense'))}</span>}</span></p>}</>}
    </section>
    {showForm && <div role="dialog" aria-modal="true" aria-labelledby="voucher-form-title" className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/70 p-4"><form onSubmit={saveVoucher} className="w-full max-w-2xl space-y-5 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl"><div className="flex items-center justify-between"><h2 id="voucher-form-title" className="text-xl font-bold">{form.type === 'receipt' ? 'قبض مبلغ (داخل)' : isExpenses ? 'تسجيل مصروف جديد' : 'صرف مبلغ (خارج)'}</h2><Button type="button" variant="ghost" size="icon" aria-label="إغلاق" onClick={() => { setError(''); setShowForm(false); }}><X className="h-4 w-4" /></Button></div><div className="grid gap-4 md:grid-cols-2"><label className="space-y-1 text-sm font-semibold">التصنيف<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>{categoriesFor(form.type).map(category => <option key={category}>{category}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">المبلغ ({currencySymbol()})<CurrencyInput placeholder="مثال: ١٥٠٬٠٠٠" value={form.amount} onValueChange={value => setForm({ ...form, amount: value })} required /></label><label className="space-y-1 text-sm font-semibold">التاريخ<Input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} required /></label>{form.type === 'receipt' && canCustomers && <label className="space-y-1 text-sm font-semibold">العميل<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={partyId} onChange={event => setPartyId(event.target.value)}><option value="">بدون عميل</option>{parties.filter(party => party.partyType === 'customer').map(party => <option key={party.id} value={party.id}>{party.name}</option>)}</select></label>}{treasuries.length > 1 && <label className="space-y-1 text-sm font-semibold">الصندوق<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={treasuryId} onChange={event => setTreasuryId(event.target.value)}>{treasuries.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}<label className="space-y-1 text-sm font-semibold">طريقة الدفع<select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal" value={form.paymentMethod} onChange={event => setForm({ ...form, paymentMethod: event.target.value })}>{paymentMethods.map(method => <option key={method}>{method}</option>)}</select></label><label className="space-y-1 text-sm font-semibold md:col-span-2">البيان / الملاحظات<textarea className="min-h-24 w-full rounded-xl border border-white/[0.07] bg-[#18181B] p-3 font-normal" placeholder="اكتب تفاصيل الحركة..." value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label></div>{error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm font-semibold text-rose-300">{error}</p>}<Button type="submit" disabled={isSubmitting} className={`w-full text-white ${form.type === 'receipt' ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-orange-500 hover:bg-orange-400'}`}>{isSubmitting ? 'جارٍ الحفظ...' : form.type === 'receipt' ? 'حفظ القبض' : isExpenses ? 'حفظ المصروف' : 'حفظ الصرف'}</Button></form></div>}
  </div>;
}
