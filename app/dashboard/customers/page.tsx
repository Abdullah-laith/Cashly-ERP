'use client';
import {SaleLimit} from '@/components/StoreControls';
import { friendlyError } from '@/lib/friendly-error';
import { formatMoney, useCurrencySubscription } from '@/lib/currency';
import { useState, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { getCustomers, type Customer } from '@/lib/customers';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { MessageCircle, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { periodRange } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { EmptyState } from '@/components/ui/EmptyState';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { exportToExcel } from '@/lib/export-excel';
import { soundEngine } from '@/lib/sound-engine';
import { useUserRole } from '@/lib/permissions';
import { useOrganization } from '@/components/organization-provider';
import { useUndoToast } from '@/components/ui/UndoToastProvider';
import { staleWhileRevalidate, invalidateCache } from '@/src/lib/fast-cache';
import { catalogPages } from '@/lib/catalog-pages';
import { normalizeCustomerPhone, normalizeCustomerText } from '@/lib/customer-normalization';

type CustomerStats = { invoice_count: number; total_purchases: number; remaining_debt: number; last_invoice_at: string | null };
type CustomerFilter = 'all' | 'debt' | 'in_store' | 'online';
const filters: Array<[CustomerFilter, string]> = [['all', 'الكل'], ['debt', 'عليهم دين'], ['in_store', 'داخل المحل'], ['online', 'أونلاين']];
const noStats: CustomerStats = { invoice_count: 0, total_purchases: 0, remaining_debt: 0, last_invoice_at: null };
const lastDate = (value: string | null) => value ? formatBaghdadDateTime(value).date : '';

export default function CustomersPage() {
  useCurrencySubscription();
  const router = useRouter();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [stats, setStats] = useState<Map<string, CustomerStats>>(new Map());
  const [filter, setFilter] = useState<CustomerFilter>('all');
  const [governorate, setGovernorate] = useState('');
  const [period] = useSharedPeriod();
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [editForm, setEditForm] = useState({ name: '', phone: '', address: '', governorate: '', customer_type: 'in_store' as 'online' | 'in_store' });
  const [savingEdit, setSavingEdit] = useState(false);
  const { can } = useUserRole();
  const { organizationId } = useOrganization();
  const canAdd = can('manage_customers');
  const canManage = canAdd;
  const canDelete = canAdd && can('delete_records');
  const { showUndo } = useUndoToast();

  useEffect(() => {
    setQ(new URLSearchParams(window.location.search).get('q') || '');

    let active = true;
    staleWhileRevalidate(['customers', organizationId].join(':'), getCustomers, (data) => {
        if (active) { setCustomers(data || []); setLoaded(true); }
      })
      .catch((e: unknown) => {
        const message = friendlyError(e, 'تعذر تحميل العملاء');
        console.error('Failed to load customers page:', message);
        if (active) setError(message);
      });
    void catalogPages<{ customer_id: string } & Record<keyof CustomerStats, number | string | null>>((start, end) => supabase.from('customers_summary').select('*').order('customer_id').range(start, end)).then(({ data, error: statsError }) => {
      if (statsError) { console.error('Failed to load customer totals:', statsError.message); return; }
      if (active) setStats(new Map((data || []).map(row => [row.customer_id, { invoice_count: Number(row.invoice_count || 0), total_purchases: Number(row.total_purchases || 0), remaining_debt: Number(row.remaining_debt || 0), last_invoice_at: row.last_invoice_at ? String(row.last_invoice_at) : null }])));
    });
    return () => { active = false; };
  }, [organizationId]);

  const removeCustomer = async (id: string) => {
    if (!canDelete) return;
    // Warn with the open debt so a debtor is never deleted by a casual click.
    const { data: openInvoices } = await supabase.from('invoices').select('remaining_debt').eq('customer_id', id).is('deleted_at', null).neq('status', 'returned').gt('remaining_debt', 0);
    const debt = (openInvoices || []).reduce((sum, row) => sum + Number(row.remaining_debt || 0), 0);
    const message = debt > 0
      ? `تنبيه: على هذا العميل دين مستحق بقيمة ${debt.toLocaleString('en-US')}.
سيُنقل العميل إلى سلة المحذوفات ويبقى الدين مسجلاً. هل تريد المتابعة؟`
      : 'سيُنقل العميل إلى سلة المحذوفات. هل تريد المتابعة؟';
    if (!window.confirm(message)) return;
    const { error: deleteError } = await supabase.from('customers').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null);
    if (deleteError) {
      setError(friendlyError(deleteError, 'تعذر حذف العميل'));
      return;
    }
    const customer = customers.find(item => item.id === id);
    invalidateCache('customers');
    setCustomers((current) => current.filter((item) => item.id !== id));
    showUndo(`تم نقل العميل ${customer?.name || ''} إلى سلة المحذوفات`, async () => {
      const { error } = await supabase.from('customers').update({ deleted_at: null, deleted_by: null }).eq('id', id);
      if (error) { setError(friendlyError(error)); return; }
      const restored = await supabase.from('customers').select('id, name, phone, address, governorate, customer_type, customer_channel, balance, created_at').eq('id', id).single();
      if (restored.data) setCustomers(current => [restored.data as Customer, ...current]);
    });
  };

  const openEditCustomer = (customer: Customer) => {
    setEditingCustomer(customer);
    setEditForm({ name: customer.name || '', phone: customer.phone || '', address: customer.address || '', governorate: customer.governorate || '', customer_type: customer.customer_type === 'online' ? 'online' : 'in_store' });
    setError('');
  };

  const saveCustomerEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingCustomer || savingEdit) return;
    const name = editForm.name.trim();
    const phone = normalizeCustomerPhone(editForm.phone);
    if (!name) { setError('اكتب اسم العميل أولاً'); return; }
    setSavingEdit(true);
    setError('');
    // The list holds every customer; the database refuses a repeated number anyway.
    const duplicate = customers.find(item => item.id !== editingCustomer.id && phone && normalizeCustomerPhone(item.phone) === phone);
    if (duplicate) { setError(`يوجد عميل مسجّل مسبقاً بهذا الرقم: ${duplicate.name}`); setSavingEdit(false); return; }
    const { data, error: updateError } = await supabase.from('customers').update({ name, phone: phone || null, address: editForm.address.trim() || null, governorate: editForm.governorate.trim() || null, customer_type: editForm.customer_type }).eq('id', editingCustomer.id).select('id, name, phone, address, governorate, customer_type, customer_channel, balance, created_at').single();
    if (updateError) { setError(friendlyError(updateError, 'تعذر تحديث بيانات العميل')); setSavingEdit(false); return; }
    setCustomers(current => current.map(item => item.id === editingCustomer.id ? data as Customer : item));
    invalidateCache('customers');
    setEditingCustomer(null);
    setSavingEdit(false);
    soundEngine.playSave();
    toast.success('تم تحديث بيانات العميل بنجاح');
  };

  const exportCustomers = () => { soundEngine.playPrint(); void exportToExcel({ fileName: 'customers.xlsx', sheetName: 'العملاء', title: 'دليل العملاء', columns: [{ header: 'الاسم', key: 'name' }, { header: 'الهاتف', key: 'phone' }, { header: 'المحافظة', key: 'governorate' }, { header: 'النوع', key: 'type' }, { header: 'عدد الفواتير', key: 'invoices', numeric: true }, { header: 'إجمالي المشتريات', key: 'purchases', numeric: true }, { header: 'الدين المتبقي', key: 'debt', numeric: true }, { header: 'آخر معاملة', key: 'last' }], rows: filteredCustomers.map(c => ({ name: c.name, phone: c.phone || '', governorate: c.governorate || '', type: c.customer_type === 'online' ? 'أونلاين' : 'داخل المحل', invoices: statsOf(c.id).invoice_count, purchases: statsOf(c.id).total_purchases, debt: statsOf(c.id).remaining_debt, last: lastDate(statsOf(c.id).last_invoice_at) })), summaryRow: { name: 'الإجمالي', phone: '', governorate: '', type: '', invoices: filteredCustomers.reduce((sum, c) => sum + statsOf(c.id).invoice_count, 0), purchases: filteredCustomers.reduce((sum, c) => sum + statsOf(c.id).total_purchases, 0), debt: filteredCustomers.reduce((sum, c) => sum + statsOf(c.id).remaining_debt, 0), last: '' } }); };

  const statsOf = (id: string) => stats.get(id) || noStats;
  const searchName = normalizeCustomerText(q);
  const searchPhone = normalizeCustomerPhone(q);
  const filteredCustomers = customers
    .filter(c => !q.trim() || normalizeCustomerText(`${c.name}${c.governorate || ''}`).includes(searchName) || (searchPhone.length >= 3 && normalizeCustomerPhone(c.phone).includes(searchPhone)))
    .filter(c => filter === 'all' || (filter === 'debt' ? statsOf(c.id).remaining_debt > 0 : (c.customer_type || 'in_store') === filter))
    .filter(c => !governorate || c.governorate === governorate)
    .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
  const governorates = useMemo(() => [...new Set(customers.map(c => c.governorate).filter(Boolean) as string[])].sort(), [customers]);
  const range = periodRange(period);
  const debtors = customers.filter(c => statsOf(c.id).remaining_debt > 0);
  const totalDebt = debtors.reduce((sum, c) => sum + statsOf(c.id).remaining_debt, 0);
  const newCustomers = customers.filter(c => !range || (new Date(c.created_at) >= range.start && new Date(c.created_at) <= range.end)).length;
  const periodName = period.mode === 'all' ? 'كل الفترات' : period.mode === 'monthly' ? new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { month: 'long', year: 'numeric' }).format(new Date(`${period.month}-15T12:00:00+03:00`)) : period.mode === 'yearly' ? `عام ${period.year}` : period.mode === 'daily' ? period.date : `${period.startDate} — ${period.endDate}`;
  const pageSize = 30;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(filteredCustomers.length / pageSize));
  const current = Math.min(page, pageCount);
  const visibleCustomers = filteredCustomers.slice((current - 1) * pageSize, current * pageSize);
  useEffect(() => { setPage(1); }, [q, filter, governorate]);

  return (
    <div dir="rtl" className="customers-page">
      <div className="customers-hero">
        <div><p className="customers-kicker">دليل العملاء</p><h1>إدارة العملاء</h1><p>تابع بيانات زبائنك ورتّبها حسب مكان وطريقة التواصل.</p></div>
        {canAdd && <Button onClick={() => router.push('/dashboard/customers/new')} className="customers-add-button"><Plus className="ml-2 w-4 h-4" /> إضافة عميل جديد</Button>}
      </div>
      <SaleLimit key={organizationId} kind="credit" items={customers.map(c=>({id:c.id,name:c.name+(c.phone?" · "+c.phone:"")}))} />
      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-4">{([
        ['عدد العملاء', customers.length.toLocaleString('en-US'), 'text-slate-100', 'all'],
        ['عملاء عليهم دين', debtors.length.toLocaleString('en-US'), 'text-orange-300', 'debt'],
        ['إجمالي الديون', formatMoney(totalDebt), 'text-orange-300', 'debt'],
        [`عملاء جدد · ${periodName}`, newCustomers.toLocaleString('en-US'), 'text-emerald-300', null],
      ] as const).map(([label, value, tone, target]) => <Card key={label}><CardContent className="p-4">{target ? <button type="button" onClick={() => setFilter(target)} className="block w-full text-right focus-visible:outline-2 focus-visible:outline-orange-400"><p className="text-sm text-slate-400">{label}</p><p className={`mt-2 text-2xl font-bold tabular-nums ${tone}`}>{value}</p></button> : <><p className="text-sm text-slate-400">{label}</p><p className={`mt-2 text-2xl font-bold tabular-nums ${tone}`}>{value}</p></>}</CardContent></Card>)}</div>
      <div className="customers-toolbar flex-wrap gap-2"><div className="customers-search-wrap"><Search className="h-4 w-4 text-slate-400" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" aria-label="بحث في العملاء" placeholder="ابحث بالاسم أو الهاتف أو المحافظة..." /></div><div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.07] bg-[#141417] p-1" role="group" aria-label="تصفية العملاء">{filters.map(([key, label]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${filter === key ? 'bg-orange-500 text-[#1A1209]' : 'text-slate-300 hover:bg-white/[0.06]'}`}>{label}</button>)}</div>{governorates.length > 0 && <select aria-label="المحافظة" value={governorate} onChange={event => setGovernorate(event.target.value)} className="h-10 rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-sm text-slate-200"><option value="">كل المحافظات</option>{governorates.map(name => <option key={name} value={name}>{name}</option>)}</select>}<Button variant="outline" onClick={exportCustomers}>تصدير Excel</Button><span className="customers-result-count">عرض {Math.min(current * pageSize, filteredCustomers.length)} من أصل {filteredCustomers.length}</span></div>
      {error && <p className="customers-error">{error}</p>}
      {visibleCustomers.length === 0 ? !loaded ? !error && <p className="p-10 text-center text-slate-400" role="status">جاري تحميل العملاء...</p> : customers.length ? <p className="p-10 text-center text-slate-400">لا توجد نتائج مطابقة.</p> : <EmptyState title="لا يوجد عملاء بعد" description="أضف بيانات زبائنك لتظهر بسرعة عند إصدار الفواتير." actionLabel={canAdd ? 'إضافة أول عميل' : undefined} onAction={canAdd ? () => router.push('/dashboard/customers/new') : undefined} /> : <div className="customers-table-shell overflow-x-auto"><Table>
        <TableHeader><TableRow><TableHead className="customer-col-name">الاسم</TableHead><TableHead className="customer-col-phone">رقم الهاتف</TableHead><TableHead>عدد الفواتير</TableHead><TableHead>إجمالي المشتريات</TableHead><TableHead className="customer-col-balance">الدين المتبقي</TableHead><TableHead>آخر معاملة</TableHead><TableHead className="customer-col-actions">الإجراءات</TableHead></TableRow></TableHeader>
        <TableBody>{visibleCustomers.map((c) => <TableRow key={c.id}><TableCell className="customer-name-cell"><button type="button" className="customer-name-link" onClick={() => router.push(`/dashboard/customers/${c.id}`)}>{c.name}</button><div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs"><span className={`customer-channel-badge ${c.customer_type === 'online' ? 'is-online' : 'is-store'}`}>{c.customer_type === 'online' ? 'أونلاين' : 'داخل المحل'}</span>{c.governorate && <span className="text-slate-400">{c.governorate}</span>}</div></TableCell><TableCell><div className="flex items-center gap-2"><span dir="ltr" className="tabular-nums">{c.phone || '—'}</span>{c.phone && <a href={`https://wa.me/${normalizeCustomerPhone(c.phone).replace(/^0/, '964')}`} target="_blank" rel="noreferrer" aria-label={`واتساب ${c.name}`} className="inline-flex rounded-lg p-1.5 text-emerald-300 hover:bg-emerald-500/15"><MessageCircle className="h-4 w-4" /></a>}</div></TableCell><TableCell className="tabular-nums">{statsOf(c.id).invoice_count.toLocaleString('en-US')}</TableCell><TableCell className="tabular-nums">{formatMoney(statsOf(c.id).total_purchases)}</TableCell><TableCell className={`font-semibold tabular-nums ${statsOf(c.id).remaining_debt > 0 ? 'text-orange-300' : 'text-slate-500'}`}>{statsOf(c.id).remaining_debt > 0 ? formatMoney(statsOf(c.id).remaining_debt) : '—'}</TableCell><TableCell className="tabular-nums text-slate-300">{lastDate(statsOf(c.id).last_invoice_at) || '—'}</TableCell><TableCell><div className="customer-actions">{canManage && <><Button variant="ghost" size="sm" aria-label={`تعديل ${c.name}`} onClick={() => openEditCustomer(c)} className="border border-orange-500/25 bg-orange-500/15 text-orange-400 hover:bg-orange-500/25 hover:text-orange-300"><Pencil className="h-4 w-4" /><span className="sr-only">تعديل</span></Button></>}{canDelete && <Button variant="ghost" size="sm" aria-label={`حذف ${c.name}`} onClick={() => removeCustomer(c.id)}><Trash2 className="w-4 h-4" /><span className="sr-only">حذف</span></Button>}</div></TableCell></TableRow>)}</TableBody>
      </Table></div>}
      {filteredCustomers.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-400"><span>صفحة {current} من {pageCount}</span><div className="flex items-center gap-2"><Button variant="outline" size="sm" data-pagination disabled={current <= 1} onClick={() => setPage(current - 1)}>السابق</Button><Button variant="outline" size="sm" data-pagination disabled={current >= pageCount} onClick={() => setPage(current + 1)}>التالي</Button></div></div>}
      {editingCustomer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4 backdrop-blur-sm" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setEditingCustomer(null); }}><form onSubmit={saveCustomerEdit} role="dialog" aria-modal="true" aria-label="تعديل بيانات العميل" className="w-full max-w-xl rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl" dir="rtl"><div className="flex items-start justify-between gap-3"><div><p className="customers-kicker">دليل العملاء</p><h2 className="text-xl font-bold text-slate-100">تعديل بيانات العميل</h2></div><button type="button" aria-label="إغلاق" onClick={() => setEditingCustomer(null)} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B] hover:text-slate-300"><X className="h-5 w-5" /></button></div><div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="grid gap-1.5 text-sm font-semibold text-slate-300">الاسم الكامل<input required value={editForm.name} onChange={event => setEditForm({ ...editForm, name: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">رقم الهاتف<input value={editForm.phone} onChange={event => setEditForm({ ...editForm, phone: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">المحافظة / المنطقة<input value={editForm.governorate} onChange={event => setEditForm({ ...editForm, governorate: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">العنوان التفصيلي<input value={editForm.address} onChange={event => setEditForm({ ...editForm, address: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300 sm:col-span-2">نوع الزبون<select value={editForm.customer_type} onChange={event => setEditForm({ ...editForm, customer_type: event.target.value as 'online' | 'in_store' })} className="h-10 rounded-xl border border-[#3F3F46] bg-[#141417] px-3 font-normal outline-none focus:border-orange-400"><option value="in_store">زيارة للمحل</option><option value="online">أونلاين</option></select></label></div>{error && <p className="mt-4 rounded-xl bg-rose-500/15 px-3 py-2 text-sm text-rose-300">{error}</p>}<div className="mt-6 flex justify-start gap-2"><Button type="button" variant="outline" onClick={() => setEditingCustomer(null)}>إلغاء</Button><Button type="submit" disabled={savingEdit} className="bg-orange-500 text-white hover:bg-orange-600">{savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديل'}</Button></div></form></div>}
    </div>
  );
}
