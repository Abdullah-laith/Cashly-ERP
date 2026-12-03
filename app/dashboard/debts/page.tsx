'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, CheckCircle2, FileText, MessageCircle, Plus, Search, Wallet, X } from 'lucide-react';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { toast } from 'sonner';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useOrganization } from '@/components/organization-provider';

const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat('ar-IQ', { year: 'numeric', month: 'short', day: 'numeric' });

type CustomerDebt = {
  id: string;
  name: string;
  phone: string | null;
  balance: number;
  lastActivity: string | null;
};

type SupplierDebt = { id: string; name: string; phone: string | null; balance: number; created_at: string };
type InvoiceDebt = { customer_id: string | null; customer_name: string | null; remaining_debt: number | string | null; created_at: string };

type Tab = 'customers' | 'suppliers';
type SortMode = 'amount' | 'recent';

const money = (value: number) => `${numberFormatter.format(value)} ${currencySymbol()}`;
const dateLabel = (value: string | null) => value ? dateFormatter.format(new Date(value)) : 'لا توجد حركة';

export default function DebtsPage() {
  useCurrencySubscription();
  const { organizationId } = useOrganization();
  const [tab, setTab] = useState<Tab>('customers');
  const [customers, setCustomers] = useState<CustomerDebt[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierDebt[]>([]);
  const [collectedThisMonth, setCollectedThisMonth] = useState(0);
  const [search, setSearch] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('amount');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [paymentCustomer, setPaymentCustomer] = useState<CustomerDebt | null>(null);
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('نقداً');
  const [paymentNote, setPaymentNote] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);

  const loadDebts = useCallback(async () => {
    setLoading(true);
    setError('');
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    let customerQuery = supabase.from('customers').select('id, name, phone, balance, created_at').is('deleted_at', null);
    let invoiceQuery = supabase.from('invoices').select('customer_id, customer_name, remaining_debt, created_at').is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0).order('created_at', { ascending: false });
    let supplierQuery = supabase.from('suppliers').select('id, name, phone, balance, created_at').is('deleted_at', null).gt('balance', 0).order('balance', { ascending: false });
    let receiptsQuery = supabase.from('vouchers').select('amount').eq('type', 'receipt').gte('created_at', monthStart.toISOString());
    if (organizationId) { customerQuery = customerQuery.eq('organization_id', organizationId); invoiceQuery = invoiceQuery.eq('organization_id', organizationId); supplierQuery = supplierQuery.eq('organization_id', organizationId); receiptsQuery = receiptsQuery.eq('organization_id', organizationId); }
    const [customerResult, invoiceResult, supplierResult, receiptsResult] = await Promise.all([customerQuery, invoiceQuery, supplierQuery, receiptsQuery]);
    const queryError = customerResult.error || invoiceResult.error || supplierResult.error || receiptsResult.error;
    if (queryError) {
      setError(`تعذر تحميل مركز التحصيل: ${queryError.message}`);
      setLoading(false);
      return;
    }

    const invoiceRows = (invoiceResult.data || []) as InvoiceDebt[];
    const invoiceTotals = new Map<string, number>();
    const latestActivity = new Map<string, string>();
    for (const invoice of invoiceRows) {
      if (!invoice.customer_id) continue;
      invoiceTotals.set(invoice.customer_id, (invoiceTotals.get(invoice.customer_id) || 0) + Number(invoice.remaining_debt || 0));
      if (!latestActivity.has(invoice.customer_id)) latestActivity.set(invoice.customer_id, invoice.created_at);
    }
    const customerRows = ((customerResult.data || []) as Array<{ id: string; name: string; phone: string | null; balance: number | string | null; created_at: string }>).map(customer => {
      const invoiceBalance = invoiceTotals.get(customer.id);
      const balance = invoiceBalance === undefined ? Number(customer.balance || 0) : invoiceBalance;
      return { id: customer.id, name: customer.name, phone: customer.phone, balance, lastActivity: latestActivity.get(customer.id) || customer.created_at };
    }).filter(customer => customer.balance > 0);
    setCustomers(customerRows);
    setSuppliers(((supplierResult.data || []) as Array<{ id: string; name: string; phone: string | null; balance: number | string | null; created_at: string }>).map(supplier => ({ ...supplier, balance: Number(supplier.balance || 0) })));
    setCollectedThisMonth((receiptsResult.data || []).reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0));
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

  const openPayment = (customer: CustomerDebt) => {
    setPaymentCustomer(customer);
    setPaymentAmount(String(customer.balance));
    setPaymentMethod('نقداً');
    setPaymentNote('');
  };

  const savePayment = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!paymentCustomer || savingPayment) return;
    const amount = Number(paymentAmount.replace(/[٬،,\s]/g, ''));
    if (!Number.isFinite(amount) || amount <= 0 || amount > paymentCustomer.balance) {
      toast.error('أدخل مبلغاً صحيحاً لا يتجاوز الرصيد المتبقي');
      return;
    }
    setSavingPayment(true);
    const { error: paymentError } = await supabase.rpc('record_customer_debt_payment', {
      p_customer_id: paymentCustomer.id,
      p_amount: amount,
      p_payment_method: paymentMethod,
      p_description: paymentNote.trim() || `تحصيل دفعة من العميل ${paymentCustomer.name}`,
    });
    if (paymentError) {
      toast.error(`تعذر تسجيل الدفعة: ${paymentError.message}`);
      setSavingPayment(false);
      return;
    }
    invalidateCache('customers');
    invalidateCache('finance');
    invalidateCache('dashboard');
    setPaymentCustomer(null);
    setSavingPayment(false);
    toast.success('تم تسجيل سند القبض وتحديث رصيد العميل والصندوق');
    await loadDebts();
  };

  return (
    <div dir="rtl" className="min-h-screen space-y-6 bg-[#0B1120] p-4 text-slate-100 md:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div><p className="mb-1 text-sm font-bold text-orange-400">المالية والتحصيل</p><h1 className="text-3xl font-bold">مركز الديون والتحصيل</h1><p className="mt-2 max-w-2xl text-sm leading-6 text-slate-400">تابع الأرصدة المتبقية لكل عميل، وسجّل الدفعات مباشرة من مكان واحد.</p></div>
        <Link href="/dashboard/invoicing" className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-bold text-white shadow-[0_8px_24px_rgba(249,115,22,0.2)] hover:bg-orange-500"><Plus className="h-4 w-4" /> إنشاء فاتورة جديدة</Link>
      </header>

      {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
      <section className="grid gap-4 md:grid-cols-3" aria-label="ملخص الديون"><div className="rounded-2xl border border-orange-500/30 bg-[#111C2E] p-5"><p className="text-sm text-slate-400">إجمالي الديون لنا</p><p className="mt-2 text-2xl font-bold tabular-nums text-orange-400">{money(totalCustomerDebt)}</p><p className="mt-1 text-xs text-slate-400">{customers.length.toLocaleString('en-US')} زبون مدين</p></div><div className="rounded-2xl border border-rose-500/25 bg-[#111C2E] p-5"><p className="text-sm text-slate-400">إجمالي الديون علينا</p><p className="mt-2 text-2xl font-bold tabular-nums text-rose-400">{money(totalSupplierDebt)}</p><p className="mt-1 text-xs text-slate-400">{suppliers.length.toLocaleString('en-US')} مورد مستحق</p></div><div className="rounded-2xl border border-emerald-500/25 bg-[#111C2E] p-5"><p className="text-sm text-slate-400">المحصّل هذا الشهر</p><p className="mt-2 text-2xl font-bold tabular-nums text-emerald-400">{money(collectedThisMonth)}</p><p className="mt-1 text-xs text-slate-400">سندات قبض مسجلة</p></div></section>

      <section className="overflow-hidden rounded-2xl border border-[#263752] bg-[#111C2E]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#263752] p-3"><button type="button" onClick={() => { setTab('customers'); setSearch(''); }} className={`rounded-lg px-4 py-2 text-sm font-bold ${tab === 'customers' ? 'bg-orange-500 text-white' : 'bg-[#18263D] text-slate-300 hover:text-white'}`}>ديون العملاء</button><button type="button" onClick={() => { setTab('suppliers'); setSearch(''); }} className={`rounded-lg px-4 py-2 text-sm font-bold ${tab === 'suppliers' ? 'bg-orange-500 text-white' : 'bg-[#18263D] text-slate-300 hover:text-white'}`}>ديون الموردين</button></div>
        <div className="flex flex-col gap-3 border-b border-[#263752] p-4 lg:flex-row lg:items-center lg:justify-between"><div className="relative w-full lg:max-w-sm"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={tab === 'customers' ? 'بحث باسم العميل أو الهاتف...' : 'بحث باسم المورد أو الهاتف...'} className="border-[#263752] bg-[#18263D] pr-10 text-slate-100 placeholder:text-slate-500" /></div>{tab === 'customers' && <button type="button" onClick={() => setSortMode(mode => mode === 'amount' ? 'recent' : 'amount')} className="inline-flex h-10 items-center gap-2 self-start rounded-xl border border-[#263752] bg-[#18263D] px-3 text-sm font-semibold text-slate-300 hover:border-orange-400 hover:text-orange-200"><ArrowDownUp className="h-4 w-4" />{sortMode === 'amount' ? 'الأعلى ديناً' : 'الأحدث'}</button>}</div>
        {tab === 'customers' ? <div className="overflow-x-auto"><table className="w-full min-w-[980px] text-right text-sm"><thead className="bg-[#18263D] text-xs text-slate-300"><tr className="border-b border-[#263752]"><th className="px-4 py-3">الزبون</th><th className="px-4 py-3">رقم الهاتف</th><th className="px-4 py-3">آخر فاتورة / حركة</th><th className="px-4 py-3">المبلغ المتبقي</th><th className="px-4 py-3">الإجراءات</th></tr></thead><tbody>{!loading && filteredCustomers.map(customer => <tr key={customer.id} className="border-b border-[#263752] transition hover:bg-[#18263D]"><td className="px-4 py-4"><Link href={`/dashboard/customers/${customer.id}`} className="font-bold text-slate-100 hover:text-orange-300">{customer.name}</Link></td><td className="px-4 py-4"><div className="flex items-center gap-2"><span className="text-slate-300">{customer.phone || '—'}</span>{customer.phone && <a href={`https://wa.me/${normalizeCustomerPhone(customer.phone).replace(/^0/, '964')}?text=${encodeURIComponent(`أهلاً ${customer.name}، نذكّركم بلطف بأن المبلغ المتبقي بذمتكم هو ${money(customer.balance)}. شكراً لتعاملكم معنا.`)}`} target="_blank" rel="noreferrer" aria-label={`إرسال تذكير واتساب إلى ${customer.name}`} className="rounded-lg p-1.5 text-emerald-300 hover:bg-emerald-500/15"><MessageCircle className="h-4 w-4" /></a>}</div></td><td className="px-4 py-4 text-slate-400">{dateLabel(customer.lastActivity)}</td><td className="px-4 py-4 font-bold tabular-nums text-rose-400">{money(customer.balance)}</td><td className="px-4 py-4"><div className="flex flex-wrap gap-2"><Button size="sm" onClick={() => openPayment(customer)} className="border border-emerald-500/25 bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25"><Wallet className="h-4 w-4" /> تسديد دفعة</Button><Link href={`/dashboard/customers/${customer.id}`} className="inline-flex h-7 items-center gap-1 rounded-xl border border-sky-500/25 bg-sky-500/15 px-2.5 text-xs font-semibold text-sky-400 hover:bg-sky-500/25"><FileText className="h-3.5 w-3.5" /> كشف الحساب</Link></div></td></tr>)}</tbody></table>{!loading && filteredCustomers.length === 0 && <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center"><CheckCircle2 className="h-12 w-12 text-emerald-400" /><h2 className="text-xl font-bold text-slate-100">ممتاز! لا توجد ديون متبقية حالياً</h2><p className="max-w-md text-sm leading-6 text-slate-400">ستظهر هنا تلقائياً أي فاتورة يتم بيعها بطريقة الدفع (آجل / دين)</p><Link href="/dashboard/invoicing" className="mt-2 inline-flex h-10 items-center gap-2 rounded-xl bg-[#F97316] px-4 text-sm font-bold text-white hover:bg-orange-500"><Plus className="h-4 w-4" /> إنشاء فاتورة جديدة</Link></div>}{loading && <div className="px-6 py-16 text-center text-sm text-slate-400">جارٍ تحميل أرصدة العملاء...</div>}</div> : <div className="overflow-x-auto"><table className="w-full min-w-[700px] text-right text-sm"><thead className="bg-[#18263D] text-xs text-slate-300"><tr className="border-b border-[#263752]"><th className="px-4 py-3">المورد</th><th className="px-4 py-3">رقم الهاتف</th><th className="px-4 py-3">الرصيد المستحق</th><th className="px-4 py-3">الإجراء</th></tr></thead><tbody>{filteredSuppliers.map(supplier => <tr key={supplier.id} className="border-b border-[#263752] hover:bg-[#18263D]"><td className="px-4 py-4 font-bold">{supplier.name}</td><td className="px-4 py-4 text-slate-300">{supplier.phone || '—'}</td><td className="px-4 py-4 font-bold tabular-nums text-rose-400">{money(supplier.balance)}</td><td className="px-4 py-4"><Link href="/dashboard/purchases/suppliers" className="text-sky-400 hover:text-sky-300">فتح ملف المورد</Link></td></tr>)}</tbody></table>{filteredSuppliers.length === 0 && <div className="px-6 py-16 text-center text-sm text-slate-400">لا توجد ديون موردين مسجلة حالياً.</div>}</div>}
      </section>

      {paymentCustomer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setPaymentCustomer(null); }}><form onSubmit={savePayment} className="w-full max-w-md space-y-5 rounded-2xl border border-[#263752] bg-[#111C2E] p-6 shadow-2xl"><div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold text-emerald-400">تحصيل دفعة</p><h2 className="mt-1 text-xl font-bold">{paymentCustomer.name}</h2><p className="mt-1 text-sm text-slate-400">الرصيد الحالي: {money(paymentCustomer.balance)}</p></div><button type="button" aria-label="إغلاق" onClick={() => setPaymentCustomer(null)} className="rounded-lg p-2 text-slate-400 hover:bg-[#18263D] hover:text-white"><X className="h-5 w-5" /></button></div><label className="grid gap-1.5 text-sm font-semibold text-slate-300">مبلغ الدفعة ({currencySymbol()})<CurrencyInput value={paymentAmount} onValueChange={setPaymentAmount} required autoFocus placeholder="أدخل المبلغ" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">ملاحظة اختيارية<textarea value={paymentNote} onChange={event => setPaymentNote(event.target.value)} rows={2} placeholder="أضف ملاحظة للسند" className="rounded-xl border border-[#263752] bg-[#18263D] px-3 py-2 text-sm font-normal text-slate-100 outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">طريقة التحصيل<select value={paymentMethod} onChange={event => setPaymentMethod(event.target.value)} className="h-10 rounded-xl border border-[#263752] bg-[#18263D] px-3 font-normal text-slate-100"><option>نقداً</option><option>بطاقة</option><option>تحويل مصرفي</option></select></label><div className="flex gap-2"><Button type="button" variant="outline" className="flex-1" onClick={() => setPaymentAmount(String(paymentCustomer.balance))}>سداد كامل الدين</Button><Button type="submit" disabled={savingPayment} className="flex-1 bg-emerald-600 text-white hover:bg-emerald-500">{savingPayment ? 'جارٍ التسجيل...' : 'تسجيل الدفعة'}</Button></div></form></div>}
    </div>
  );
}
