'use client';
import HelpTip from '@/components/HelpTip';

import { friendlyError } from '@/lib/friendly-error';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, CheckCircle2, FileText, MessageCircle, Pencil, Plus, Printer, Search, Trash2, Wallet, X } from 'lucide-react';
import { exportToExcel } from '@/lib/export-excel';
import { useRouter, useSearchParams } from 'next/navigation';
import { currencySymbol, formatMoney, useCurrencySubscription } from '@/lib/currency';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { toast } from 'sonner';
import { invalidateCache } from '@/src/lib/fast-cache';
import { invoiceAccess } from "@/lib/staff-access";
import {CustomerShare} from '@/components/CustomerShare';
import { InstallmentList, installmentRows } from '@/components/InstallmentList';
import { useOrganization } from '@/components/organization-provider';
import { getReceivables, type ReceivableCustomer } from '@/src/lib/debts';
import { escapeHtml, printHtml } from '@/lib/print-engine';
import { baghdadDayKey, periodRange, periodSelectionLabel } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { voucherDateFilter } from '@/lib/reports';
import { catalogPages } from '@/lib/catalog-pages';
import { formatBaghdadDateTime } from '@/lib/date-format';

const money = (value: number) => formatMoney(value);
const dateLabel = (value: string | null) => value ? formatBaghdadDateTime(value).date : 'لا توجد حركة';

type CustomerDebt = ReceivableCustomer & { lastActivity: string | null };
type SupplierDebt = { id: string; name: string; phone: string | null; balance: number; created_at: string };
type Receipt = { id: string; amount: number | string; account_id: string | null; description: string | null; payment_method: string | null; transaction_date: string | null; created_at: string };
type Settlement = { voucherId: string; customerId: string | null; customerName: string; customerPhone: string | null; amount: number; remainingAfter: number };
type Tab = 'customers' | 'installments' | 'suppliers' | 'history';
const tabs: Tab[] = ['customers', 'installments', 'suppliers', 'history'];
type SortMode = 'amount' | 'recent';

