'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, CheckCircle2, FileText, MessageCircle, Plus, Printer, Search, Wallet, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { toast } from 'sonner';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useOrganization } from '@/components/organization-provider';
import { getReceivables, type ReceivableCustomer } from '@/src/lib/debts';

const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit' });
const money = (value: number) => `${numberFormatter.format(Math.round(value))} ${currencySymbol()}`;
const dateLabel = (value: string | null) => value ? dateFormatter.format(new Date(value)) : 'لا توجد حركة';

type CustomerDebt = ReceivableCustomer & { lastActivity: string | null };
type SupplierDebt = { id: string; name: string; phone: string | null; balance: number; created_at: string };
type Receipt = { id: string; amount: number | string; account_id: string | null; description: string | null; payment_method: string | null; transaction_date: string | null; created_at: string };
type Settlement = { voucherId: string; customerId: string | null; customerName: string; customerPhone: string | null; amount: number; remainingAfter: number };
type Tab = 'customers' | 'suppliers' | 'history';
type SortMode = 'amount' | 'recent';

export default function DebtsPage() {
  useCurrencySubscription();
  const router = useRouter();
  const { organizationId } = useOrganization();
  const [tab, setTab] = useState<Tab>('customers');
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
  const [paymentErrorMessage, setPaymentErrorMessage] = useState('');
  const [lastSettlement, setLastSettlement] = useState<Settlement | null>(null);
  const [statementCustomer, setStatementCustomer] = useState<CustomerDebt | null>(null);

  const loadDebts = useCallback(async () => {
    setLoading(true);
    setError('');
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const receivablesPromise = getReceivables(organizationId);
    let supplierQuery = supabase.from('suppliers').select('id, name, phone, balance, created_at').is('deleted_at', null).gt('balance', 0).order('balance', { ascending: false });
    let receiptsQuery = supabase.from('vouchers').select('id, amount, account_id, description, payment_method, transaction_date, created_at').eq('type', 'receipt').gte('created_at', monthStart.toISOString()).order('created_at', { ascending: false });
    if (organizationId) { supplierQuery = supplierQuery.eq('organization_id', organizationId); receiptsQuery = receiptsQuery.eq('organization_id', organizationId); }
    const [receivablesResult, supplierResult, receiptsResult] = await Promise.all([receivablesPromise, supplierQuery, receiptsQuery]);
    const queryError = supplierResult.error || receiptsResult.error;
    if (queryError) { setError(`تعذر تحميل مركز التحصيل: ${queryError.message}`); setLoading(false); return; }
    setCustomers(receivablesResult.customers.map(customer => ({ ...customer, lastActivity: customer.lastInvoiceDate })));
    setSuppliers(((supplierResult.data || []) as Array<{ id: string; name: string; phone: string | null; balance: number | string | null; created_at: string }>).map(supplier => ({ ...supplier, balance: Number(supplier.balance || 0) })));
    setReceipts((receiptsResult.data || []) as Receipt[]);
    setLoading(false);
  }, [organizationId]);

  useEffect(() => { void loadDebts(); }, [loadDebts]);

  const filteredCustomers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('ar');
    return customers.filter(customer => !query || `${customer.name} ${customer.phone || ''}`.toLocaleLowerCase('ar').includes(query)).sort((a, b) => sortMode === 'amount' ? b.balance - a.balance : new Date(b.lastActivity || 0).getTime() - new Date(a.lastActivity || 0).getTime());
  }, [customers, search, sortMode]);
  const filteredSuppliers = useMemo(() => suppliers.filter(supplier => !search.trim() || `${supplier.name} ${supplier.phone || ''}`.toLocaleLowerCase('ar').includes(search.trim().toLocaleLowerCase('ar'))), [search, suppliers]);
  const totalCustomerDebt = customers.reduce((sum, customer) => sum + customer.balance, 0);
  const totalSupplierDebt = suppliers.reduce((sum, supplier) => sum + supplier.balance, 0);
  const collectedThisMonth = receipts.reduce((sum, receipt) => sum + Number(receipt.amount || 0), 0);
  const parsedPaymentAmount = Number(paymentAmount.replace(/[٬،,\s]/g, '')) || 0;

  const openPayment = (customer: CustomerDebt) => {
    setPaymentCustomer(customer); setPaymentAmount(String(customer.balance)); setPaymentMethod('نقداً'); setPaymentNote(''); setPaymentErrorMessage(''); setLastSettlement(null);
  };

  const savePayment = async () => {
    if (!paymentCustomer || savingPayment) return;
    const amount = parsedPaymentAmount;
    if (!Number.isFinite(amount) || amount <= 0) { setPaymentErrorMessage('أدخل مبلغاً أكبر من صفر.'); toast.error('مبلغ الدفعة غير صحيح'); return; }
    setPaymentErrorMessage(''); setSavingPayment(true);
    try {
      const rpcResult = paymentCustomer.customerId
        ? await supabase.rpc('record_customer_debt_payment', { p_customer_id: paymentCustomer.customerId, p_amount: amount, p_payment_method: paymentMethod, p_description: paymentNote.trim() || `تحصيل دفعة من العميل ${paymentCustomer.name}` })
        : await supabase.rpc('record_legacy_debt_payment', { p_customer_name: paymentCustomer.name, p_customer_phone: paymentCustomer.phone, p_amount: amount, p_payment_method: paymentMethod, p_description: paymentNote.trim() || `تحصيل دفعة من العميل ${paymentCustomer.name}` });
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
      await loadDebts(); router.refresh();
      toast.success('تم تسجيل سند القبض وتحديث الفواتير والصندوق');
    } catch (paymentException) {
      const paymentError = paymentException as { message?: string; details?: string; hint?: string; code?: string };
      const detail = [paymentError.message, paymentError.details, paymentError.hint].filter(Boolean).join(' — ');
      const message = `تعذر تسجيل الدفعة${paymentError.code ? ` [${paymentError.code}]` : ''}: ${detail || (paymentException instanceof Error ? paymentException.message : String(paymentException) || 'خطأ غير معروف من Supabase')}`;
      setPaymentErrorMessage(message); toast.error(message);
    } finally { setSavingPayment(false); }
  };

  const printReceipt = (settlement: Settlement) => {
    const receiptWindow = window.open('', '_blank', 'width=760,height=900');
    if (!receiptWindow) { toast.error('اسمح بالنوافذ المنبثقة لطباعة الوصل'); return; }
    receiptWindow.document.write(`<html dir="rtl"><head><title>وصل قبض ${settlement.voucherId.slice(0, 8)}</title><style>body{font-family:Arial,sans-serif;padding:32px;color:#0f172a}h1{color:#f97316}.box{border:1px solid #cbd5e1;border-radius:12px;padding:20px;margin:18px 0}strong{display:inline-block;min-width:150px}button{padding:10px 18px;background:#f97316;color:#fff;border:0;border-radius:8px}@media print{button{display:none}}</style></head><body><h1>وصل قبض</h1><div class="box"><p><strong>رقم السند</strong>${settlement.voucherId.slice(0, 8).toUpperCase()}</p><p><strong>العميل</strong>${settlement.customerName}</p><p><strong>المبلغ المقبوض</strong>${money(settlement.amount)}</p><p><strong>المتبقي</strong>${settlement.remainingAfter > 0 ? money(settlement.remainingAfter) : 'تم إغلاق الدين بالكامل ✓'}</p><p><strong>التاريخ</strong>${dateLabel(new Date().toISOString())}</p></div><button onclick="window.print()">طباعة</button></body></html>`);
    receiptWindow.document.close();
  };

  const whatsappReceipt = (settlement: Settlement) => {
    if (!settlement.customerPhone) { toast.error('لا يوجد رقم هاتف محفوظ لهذا العميل'); return; }
    const message = `أهلاً ${settlement.customerName}، تم استلام ${money(settlement.amount)} اليوم. ${settlement.remainingAfter > 0 ? `المتبقي بذمتكم ${money(settlement.remainingAfter)}.` : 'تم إغلاق الدين بالكامل ✓'} شكراً لتعاملكم معنا.`;
    window.open(`https://wa.me/${normalizeCustomerPhone(settlement.customerPhone).replace(/^0/, '964')}?text=${encodeURIComponent(message)}`, '_blank', 'noopener,noreferrer');
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#0B1120] p-4 text-slate-100 md:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-1 text-sm font-bold text-orange-400">المالية والتحصيل</p><h1 className="text-3xl font-bold">مركز الديون والتحصيل</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">تابع الأرصدة المتبقية، سجّل الدفعات، وراجع وصولات التحصيل من مكان واحد.</p></div><Link href="/dashboard/invoicing" className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-bold text-white"><Plus className="h-4 w-4" /> إنشاء فاتورة جديدة</Link></header>
    {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
    <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الديون"><Summary label="إجمالي الديون لنا" value={totalCustomerDebt} tone="orange" detail={`${customers.length.toLocaleString('en-US')} زبون مدين`} /><Summary label="إجمالي الديون علينا" value={totalSupplierDebt} tone="rose" detail={`${suppliers.length.toLocaleString('en-US')} مورد مستحق`} /><Summary label="المحصّل هذا الشهر" value={collectedThisMonth} tone="emerald" detail="سندات قبض مسجلة" /></section>
    <section className="overflow-hidden rounded-2xl border border-[#263752] bg-[#111C2E]"><div className="flex flex-wrap items-center gap-2 border-b border-[#263752] p-3"><TabButton active={tab === 'customers'} onClick={() => { setTab('customers'); setSearch(''); }}>ديون العملاء</TabButton><TabButton active={tab === 'suppliers'} onClick={() => { setTab('suppliers'); setSearch(''); }}>ديون الموردين</TabButton><TabButton active={tab === 'history'} onClick={() => { setTab('history'); setSearch(''); }}>سجل التحصيلات والديون المسدّدة</TabButton></div>
      {tab !== 'history' && <div className="flex flex-col gap-3 border-b border-[#263752] p-4 lg:flex-row lg:items-center lg:justify-between"><div className="relative w-full lg:max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={tab === 'customers' ? 'بحث باسم العميل أو الهاتف...' : 'بحث باسم المورد أو الهاتف...'} className="border-[#263752] bg-[#18263D] pr-10 text-slate-100" /></div>{tab === 'customers' && <button type="button" onClick={() => setSortMode(mode => mode === 'amount' ? 'recent' : 'amount')} className="inline-flex h-10 items-center gap-2 self-start rounded-xl border border-[#263752] bg-[#18263D] px-3 text-sm font-semibold text-slate-300"><ArrowDownUp className="h-4 w-4" />{sortMode === 'amount' ? 'الأعلى ديناً' : 'الأحدث'}</button>}</div>}
      {tab === 'customers' && <CustomerTable customers={filteredCustomers} loading={loading} onPay={openPayment} onStatement={setStatementCustomer} />}
      {tab === 'suppliers' && <SupplierTable suppliers={filteredSuppliers} />}
      {tab === 'history' && <ReceiptHistory receipts={receipts} />}
    </section>
    {paymentCustomer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !savingPayment) setPaymentCustomer(null); }}><div className="w-full max-w-lg space-y-5 rounded-2xl border border-[#263752] bg-[#111C2E] p-6 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-emerald-400">{lastSettlement ? 'تم تسجيل سند القبض' : 'تحصيل دفعة'}</p><h2 className="mt-1 text-xl font-bold">{lastSettlement?.customerName || paymentCustomer.name}</h2></div>{!savingPayment && <button type="button" aria-label="إغلاق" onClick={() => setPaymentCustomer(null)} className="rounded-lg p-2 text-slate-400 hover:bg-[#18263D]"><X className="h-5 w-5" /></button>}</div>
      {lastSettlement ? <div className="space-y-4"><div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm leading-8"><p><strong>رقم السند:</strong> {lastSettlement.voucherId.slice(0, 8).toUpperCase()}</p><p><strong>المبلغ المقبوض:</strong> {money(lastSettlement.amount)}</p><p><strong>المتبقي الجديد:</strong> {lastSettlement.remainingAfter > 0 ? money(lastSettlement.remainingAfter) : <span className="font-bold text-emerald-300">تم إغلاق الدين بالكامل ✓</span>}</p></div><div className="flex flex-wrap gap-2"><Button onClick={() => printReceipt(lastSettlement)} className="flex-1 bg-orange-600"><Printer className="h-4 w-4" /> طباعة وصل قبض</Button><Button onClick={() => whatsappReceipt(lastSettlement)} variant="outline" className="flex-1"><MessageCircle className="h-4 w-4" /> إرسال واتساب</Button></div><Button variant="outline" className="w-full" onClick={() => setPaymentCustomer(null)}>إغلاق</Button></div> : <form onSubmit={event => { event.preventDefault(); void savePayment(); }} className="space-y-5"><div className="rounded-xl border border-[#263752] bg-[#18263D] p-3 text-sm"><p>إجمالي المتبقي: <strong className="text-rose-300">{money(paymentCustomer.balance)}</strong></p><div className="mt-2 flex flex-wrap gap-2"><Button type="button" size="sm" variant="outline" onClick={() => setPaymentAmount(String(paymentCustomer.balance))}>تسديد كامل المبلغ</Button><Button type="button" size="sm" variant="outline" onClick={() => setPaymentAmount(String(Math.floor(paymentCustomer.balance / 2)))}>نصف المبلغ</Button></div></div><label className="grid gap-1.5 text-sm font-semibold text-slate-300">مبلغ الدفعة ({currencySymbol()})<CurrencyInput value={paymentAmount} onValueChange={setPaymentAmount} required autoFocus placeholder="أدخل المبلغ" /></label><p className={`rounded-lg p-3 text-sm ${parsedPaymentAmount === paymentCustomer.balance ? 'bg-emerald-500/15 text-emerald-300' : 'bg-[#18263D] text-slate-300'}`}>{parsedPaymentAmount === paymentCustomer.balance ? 'سيتم إغلاق الدين بالكامل ✓' : `المتبقي بعد هذه الدفعة: ${money(Math.max(paymentCustomer.balance - parsedPaymentAmount, 0))}`}</p><label className="grid gap-1.5 text-sm font-semibold text-slate-300">طريقة الدفع<select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} className="h-10 rounded-xl border border-[#263752] bg-[#18263D] px-3 font-normal text-slate-100"><option>نقداً</option><option>تحويل إلكتروني</option></select></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">ملاحظة اختيارية<textarea value={paymentNote} onChange={event => setPaymentNote(event.target.value)} rows={2} className="rounded-xl border border-[#263752] bg-[#18263D] px-3 py-2 text-sm font-normal text-slate-100" /></label>{paymentErrorMessage && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{paymentErrorMessage}</p>}<Button type="submit" disabled={savingPayment} className="w-full bg-emerald-600 text-white">{savingPayment ? 'جارٍ التسجيل والتحقق...' : 'تسجيل الدفعة'}</Button></form>}
    </div></div>}
    {statementCustomer && <StatementDrawer customer={statementCustomer} receipts={receipts.filter(receipt => receipt.account_id === statementCustomer.customerId)} onClose={() => setStatementCustomer(null)} onPay={() => { setStatementCustomer(null); openPayment(statementCustomer); }} />}
  </div>;
}

function Summary({ label, value, tone, detail }: { label: string; value: number; tone: 'orange' | 'rose' | 'emerald'; detail: string }) { const colors = { orange: 'text-orange-400 border-orange-500/30', rose: 'text-rose-400 border-rose-500/25', emerald: 'text-emerald-400 border-emerald-500/25' }; return <div className={`rounded-2xl border bg-[#111C2E] p-5 ${colors[tone]}`}><p className="text-sm text-slate-400">{label}</p><p className="mt-2 text-2xl font-bold tabular-nums">{money(value)}</p><p className="mt-1 text-xs text-slate-400">{detail}</p></div>; }
function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) { return <button type="button" onClick={onClick} className={`rounded-lg px-4 py-2 text-sm font-bold ${active ? 'bg-orange-500 text-white' : 'bg-[#18263D] text-slate-300 hover:text-white'}`}>{children}</button>; }
function CustomerTable({ customers, loading, onPay, onStatement }: { customers: CustomerDebt[]; loading: boolean; onPay: (customer: CustomerDebt) => void; onStatement: (customer: CustomerDebt) => void }) { return <div className="overflow-x-auto"><table className="w-full min-w-[980px] text-right text-sm"><thead className="bg-[#18263D] text-xs text-slate-300"><tr className="border-b border-[#263752]"><th className="px-4 py-3">الزبون</th><th className="px-4 py-3">رقم الهاتف</th><th className="px-4 py-3">الفواتير الآجلة</th><th className="px-4 py-3">آخر حركة</th><th className="px-4 py-3">المبلغ المتبقي</th><th className="px-4 py-3">الإجراءات</th></tr></thead><tbody>{!loading && customers.map(customer => <tr key={customer.id} className="border-b border-[#263752] hover:bg-[#18263D]"><td className="px-4 py-4"><Link href={customer.customerId ? `/dashboard/customers/${customer.customerId}` : '/dashboard/customers'} className="font-bold hover:text-orange-300">{customer.name}</Link></td><td className="px-4 py-4 text-slate-300">{customer.phone || '—'}</td><td className="px-4 py-4 tabular-nums text-slate-300">{customer.invoiceCount.toLocaleString('en-US')}<div className="mt-1 max-w-xs truncate text-xs text-slate-500">{customer.invoices.map(invoice => invoice.invoiceNumber || invoice.id.slice(0, 8)).join('، ')}</div></td><td className="px-4 py-4 text-slate-400">{dateLabel(customer.lastActivity)}</td><td className="px-4 py-4 font-bold tabular-nums text-rose-400">{money(customer.balance)}</td><td className="px-4 py-4"><div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => onPay(customer)} className="bg-emerald-600/20 text-emerald-300"><Wallet className="h-4 w-4" /> تسديد دفعة</Button><Button size="sm" variant="outline" onClick={() => onStatement(customer)}><FileText className="h-4 w-4" /> كشف الحساب</Button></div></td></tr>)}</tbody></table>{loading && <div className="px-6 py-16 text-center text-sm text-slate-400">جارٍ تحميل أرصدة العملاء...</div>}{!loading && customers.length === 0 && <div className="flex flex-col items-center gap-3 px-6 py-16 text-center"><CheckCircle2 className="h-12 w-12 text-emerald-400" /><h2 className="text-xl font-bold">ممتاز! لا توجد ديون متبقية حالياً</h2></div>}</div>; }
function SupplierTable({ suppliers }: { suppliers: SupplierDebt[] }) { return <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-right text-sm"><thead className="bg-[#18263D] text-xs text-slate-300"><tr><th className="px-4 py-3">المورد</th><th className="px-4 py-3">رقم الهاتف</th><th className="px-4 py-3">الرصيد المستحق</th><th className="px-4 py-3">الإجراء</th></tr></thead><tbody>{suppliers.map(supplier => <tr key={supplier.id} className="border-b border-[#263752]"><td className="px-4 py-4 font-bold">{supplier.name}</td><td className="px-4 py-4 text-slate-300">{supplier.phone || '—'}</td><td className="px-4 py-4 font-bold text-rose-400">{money(supplier.balance)}</td><td className="px-4 py-4"><Link href="/dashboard/purchases/suppliers" className="text-sky-400">فتح ملف المورد</Link></td></tr>)}</tbody></table>{suppliers.length === 0 && <div className="px-6 py-16 text-center text-sm text-slate-400">لا توجد ديون موردين مسجلة حالياً.</div>}</div>; }
function ReceiptHistory({ receipts }: { receipts: Receipt[] }) { return <div className="overflow-x-auto"><table className="w-full min-w-[800px] text-right text-sm"><thead className="bg-[#18263D] text-xs text-slate-300"><tr><th className="px-4 py-3">رقم السند</th><th className="px-4 py-3">التاريخ</th><th className="px-4 py-3">المبلغ</th><th className="px-4 py-3">طريقة الدفع</th><th className="px-4 py-3">الوصف</th></tr></thead><tbody>{receipts.map(receipt => <tr key={receipt.id} className="border-b border-[#263752]"><td className="px-4 py-4 font-mono">{receipt.id.slice(0, 8).toUpperCase()}</td><td className="px-4 py-4">{dateLabel(receipt.transaction_date || receipt.created_at)}</td><td className="px-4 py-4 font-bold text-emerald-300">{money(Number(receipt.amount || 0))}</td><td className="px-4 py-4">{receipt.payment_method || '—'}</td><td className="px-4 py-4 text-slate-400">{receipt.description || 'تحصيل دفعة'}</td></tr>)}</tbody></table>{receipts.length === 0 && <div className="px-6 py-16 text-center text-sm text-slate-400">لا توجد سندات قبض هذا الشهر.</div>}</div>; }
function StatementDrawer({ customer, receipts, onClose, onPay }: { customer: CustomerDebt; receipts: Receipt[]; onClose: () => void; onPay: () => void }) { return <div className="fixed inset-0 z-40 bg-slate-950/70" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}><aside className="mr-auto h-full w-full max-w-2xl overflow-y-auto border-l border-[#263752] bg-[#111C2E] p-6 shadow-2xl"><div className="flex items-start justify-between"><div><p className="text-sm text-orange-400">كشف الحساب</p><h2 className="text-2xl font-bold">{customer.name}</h2><p className="text-sm text-slate-400">المتبقي: {money(customer.balance)}</p></div><button type="button" aria-label="إغلاق" onClick={onClose} className="rounded-lg p-2 text-slate-400"><X /></button></div><Button onClick={onPay} className="mt-5 w-full bg-emerald-600"><Wallet className="h-4 w-4" /> تسديد دفعة</Button><h3 className="mt-7 mb-2 font-bold">الفواتير الآجلة</h3><div className="space-y-2">{customer.invoices.map(invoice => <div key={invoice.id} className="rounded-xl border border-[#263752] bg-[#18263D] p-3 text-sm"><div className="flex justify-between"><strong>{invoice.invoiceNumber || invoice.id.slice(0, 8)}</strong><span>{dateLabel(invoice.createdAt)}</span></div><p className="mt-2 text-slate-300">الإجمالي {money(invoice.totalAmount)} · المتبقي {money(invoice.remainingDebt)}</p></div>)}</div><h3 className="mt-7 mb-2 font-bold">دفعات التسديد السابقة</h3><div className="space-y-2">{receipts.map(receipt => <div key={receipt.id} className="flex justify-between rounded-xl border border-[#263752] p-3 text-sm"><span>{dateLabel(receipt.transaction_date || receipt.created_at)}</span><strong className="text-emerald-300">{money(Number(receipt.amount || 0))}</strong></div>)}{receipts.length === 0 && <p className="text-sm text-slate-400">لا توجد دفعات مرتبطة بهذا العميل.</p>}</div></aside></div>; }