export default function DebtsPage() {
  useCurrencySubscription();
  const router = useRouter();
  const { organizationId, profile, user, can } = useOrganization();
  const canEditInvoice = invoiceAccess(profile, user?.id).full && can('manage_finance');
  const asked = useSearchParams().get('tab') as Tab | null;
  const [tab, setTab] = useState<Tab>(asked && tabs.includes(asked) ? asked : 'customers');
  const [customers, setCustomers] = useState<CustomerDebt[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDebt[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('amount');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paymentCustomer, setPaymentCustomer] = useState<CustomerDebt | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('نقداً');
  const [paymentNote, setPaymentNote] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  // One id per open dialog: pressing again after a lost answer cannot record the money twice.
  const paymentRequest = useRef('');
  const [payingSupplier, setPayingSupplier] = useState<SupplierDebt | null>(null);
  const [supplierAmount, setSupplierAmount] = useState('');
  const [supplierMethod, setSupplierMethod] = useState('نقداً');
  const [savingSupplier, setSavingSupplier] = useState(false);
  const [paymentErrorMessage, setPaymentErrorMessage] = useState('');
  const [lastSettlement, setLastSettlement] = useState<Settlement | null>(null);
  const [statementCustomer, setStatementCustomer] = useState<CustomerDebt | null>(null);
  const [editingInvoice, setEditingInvoice] = useState<CustomerDebt['invoices'][number] | null>(null);
  const [cancellingInvoice, setCancellingInvoice] = useState<CustomerDebt['invoices'][number] | null>(null);
  const [deletingCustomer, setDeletingCustomer] = useState<CustomerDebt | null>(null);
  const [savingInvoice, setSavingInvoice] = useState(false);
  const [deletingCustomerRow, setDeletingCustomerRow] = useState(false);
  const [invoiceActionError, setInvoiceActionError] = useState('');
  useEffect(() => { if (!canEditInvoice) setEditingInvoice(null); }, [canEditInvoice]);
  const [editInvoiceForm, setEditInvoiceForm] = useState({ customerName: '', customerPhone: '', totalAmount: '', notes: '' });

  const [period] = useSharedPeriod();
  const loadSeq = useRef(0);
  const loadDebts = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    // Balances are always current; only the collected receipts follow the shared period.
    const range = periodRange(period);
    const supplierPage = (a: number, b: number) => {
      const query = supabase.from('suppliers').select('id, name, phone, balance, created_at').is('deleted_at', null).gt('balance', 0);
      return (organizationId ? query.eq('organization_id', organizationId) : query).order('balance', { ascending: false }).order('id').range(a, b);
    };
    const receiptPage = (a: number, b: number) => {
      let query = supabase.from('vouchers').select('id, amount, account_id, description, payment_method, transaction_date, created_at').eq('type', 'receipt')
        // Money taken while selling, or back from a supplier, is not a collected debt.
        .or('category.is.null,category.not.in.("دفعة فاتورة","مرتجع مشتريات")');
      if (range) query = query.or(voucherDateFilter(range.start.toISOString(), range.end.toISOString()));
      return (organizationId ? query.eq('organization_id', organizationId) : query).order('created_at', { ascending: false }).order('id').range(a, b);
    };
    try {
    const [receivablesResult, supplierResult, receiptsResult] = await Promise.all([getReceivables(organizationId), catalogPages(supplierPage), catalogPages(receiptPage)]);
    if (seq !== loadSeq.current) return;
    const queryError = supplierResult.error || receiptsResult.error;
    if (queryError) throw queryError;
    setCustomers(receivablesResult.customers.map(customer => ({ ...customer, lastActivity: customer.lastInvoiceDate })));
    setSuppliers(((supplierResult.data || []) as Array<{ id: string; name: string; phone: string | null; balance: number | string | null; created_at: string }>).map(supplier => ({ ...supplier, balance: Number(supplier.balance || 0) })));
    setReceipts((receiptsResult.data || []) as Receipt[]);
    } catch (failure) {
      if (seq === loadSeq.current) setError(friendlyError(failure, 'تعذر تحميل مركز التحصيل'));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [organizationId, period]);

  useEffect(() => { void loadDebts(); }, [loadDebts]);

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('ar');
    return customers.filter(customer => !query || `${customer.name} ${customer.phone || ''}`.toLocaleLowerCase('ar').includes(query)).sort((a, b) => sortMode === 'amount' ? b.balance - a.balance : new Date(b.lastActivity || 0).getTime() - new Date(a.lastActivity || 0).getTime());
  }, [customers, search, sortMode]);
  const filteredSuppliers = useMemo(() => suppliers.filter(supplier => !search.trim() || `${supplier.name} ${supplier.phone || ''}`.toLocaleLowerCase('ar').includes(search.trim().toLocaleLowerCase('ar'))), [search, suppliers]);
  const installments = useMemo(() => installmentRows(customers), [customers]);
  const lateCount = installments.filter(row => row.late > 0).length;
  const totalCustomerDebt = customers.reduce((sum, customer) => sum + customer.balance, 0);
  const totalSupplierDebt = suppliers.reduce((sum, supplier) => sum + supplier.balance, 0);
  const collectedThisMonth = receipts.reduce((sum, receipt) => sum + Number(receipt.amount || 0), 0);
  const parsedPaymentAmount = Number(paymentAmount.replace(/[٬،,\s]/g, '')) || 0;
  const filteredCustomerTotal = filteredCustomers.reduce((sum, customer) => sum + customer.balance, 0);

  const exportDebts = () => { void exportToExcel({ fileName: 'debts.xlsx', sheetName: 'الديون', title: 'قائمة الديون الآجلة', columns: [{ header: 'الزبون', key: 'name' }, { header: 'الهاتف', key: 'phone' }, { header: 'عدد الفواتير', key: 'invoiceCount', numeric: true }, { header: 'آخر حركة', key: 'lastActivity' }, { header: 'المتبقي', key: 'balance', numeric: true }], rows: filteredCustomers.map(customer => ({ name: customer.name, phone: customer.phone || '', invoiceCount: customer.invoiceCount, lastActivity: dateLabel(customer.lastActivity), balance: customer.balance })), summaryRow: { name: 'الإجمالي', phone: `${filteredCustomers.length} زبون`, invoiceCount: filteredCustomers.reduce((sum, customer) => sum + customer.invoiceCount, 0), lastActivity: '', balance: filteredCustomerTotal } }); };
  const printDebts = () => { const rows = filteredCustomers.map(customer => `<tr><td>${escapeHtml(customer.name)}</td><td>${escapeHtml(customer.phone || '—')}</td><td>${customer.invoiceCount}</td><td>${dateLabel(customer.lastActivity)}</td><td>${money(customer.balance)}</td></tr>`).join(''); void printHtml(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>قائمة الديون</title><style>body{font-family:Arial;padding:24px;color:#0f172a}h1{color:#0f766e}table{width:100%;border-collapse:collapse}th,td{border:1px solid #cbd5e1;padding:10px;text-align:right}th{background:#e2e8f0}</style></head><body><h1>قائمة الديون الآجلة</h1><p>عدد الزبائن: ${filteredCustomers.length} — الإجمالي: ${money(filteredCustomerTotal)}</p><table><thead><tr><th>الزبون</th><th>الهاتف</th><th>الفواتير</th><th>آخر حركة</th><th>المتبقي</th></tr></thead><tbody>${rows}</tbody></table></body></html>`, 'قائمة الديون'); };

  const openPayment = (customer: CustomerDebt) => {
    paymentRequest.current = crypto.randomUUID();
    setPaymentCustomer(customer); setPaymentAmount(''); setPaymentMethod('نقداً'); setPaymentNote(''); setPaymentErrorMessage(''); setLastSettlement(null);
  };

  const paySupplier = async () => {
    if (!payingSupplier || savingSupplier) return;
    const amount = Number(supplierAmount.replace(/[٬،,\s]/g, '')) || 0;
    if (amount <= 0) { toast.error('أدخل مبلغاً أكبر من صفر'); return; }
    if (amount > payingSupplier.balance + 0.01) { toast.error('المبلغ أكبر من دين المورد'); return; }
    setSavingSupplier(true);
    // The vouchers trigger lowers the supplier debt and, for cash, the cash box. Not an expense: the goods cost reaches profit when sold.
    const { error: payError } = await supabase.from('vouchers').insert({ id: paymentRequest.current, type: 'supplier_payment', amount, account_id: payingSupplier.id, category: 'تسديد مورد', description: `تسديد للمورد ${payingSupplier.name}`, payment_method: supplierMethod, transaction_date: baghdadDayKey() });
    setSavingSupplier(false);
    if (payError?.code === '23505') { toast.info('التسديد السابق محفوظ. راجع الرصيد قبل تسجيل دفعة ثانية.'); setPayingSupplier(null); await loadDebts(); return; }
    if (payError) { toast.error(friendlyError(payError, 'تعذر تسجيل التسديد')); return; }
    toast.success(`تم تسديد ${money(amount)} للمورد ${payingSupplier.name}`);
    setPayingSupplier(null);
    invalidateCache('finance'); invalidateCache('dashboard');
    await loadDebts();
  };

  const savePayment = async () => {
    if (!paymentCustomer || savingPayment) return;
    const amount = parsedPaymentAmount;
    if (!Number.isFinite(amount) || amount <= 0) { setPaymentErrorMessage('أدخل مبلغاً أكبر من صفر.'); toast.error('مبلغ الدفعة غير صحيح'); return; }
    setPaymentErrorMessage(''); setSavingPayment(true);
    try {
      const rpcResult = await supabase.rpc('record_debt_payment_by_invoice_ids', {
        p_invoice_ids: paymentCustomer.invoices.map(invoice => invoice.id),
        p_amount: amount,
        p_payment_method: paymentMethod,
        p_description: [`تحصيل دفعة من العميل ${paymentCustomer.name}`, paymentNote.trim()].filter(Boolean).join(' · '),
        p_request: paymentRequest.current,
      });
      if (rpcResult.error?.code === '23505') {
        // The first press was saved but its answer never arrived.
        toast.info('الدفعة السابقة محفوظة. راجع الرصيد قبل تسجيل دفعة ثانية.');
        setPaymentCustomer(null); invalidateCache('customers'); invalidateCache('finance'); invalidateCache('dashboard');
        await loadDebts();
        return;
      }
      if (rpcResult.error) throw rpcResult.error;
      const result = rpcResult.data as { voucher_id?: string; customer_id?: string | null; updated_invoice_count?: number; remaining_before?: number; remaining_after?: number } | null;
      const updatedRows = Number(result?.updated_invoice_count || 0);
      const remainingBefore = Number(result?.remaining_before);
      const remainingAfter = Number(result?.remaining_after);
      if (!result?.voucher_id || updatedRows <= 0 || !Number.isFinite(remainingBefore) || !Number.isFinite(remainingAfter) || remainingAfter > remainingBefore + 0.01 || Math.abs((remainingBefore - remainingAfter) - amount) > 0.01) {
        throw new Error('لم تؤكد قاعدة البيانات تحديث أي فاتورة أو نقص الرصيد فعلياً. لم يتم عرض نجاح العملية.');
      }
      const settlement: Settlement = { voucherId: result.voucher_id, customerId: result.customer_id || paymentCustomer.customerId, customerName: paymentCustomer.name, customerPhone: paymentCustomer.phone, amount, remainingAfter };
      setLastSettlement(settlement); invalidateCache('customers'); invalidateCache('finance'); invalidateCache('dashboard');
      await loadDebts();
      router.refresh();
      toast.success('تم تسجيل سند القبض وتحديث الفواتير والصندوق');
    } catch (paymentException) {
      const message = `تعذر تسجيل الدفعة: ${friendlyError(paymentException)}`;
      setPaymentErrorMessage(message); toast.error(message);
    } finally { setSavingPayment(false); }
  };

  const openInvoiceEditor = (invoice: CustomerDebt['invoices'][number]) => {
    setInvoiceActionError('');
    setEditingInvoice(invoice);
    setEditInvoiceForm({ customerName: invoice.customerName || statementCustomer?.name || '', customerPhone: invoice.customerPhone || statementCustomer?.phone || '', totalAmount: String(invoice.totalAmount), notes: '' });
  };

  const saveInvoiceEdit = async () => {
    if (!canEditInvoice || !editingInvoice || savingInvoice) return;
    const totalAmount = Number(editInvoiceForm.totalAmount.replace(/[٬،,\s]/g, ''));
    if (!Number.isFinite(totalAmount) || totalAmount < 0) { setInvoiceActionError('أدخل إجمالياً صحيحاً.'); return; }
    setSavingInvoice(true); setInvoiceActionError('');
    const { error } = await supabase.rpc('edit_debt_invoice_atomic', { p_invoice_id: editingInvoice.id, p_payload: { customer_name: editInvoiceForm.customerName, customer_phone: editInvoiceForm.customerPhone, total_amount: totalAmount, payment_type: 'credit', ...(editInvoiceForm.notes.trim() ? { notes: editInvoiceForm.notes.trim() } : {}) } });
    if (error) { setInvoiceActionError(friendlyError(error)); toast.error(`تعذر تعديل الدين: ${friendlyError(error)}`); setSavingInvoice(false); return; }
    setEditingInvoice(null); setSavingInvoice(false); invalidateCache('customers'); invalidateCache('dashboard'); await loadDebts();
    toast.success('تم تعديل الدين وتحديث الرصيد');
  };

  const deleteCustomerDebt = async () => {
    if (!deletingCustomer || deletingCustomerRow) return;
    setDeletingCustomerRow(true);
    try {
      const { data, error: deleteError } = await supabase.rpc('delete_customer_debt_permanently', { p_customer_id: deletingCustomer.customerId, p_invoice_ids: deletingCustomer.invoices.map(invoice => invoice.id) });
      if (deleteError) throw deleteError;
      const result = data as { deleted_invoice_count?: number } | null;
      if (Number(result?.deleted_invoice_count || 0) !== deletingCustomer.invoiceCount) throw new Error('لم تؤكد قاعدة البيانات حذف جميع الفواتير المرتبطة.');
      const deletedName = deletingCustomer.name;
      setDeletingCustomer(null);
      invalidateCache('customers'); invalidateCache('dashboard');
      await loadDebts();
      router.refresh();
      toast.success(`تم حذف دين ${deletedName} وفواتيره نهائياً`);
    } catch (deleteException) {
      toast.error(`تعذر حذف الدين نهائياً: ${friendlyError(deleteException)}`);
    } finally { setDeletingCustomerRow(false); }
  };

  const cancelInvoiceDebt = async () => {
    if (!cancellingInvoice || savingInvoice) return;
    setSavingInvoice(true); setInvoiceActionError('');
    const { error } = await supabase.rpc('cancel_debt_invoice_atomic', { p_invoice_id: cancellingInvoice.id, p_reason: 'إلغاء الدين من مركز الديون' });
    if (error) { setInvoiceActionError(friendlyError(error)); toast.error(`تعذر إلغاء الدين: ${friendlyError(error)}`); setSavingInvoice(false); return; }
    setCancellingInvoice(null); setSavingInvoice(false); invalidateCache('customers'); invalidateCache('dashboard'); await loadDebts();
    toast.success('تم إلغاء الدين مع حفظ الفاتورة في السجل');
  };

  const printReceipt = (settlement: Settlement) => {
    void printHtml(`<!doctype html><html dir="rtl"><head><meta charset="utf-8"><title>وصل قبض ${escapeHtml(settlement.voucherId.slice(0, 8))}</title><style>body{font-family:Arial,sans-serif;padding:32px;color:#0f172a}h1{color:#f97316}.box{border:1px solid #cbd5e1;border-radius:12px;padding:20px;margin:18px 0}strong{display:inline-block;min-width:150px}</style></head><body><h1>وصل قبض</h1><div class="box"><p><strong>رقم السند</strong>${escapeHtml(settlement.voucherId.slice(0, 8).toUpperCase())}</p><p><strong>العميل</strong>${escapeHtml(settlement.customerName)}</p><p><strong>المبلغ المقبوض</strong>${money(settlement.amount)}</p><p><strong>المتبقي</strong>${settlement.remainingAfter > 0 ? money(settlement.remainingAfter) : 'تم إغلاق الدين بالكامل ✓'}</p><p><strong>التاريخ</strong>${dateLabel(new Date().toISOString())}</p></div></body></html>`, 'وصل قبض');
  };

  const whatsappReceipt = (settlement: Settlement) => {
    if (!settlement.customerPhone) { toast.error('لا يوجد رقم هاتف محفوظ لهذا العميل'); return; }
    const message = `أهلاً ${settlement.customerName}، تم استلام ${money(settlement.amount)} اليوم. ${settlement.remainingAfter > 0 ? `المتبقي بذمتكم ${money(settlement.remainingAfter)}.` : 'تم إغلاق الدين بالكامل ✓'} شكراً لتعاملكم معنا.`;
    window.open(`https://wa.me/${normalizeCustomerPhone(settlement.customerPhone).replace(/^0/, '964')}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 md:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><div className="flex items-center gap-1"><h1 className="text-2xl font-bold">الديون والتحصيل</h1><HelpTip title="مركز الديون والتحصيل">اختر الزبون وراجع الفواتير غير المسدّدة. عند استلام دفعة، سجّل المبلغ وطريقة الدفع مرة واحدة ثم راجع الرصيد المتبقي. سقف الدين يحدد مقدار الدين المسموح للزبون.</HelpTip></div><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">تابع الأرصدة المتبقية، سجّل الدفعات، وراجع وصولات التحصيل من مكان واحد.</p></div><Link href="/dashboard/invoicing" className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-bold text-white"><Plus className="h-4 w-4" /> إنشاء فاتورة جديدة</Link></header>
    {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الديون"><Summary label="إجمالي الديون لنا" value={totalCustomerDebt} tone="orange" detail={`${customers.length.toLocaleString('en-US')} زبون مدين`} /><Summary label="إجمالي الديون علينا" value={totalSupplierDebt} tone="rose" detail={`${suppliers.length.toLocaleString('en-US')} مورد مستحق`} /><Summary label={`المحصّل — ${periodSelectionLabel(period)}`} value={collectedThisMonth} tone="emerald" detail="سندات قبض مسجلة" /></section>
    <section className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]"><div className="flex flex-wrap items-center gap-2 border-b border-white/[0.07] p-3"><TabButton active={tab === 'customers'} onClick={() => { setTab('customers'); setSearch(''); }}>ديون العملاء</TabButton>{(installments.length > 0 || tab === 'installments') && <TabButton active={tab === 'installments'} onClick={() => { setTab('installments'); setSearch(''); }}>الأقساط{lateCount > 0 && <span className="mr-1.5 rounded-full bg-rose-500 px-1.5 text-xs tabular-nums text-white" title="متأخرة">{lateCount}</span>}</TabButton>}<TabButton active={tab === 'suppliers'} onClick={() => { setTab('suppliers'); setSearch(''); }}>ديون الموردين</TabButton><TabButton active={tab === 'history'} onClick={() => { setTab('history'); setSearch(''); }}>سجل التحصيلات والديون المسدّدة</TabButton></div>
      {(tab === 'customers' || tab === 'suppliers') && <div className="flex flex-col gap-3 border-b border-white/[0.07] p-4 lg:flex-row lg:items-center lg:justify-between"><div className="relative w-full lg:max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={tab === 'customers' ? 'بحث باسم العميل أو الهاتف...' : 'بحث باسم المورد أو الهاتف...'} className="border-white/[0.07] bg-[#18181B] pr-10 text-slate-100" /></div><div className="flex flex-wrap gap-2">{tab === 'customers' && <><Button type="button" size="sm" variant="outline" onClick={exportDebts}><FileText className="h-4 w-4" /> تصدير Excel</Button><Button type="button" size="sm" variant="outline" onClick={printDebts} className="border-slate-500/30 text-slate-300"><Printer className="h-4 w-4" /> طباعة قائمة الديون</Button><button type="button" onClick={() => setSortMode(mode => mode === 'amount' ? 'recent' : 'amount')} className="inline-flex h-9 items-center gap-2 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 text-sm font-semibold text-slate-300"><ArrowDownUp className="h-4 w-4" />{sortMode === 'amount' ? 'الأعلى ديناً' : 'الأحدث'}</button></>}</div></div>}
      {tab === 'customers' && <CustomerTable customers={filteredCustomers} loading={loading} onPay={openPayment} onStatement={setStatementCustomer} onDelete={setDeletingCustomer} />}
      {tab === 'installments' && (installments.length ? <InstallmentList rows={installments} onPay={row => { openPayment({ ...row.customer, lastActivity: row.customer.lastInvoiceDate, invoices: [row.invoice], invoiceCount: 1, balance: row.invoice.remainingDebt }); setPaymentAmount(String(Math.max(row.late, row.next.left))); }} /> : <p className="px-6 py-16 text-center text-sm text-slate-400">{loading ? 'جاري التحميل...' : 'ما عندك أقساط مفتوحة. تگدر تقسّط الدين من شاشة البيع.'}</p>)}
      {tab === 'suppliers' && <SupplierTable canOpen={can('manage_purchases')} suppliers={filteredSuppliers} onPay={supplier => { paymentRequest.current = crypto.randomUUID(); setPayingSupplier(supplier); setSupplierAmount(''); setSupplierMethod('نقداً'); }} />}
      {tab === 'history' && <ReceiptHistory receipts={receipts} />}
    </section>
    {paymentCustomer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !savingPayment) setPaymentCustomer(null); }}><div className="w-full max-w-lg space-y-5 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-emerald-400">{lastSettlement ? 'تم تسجيل سند القبض' : 'تحصيل دفعة'}</p><h2 className="mt-1 text-xl font-bold">{lastSettlement?.customerName || paymentCustomer.name}</h2></div>{!savingPayment && <button type="button" aria-label="إغلاق" onClick={() => setPaymentCustomer(null)} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B]"><X className="h-5 w-5" /></button>}</div>
      {lastSettlement ? <div className="space-y-4"><div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm leading-8"><p><strong>رقم السند:</strong> {lastSettlement.voucherId.slice(0, 8).toUpperCase()}</p><p><strong>المبلغ المقبوض:</strong> {money(lastSettlement.amount)}</p><p><strong>المتبقي الجديد:</strong> {lastSettlement.remainingAfter > 0 ? money(lastSettlement.remainingAfter) : <span className="font-bold text-emerald-300">تم إغلاق الدين بالكامل ✓</span>}</p></div><div className="flex flex-wrap gap-2"><Button onClick={() => printReceipt(lastSettlement)} className="flex-1 bg-orange-600"><Printer className="h-4 w-4" /> طباعة وصل قبض</Button><Button onClick={() => whatsappReceipt(lastSettlement)} variant="outline" className="flex-1"><MessageCircle className="h-4 w-4" /> إرسال واتساب</Button></div><Button variant="outline" className="w-full" onClick={() => setPaymentCustomer(null)}>إغلاق</Button></div> : <form onSubmit={event => { event.preventDefault(); void savePayment(); }} className="space-y-5"><div className="rounded-xl border border-white/[0.07] bg-[#18181B] p-3 text-sm"><p>إجمالي المتبقي: <strong className="text-rose-300">{money(paymentCustomer.balance)}</strong></p><div className="mt-2 flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setPaymentAmount(String(paymentCustomer.balance))}>تسديد كامل المبلغ</Button><Button type="button" size="sm" variant="outline" onClick={() => setPaymentAmount(String(Math.floor(paymentCustomer.balance / 2)))}>نصف المبلغ</Button></div></div><label className="grid gap-1.5 text-sm font-semibold text-slate-300">مبلغ الدفعة ({currencySymbol()})<CurrencyInput value={paymentAmount} onValueChange={setPaymentAmount} required autoFocus placeholder="أدخل المبلغ" /></label><p className={`rounded-lg p-3 text-sm ${parsedPaymentAmount === paymentCustomer.balance ? 'bg-emerald-500/15 text-emerald-300' : 'bg-[#18181B] text-slate-300'}`}>{parsedPaymentAmount === paymentCustomer.balance ? 'سيتم إغلاق الدين بالكامل ✓' : `المتبقي بعد هذه الدفعة: ${money(Math.max(paymentCustomer.balance - parsedPaymentAmount, 0))}`}</p><label className="grid gap-1.5 text-sm font-semibold text-slate-300">طريقة الدفع<select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} className="h-10 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 font-normal text-slate-100"><option>نقداً</option><option>تحويل إلكتروني</option></select></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">ملاحظة اختيارية<textarea value={paymentNote} onChange={event => setPaymentNote(event.target.value)} rows={2} className="rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-normal text-slate-100" /></label>{paymentErrorMessage && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{paymentErrorMessage}</p>}<Button type="submit" disabled={savingPayment} className="w-full bg-emerald-600 text-white">{savingPayment ? 'جارٍ التسجيل والتحقق...' : 'تسجيل الدفعة'}</Button></form>}
    </div></div>}
    {statementCustomer && <StatementDrawer customer={statementCustomer} receipts={receipts.filter(receipt => receipt.account_id === statementCustomer.customerId)} onClose={() => setStatementCustomer(null)} onPay={() => { setStatementCustomer(null); openPayment(statementCustomer); }} onEdit={canEditInvoice ? openInvoiceEditor : undefined} onCancel={setCancellingInvoice} />}
    {canEditInvoice && editingInvoice && <InvoiceEditDialog invoice={editingInvoice} form={editInvoiceForm} saving={savingInvoice} error={invoiceActionError} onChange={setEditInvoiceForm} onClose={() => { if (!savingInvoice) setEditingInvoice(null); }} onSave={() => void saveInvoiceEdit()} />}
    {cancellingInvoice && <ConfirmCancelDialog invoice={cancellingInvoice} saving={savingInvoice} error={invoiceActionError} onClose={() => { if (!savingInvoice) { setCancellingInvoice(null); setInvoiceActionError(''); } }} onConfirm={() => void cancelInvoiceDebt()} />}
    {payingSupplier && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-labelledby="pay-supplier-title"><div className="w-full max-w-md space-y-4 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl" dir="rtl">
      <div className="flex items-start justify-between gap-3"><div><p className="text-sm text-slate-400">تسديد دين مورد</p><h2 id="pay-supplier-title" className="mt-1 text-lg font-bold">{payingSupplier.name}</h2><p className="mt-1 text-sm text-rose-300">المستحق: {money(payingSupplier.balance)}</p></div><button type="button" onClick={() => { if (!savingSupplier) setPayingSupplier(null); }} aria-label="إغلاق"><X className="h-5 w-5 text-slate-400" /></button></div>
      <label className="block text-sm text-slate-300">المبلغ المدفوع<CurrencyInput value={supplierAmount} onValueChange={setSupplierAmount} className="mt-1" /></label>
      <div className="flex gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setSupplierAmount(String(payingSupplier.balance))}>كامل المبلغ</Button><Button type="button" size="sm" variant="outline" onClick={() => setSupplierAmount(String(Math.round(payingSupplier.balance / 2)))}>النصف</Button></div>
      <label className="block text-sm text-slate-300">طريقة الدفع<select value={supplierMethod} onChange={event => setSupplierMethod(event.target.value)} className="mt-1 h-10 w-full rounded-xl border border-white/10 bg-[#18181B] px-3 text-sm">{['نقداً', 'بطاقة', 'تحويل مصرفي'].map(method => <option key={method} value={method}>{method === 'نقداً' ? 'نقداً (من الصندوق)' : method}</option>)}</select></label>
      <div className="flex justify-end gap-3"><Button type="button" variant="ghost" disabled={savingSupplier} onClick={() => setPayingSupplier(null)}>إلغاء</Button><Button type="button" disabled={savingSupplier} className="bg-rose-600 text-white hover:bg-rose-700" onClick={() => void paySupplier()}>{savingSupplier ? 'جارٍ الحفظ...' : 'تأكيد التسديد'}</Button></div>
    </div></div>}
    {deletingCustomer && <ConfirmDeleteCustomerDialog customer={deletingCustomer} saving={deletingCustomerRow} onClose={() => { if (!deletingCustomerRow) setDeletingCustomer(null); }} onConfirm={() => void deleteCustomerDebt()} />}
  </div>;
}

function Summary({ label, value, tone, detail }: { label: string; value: number; tone: 'orange' | 'rose' | 'emerald'; detail: string }) { const colors = { orange: 'text-orange-400 border-orange-500/30', rose: 'text-rose-400 border-rose-500/25', emerald: 'text-emerald-400 border-emerald-500/25' }; return <div className={`rounded-2xl border bg-[#141417] p-5 ${colors[tone]}`}><p className="text-sm text-slate-400">{label}</p><p className="mt-2 text-2xl font-bold tabular-nums">{money(value)}</p><p className="mt-1 text-xs text-slate-400">{detail}</p></div>; }
function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) { return <button type="button" onClick={onClick} className={`rounded-lg px-4 py-2 text-sm font-bold ${active ? 'bg-orange-500 text-white' : 'bg-[#18181B] text-slate-300 hover:text-white'}`}>{children}</button>; }
function CustomerTable({ customers, loading, onPay, onStatement, onDelete }: { customers: CustomerDebt[]; loading: boolean; onPay: (customer: CustomerDebt) => void; onStatement: (customer: CustomerDebt) => void; onDelete: (customer: CustomerDebt) => void }) { const total = customers.reduce((sum, customer) => sum + customer.balance, 0); return <div className="relative overflow-x-auto"><table className="w-full text-right text-sm lg:min-w-[1120px]"><thead className="bg-[#18181B] text-xs text-slate-300"><tr className="border-b border-white/[0.07]"><th className="px-4 py-3">الزبون</th><th className="hidden px-4 py-3 lg:table-cell">رقم الهاتف</th><th className="hidden px-4 py-3 lg:table-cell">الفواتير الآجلة</th><th className="hidden px-4 py-3 lg:table-cell">آخر حركة</th><th className="hidden px-4 py-3 lg:table-cell">المبلغ المتبقي</th><th className="px-4 py-3">الإجراءات</th></tr></thead><tbody>{!loading && customers.map(customer => { const ageDays = customer.lastActivity ? Math.max(0, Math.floor((Date.now() - new Date(customer.lastActivity).getTime()) / 86400000)) : 0; const ageTone = ageDays > 30 ? 'bg-rose-500/15 text-rose-300' : ageDays > 14 ? 'bg-amber-500/15 text-amber-300' : 'bg-slate-500/15 text-slate-400'; const reminder = `أهلاً ${customer.name}، نذكّركم بلطف بأن المبلغ المتبقي بذمتكم هو ${money(customer.balance)}. نرجو تسديده عند التمكن، وشكراً لتعاملكم معنا.`; return <tr key={customer.id} className="border-b border-white/[0.07] hover:bg-[#18181B]"><td className="px-4 py-4"><Link href={customer.customerId ? `/dashboard/customers/${customer.customerId}` : '/dashboard/customers'} className="font-bold hover:text-orange-300">{customer.name}</Link><span className="mt-1 block font-bold tabular-nums text-rose-400 lg:hidden">{money(customer.balance)}</span><span className="mt-1 block text-xs tabular-nums text-slate-400 lg:hidden">{dateLabel(customer.lastActivity)}</span></td><td className="hidden px-4 py-4 text-slate-300 lg:table-cell"><div className="flex items-center gap-2">{customer.phone || '—'}{customer.phone && <a href={`https://wa.me/${normalizeCustomerPhone(customer.phone).replace(/^0/, '964')}?text=${encodeURIComponent(reminder)}`} target="_blank" rel="noreferrer" aria-label={`تذكير واتساب ${customer.name}`} className="inline-flex rounded-lg p-1.5 text-emerald-300 hover:bg-emerald-500/15"><MessageCircle className="h-4 w-4" /></a>}</div></td><td className="hidden px-4 py-4 tabular-nums text-slate-300 lg:table-cell">{customer.invoiceCount.toLocaleString('en-US')}<div className="mt-1 max-w-xs truncate text-xs text-slate-500">{customer.invoices.map(invoice => invoice.invoiceNumber || invoice.id.slice(0, 8)).join('، ')}</div></td><td className="hidden px-4 py-4 text-slate-400 lg:table-cell"><div>{dateLabel(customer.lastActivity)}</div>{ageDays > 0 && <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${ageTone}`}>منذ {ageDays} يوم</span>}</td><td className="hidden px-4 py-4 font-bold tabular-nums text-rose-400 lg:table-cell">{money(customer.balance)}</td><td className="px-4 py-4"><div dir="ltr" className="flex flex-wrap justify-start gap-2">{customer.phone && <a href={`https://wa.me/${normalizeCustomerPhone(customer.phone).replace(/^0/, '964')}?text=${encodeURIComponent(reminder)}`} target="_blank" rel="noreferrer" aria-label={`تذكير واتساب ${customer.name}`} className="grid h-9 w-9 place-items-center rounded-lg text-emerald-300 hover:bg-emerald-500/15 lg:hidden"><MessageCircle className="h-4 w-4" /></a>}<Button dir="rtl" size="sm" variant="outline" onClick={() => onPay(customer)}><Wallet className="h-4 w-4" /> تسديد دفعة</Button><Button dir="rtl" size="sm" variant="outline" onClick={() => onStatement(customer)} className="border-sky-500/25 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25"><FileText className="h-4 w-4" /><span className="max-lg:sr-only">كشف الحساب</span></Button><Button dir="rtl" size="sm" variant="outline" aria-label={`حذف الدين نهائياً ${customer.name}`} onClick={() => onDelete(customer)} className="border-rose-500/25 bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"><Trash2 className="h-4 w-4" /><span className="sr-only">حذف الدين نهائياً</span></Button></div></td></tr>; })}</tbody>{!loading && customers.length > 0 && <tfoot><tr className="border-t-2 border-orange-500/30 bg-[#18181B] font-bold lg:hidden"><td className="px-4 py-3">الإجمالي · {customers.length} زبون</td><td className="px-4 py-3 text-left tabular-nums text-rose-300">{money(total)}</td></tr><tr className="hidden border-t-2 border-orange-500/30 bg-[#18181B] font-bold lg:table-row"><td className="px-4 py-3" colSpan={3}>الإجمالي الظاهر</td><td className="px-4 py-3 text-slate-300">{customers.length} زبون</td><td className="px-4 py-3 text-rose-300">{money(total)}</td><td className="px-4 py-3 text-slate-400">يتحدث مع البحث</td></tr></tfoot>}</table>{loading && <div className="px-6 py-16 text-center text-sm text-slate-400">جارٍ تحميل أرصدة العملاء...</div>}{!loading && customers.length === 0 && <div className="flex flex-col items-center gap-3 px-6 py-16 text-center"><CheckCircle2 className="h-12 w-12 text-emerald-400" /><h2 className="text-xl font-bold">ممتاز! لا توجد ديون متبقية حالياً</h2></div>}</div>; }
function SupplierTable({ suppliers, canOpen, onPay }: { suppliers: SupplierDebt[]; canOpen: boolean; onPay: (supplier: SupplierDebt) => void }) { return <div className="overflow-x-auto"><table className="w-full text-right text-sm sm:min-w-[700px]"><thead className="bg-[#18181B] text-xs text-slate-300"><tr><th className="px-4 py-3">المورد</th><th className="hidden px-4 py-3 sm:table-cell">رقم الهاتف</th><th className="hidden px-4 py-3 sm:table-cell">الرصيد المستحق</th><th className="px-4 py-3">الإجراء</th></tr></thead><tbody>{suppliers.map(supplier => <tr key={supplier.id} className="border-b border-white/[0.07]"><td className="px-4 py-4 font-bold">{supplier.name}<span className="mt-1 block tabular-nums text-rose-400 sm:hidden">{money(supplier.balance)}</span></td><td className="hidden px-4 py-4 text-slate-300 sm:table-cell">{supplier.phone || '—'}</td><td className="hidden px-4 py-4 font-bold text-rose-400 sm:table-cell">{money(supplier.balance)}</td><td className="px-4 py-4"><div className="flex flex-wrap items-center gap-3"><Button type="button" size="sm" onClick={() => onPay(supplier)} className="primary-action bg-rose-600 text-white hover:bg-rose-700">تسديد للمورد</Button>{canOpen && <Link href={`/dashboard/purchases/suppliers/statement?id=${supplier.id}`} className="text-slate-300 hover:text-orange-300 hover:underline">كشف الحساب</Link>}</div></td></tr>)}</tbody></table>{suppliers.length === 0 && <div className="px-6 py-16 text-center text-sm text-slate-400">لا توجد ديون موردين مسجلة حالياً.</div>}</div>; }
function ReceiptHistory({ receipts }: { receipts: Receipt[] }) { return <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-right text-sm"><thead className="bg-[#18181B] text-xs text-slate-300"><tr><th className="px-4 py-3">رقم السند</th><th className="px-4 py-3">التاريخ</th><th className="px-4 py-3">المبلغ</th><th className="px-4 py-3">طريقة الدفع</th><th className="px-4 py-3">الوصف</th></tr></thead><tbody>{receipts.map(receipt => <tr key={receipt.id} className="border-b border-white/[0.07]"><td className="px-4 py-4 font-mono">{receipt.id.slice(0, 8).toUpperCase()}</td><td className="px-4 py-4">{dateLabel(receipt.transaction_date || receipt.created_at)}</td><td className="px-4 py-4 font-bold text-emerald-300">{money(Number(receipt.amount || 0))}</td><td className="px-4 py-4">{receipt.payment_method || '—'}</td><td className="px-4 py-4 text-slate-400">{receipt.description || 'تحصيل دفعة'}</td></tr>)}</tbody></table>{receipts.length === 0 && <div className="px-6 py-16 text-center text-sm text-slate-400">لا توجد سندات قبض في هذه الفترة.</div>}</div>; }
function StatementDrawer({ customer, receipts, onClose, onPay, onEdit, onCancel }: { customer: CustomerDebt; receipts: Receipt[]; onClose: () => void; onPay: () => void; onEdit?: (invoice: CustomerDebt['invoices'][number]) => void; onCancel: (invoice: CustomerDebt['invoices'][number]) => void }) { return <div className="fixed inset-0 z-40 bg-slate-950/70" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="mr-auto h-full w-full max-w-2xl overflow-y-auto border-l border-white/[0.07] bg-[#141417] p-6 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-sm text-orange-400">كشف الحساب</p><h2 className="text-2xl font-bold">{customer.name}</h2><p className="mt-1 text-sm text-slate-400">{customer.invoiceCount} فاتورة · المتبقي: <strong className="text-rose-300">{money(customer.balance)}</strong></p></div><button type="button" aria-label="إغلاق" onClick={onClose} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B]"><X /></button></div><CustomerShare key={customer.id} id={customer.customerId}/><Button onClick={onPay} className="mt-5 w-full bg-emerald-600 shadow-[0_8px_24px_rgba(16,185,129,0.15)] hover:bg-emerald-500"><Wallet className="h-4 w-4" /> تسديد دفعة</Button><h3 className="mb-2 mt-7 font-bold">الفواتير الآجلة</h3><div className="space-y-3">{customer.invoices.map(invoice => <div key={invoice.id} className="rounded-xl border border-white/[0.07] bg-[#18181B] p-3 text-sm"><div className="flex items-start justify-between gap-3"><div><strong>{invoice.invoiceNumber || invoice.id.slice(0, 8)}</strong><p className="mt-1 text-xs text-slate-400">{dateLabel(invoice.createdAt)}</p></div><div className="text-left"><p className="font-bold text-rose-300">{money(invoice.remainingDebt)}</p>{!invoice.isOld && <p className="text-xs text-slate-500">من {money(invoice.totalAmount)}</p>}</div></div><div dir="ltr" className="mt-3 flex flex-wrap justify-start gap-2 border-t border-white/[0.07] pt-3">{onEdit && !invoice.isOld && <Button dir="rtl" type="button" size="sm" variant="outline" onClick={() => onEdit(invoice)} className="border-sky-500/30 text-sky-300 hover:bg-sky-500/10"><Pencil className="h-3.5 w-3.5" /> تعديل الفاتورة</Button>}<Button dir="rtl" type="button" size="sm" variant="outline" onClick={() => onCancel(invoice)} className="border-rose-500/30 text-rose-300 hover:border-rose-400 hover:bg-rose-500/10"><Trash2 className="h-3.5 w-3.5" /> إلغاء الدين</Button></div></div>)}</div><h3 className="mb-2 mt-7 font-bold">دفعات التسديد السابقة</h3><div className="space-y-2">{receipts.map(receipt => <div key={receipt.id} className="flex justify-between rounded-xl border border-white/[0.07] p-3 text-sm"><span>{dateLabel(receipt.transaction_date || receipt.created_at)}</span><strong className="text-emerald-300">{money(Number(receipt.amount || 0))}</strong></div>)}{receipts.length === 0 && <p className="text-sm text-slate-400">لا توجد دفعات مرتبطة بهذا العميل.</p>}</div></aside></div>; }

function InvoiceEditDialog({ invoice, form, saving, error, onChange, onClose, onSave }: { invoice: CustomerDebt['invoices'][number]; form: { customerName: string; customerPhone: string; totalAmount: string; notes: string }; saving: boolean; error: string; onChange: (form: { customerName: string; customerPhone: string; totalAmount: string; notes: string }) => void; onClose: () => void; onSave: () => void }) { return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"><div className="w-full max-w-lg space-y-5 rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl" dir="rtl"><div className="flex items-start justify-between gap-3"><div><p className="text-sm text-orange-400">تعديل الدين</p><h2 className="text-xl font-bold">{invoice.invoiceNumber || invoice.id.slice(0, 8)}</h2></div><button type="button" aria-label="إغلاق" onClick={onClose} disabled={saving} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B]"><X /></button></div><div className="grid gap-3 sm:grid-cols-2"><label className="grid gap-1 text-sm font-semibold text-slate-300">اسم العميل<Input value={form.customerName} onChange={event => onChange({ ...form, customerName: event.target.value })} className="border-white/[0.07] bg-[#18181B] text-slate-100" /></label><label className="grid gap-1 text-sm font-semibold text-slate-300">رقم الهاتف<Input value={form.customerPhone} onChange={event => onChange({ ...form, customerPhone: event.target.value })} className="border-white/[0.07] bg-[#18181B] text-slate-100" /></label><label className="grid gap-1 text-sm font-semibold text-slate-300">الإجمالي<CurrencyInput value={form.totalAmount} onValueChange={value => onChange({ ...form, totalAmount: value })} /></label></div><label className="grid gap-1 text-sm font-semibold text-slate-300">ملاحظة (اتركها فارغة للإبقاء على الملاحظة الحالية)<textarea value={form.notes} onChange={event => onChange({ ...form, notes: event.target.value })} rows={3} className="rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-slate-100" /></label>{error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}<div className="flex gap-2"><Button type="button" variant="outline" onClick={onClose} disabled={saving} className="flex-1">إلغاء</Button><Button type="button" onClick={onSave} disabled={saving} className="flex-1 bg-orange-500 text-white hover:bg-orange-600">{saving ? 'جارٍ الحفظ...' : 'حفظ التعديل'}</Button></div></div></div>; }

function ConfirmCancelDialog({ invoice, saving, error, onClose, onConfirm }: { invoice: CustomerDebt['invoices'][number]; saving: boolean; error: string; onClose: () => void; onConfirm: () => void }) { return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"><div className="w-full max-w-md space-y-5 rounded-2xl border border-rose-500/30 bg-[#141417] p-6 shadow-2xl" dir="rtl"><div className="flex items-start justify-between"><div><p className="text-sm font-bold text-rose-300">إلغاء الدين</p><h2 className="mt-1 text-xl font-bold">{invoice.invoiceNumber || invoice.id.slice(0, 8)}</h2></div><button type="button" aria-label="إغلاق" onClick={onClose} disabled={saving} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B]"><X /></button></div><p className="text-sm leading-7 text-slate-300">سيتم تصفير المتبقي <strong className="text-rose-300">{money(invoice.remainingDebt)}</strong> مع إبقاء الفاتورة وتفاصيلها في السجل. لن يتم حذف الفاتورة.</p>{error && <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}<div className="flex gap-2"><Button type="button" variant="outline" onClick={onClose} disabled={saving} className="flex-1">رجوع</Button><Button type="button" onClick={onConfirm} disabled={saving} className="flex-1 bg-rose-600 text-white hover:bg-rose-700">{saving ? 'جارٍ الإلغاء...' : 'تأكيد إلغاء الدين'}</Button></div></div></div>; }

function ConfirmDeleteCustomerDialog({ customer, saving, onClose, onConfirm }: { customer: CustomerDebt; saving: boolean; onClose: () => void; onConfirm: () => void }) { return <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 p-4 backdrop-blur-sm" role="dialog" aria-modal="true"><div className="w-full max-w-md space-y-5 rounded-2xl border border-rose-500/35 bg-[#141417] p-6 shadow-2xl" dir="rtl"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-rose-300">حذف الدين نهائياً</p><h2 className="mt-1 text-xl font-bold">{customer.name}</h2></div><button type="button" aria-label="إغلاق" onClick={onClose} disabled={saving} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B]"><X /></button></div><div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-4 text-sm leading-7 text-slate-200"><p>سيتم حذف <strong>{customer.invoiceCount} فاتورة آجلة</strong> بمبلغ متبقٍ قدره <strong className="text-rose-300">{money(customer.balance)}</strong>.</p><p className="mt-2 font-bold text-rose-300">هذا الحذف نهائي ولا يمكن التراجع عنه، وستُحذف تفاصيل الفواتير المرتبطة أيضاً.</p></div><div className="flex gap-2"><Button type="button" variant="outline" onClick={onClose} disabled={saving} className="flex-1">إلغاء</Button><Button type="button" onClick={onConfirm} disabled={saving} className="flex-1 bg-rose-600 text-white hover:bg-rose-700">{saving ? 'جارٍ الحذف...' : 'تأكيد الحذف النهائي'}</Button></div></div></div>; }
