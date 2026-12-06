'use client';
import { friendlyError } from '@/lib/friendly-error';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { getCustomers, type Customer } from '@/lib/customers';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { MapPin, MessageCircle, Pencil, Plus, Trash2, UsersRound, X } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { exportToExcel } from '@/lib/export-excel';
import { soundEngine } from '@/lib/sound-engine';
import { useUserRole, canManageProducts, canAddCustomers } from '@/lib/permissions';
import { useOrganization } from '@/components/organization-provider';
import { useUndoToast } from '@/components/ui/UndoToastProvider';
import { logAuditEvent } from '@/lib/audit';
import { staleWhileRevalidate, invalidateCache } from '@/src/lib/fast-cache';
import { normalizeCustomerPhone, normalizeCustomerText } from '@/lib/customer-normalization';

export default function CustomersPage() {
  useCurrencySubscription();
  const router = useRouter();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null);
  const [editForm, setEditForm] = useState({ name: '', phone: '', address: '', governorate: '', customer_type: 'in_store' as 'online' | 'in_store' });
  const [savingEdit, setSavingEdit] = useState(false);
  const { role } = useUserRole();
  const { organizationId } = useOrganization();
  const canManage = canManageProducts(role);
  const canAdd = canAddCustomers(role);
  const { showUndo } = useUndoToast();

  useEffect(() => {
    setQ(new URLSearchParams(window.location.search).get('q') || '');

    let active = true;
    staleWhileRevalidate('customers', getCustomers, (data) => {
        if (active) setCustomers(data || []);
      })
      .catch((e: unknown) => {
        const message = friendlyError(e, 'تعذر تحميل العملاء');
        console.error('Failed to load customers page:', message);
        if (active) setError(message);
      });
    return () => { active = false; };
  }, [organizationId]);

  const removeCustomer = async (id: string) => {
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
    void logAuditEvent({ action: 'delete_customer', entityType: 'customer', entityId: id });
    showUndo(`تم نقل العميل ${customer?.name || ''} إلى سلة المحذوفات`, async () => {
      const { error } = await supabase.from('customers').update({ deleted_at: null, deleted_by: null }).eq('id', id);
      if (error) { setError(friendlyError(error)); return; }
      void logAuditEvent({ action: 'restore_deleted', entityType: 'customer', entityId: id });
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
    let duplicateQuery = supabase.from('customers').select('id, name, phone').is('deleted_at', null).neq('id', editingCustomer.id);
    if (organizationId) duplicateQuery = duplicateQuery.eq('organization_id', organizationId);
    const { data: duplicates, error: duplicateError } = await duplicateQuery;
    if (duplicateError) { setError(friendlyError(duplicateError, 'تعذر التحقق من رقم الهاتف')); setSavingEdit(false); return; }
    const duplicate = (duplicates || []).find(item => phone && normalizeCustomerPhone(item.phone) === phone);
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

  const exportCustomers = () => { soundEngine.playPrint(); void exportToExcel({ fileName: 'customers.xlsx', sheetName: 'العملاء', title: 'دليل العملاء', columns: [{ header: 'الاسم', key: 'name' }, { header: 'الهاتف', key: 'phone' }, { header: 'المحافظة', key: 'governorate' }, { header: 'النوع', key: 'type' }, { header: 'الرصيد', key: 'balance', numeric: true }], rows: filteredCustomers.map(c => ({ name: c.name, phone: c.phone || '', governorate: c.governorate || '', type: c.customer_type === 'online' ? 'أونلاين' : 'زيارة للمحل', balance: Number(c.balance || 0) })), summaryRow: { name: 'الإجمالي', phone: '', governorate: '', type: '', balance: filteredCustomers.reduce((sum, c) => sum + Number(c.balance || 0), 0) } }); };

  const filteredCustomers = customers
    .filter((c) => !q || `${c.name} ${c.phone || ''} ${c.governorate || ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
  const pageSize = 30;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(filteredCustomers.length / pageSize));
  const visibleCustomers = filteredCustomers.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPage(1); }, [q]);

  return (
    <div dir="rtl" className="customers-page">
      <div className="customers-hero">
        <div><p className="customers-kicker">دليل العملاء</p><h1>إدارة العملاء</h1><p>تابع بيانات زبائنك ورتّبها حسب مكان وطريقة التواصل.</p></div>
        {canAdd && <Button onClick={() => router.push('/dashboard/customers/new')} className="customers-add-button"><Plus className="ml-2 w-4 h-4" /> إضافة عميل جديد</Button>}
      </div>
      <div className="mb-4"><Button variant="outline" onClick={exportCustomers}>تصدير Excel</Button></div><div className="customers-summary"><div><UsersRound /><span><strong>{customers.length}</strong> عميل مسجل</span></div><div><MapPin /><span>بحث سريع بالاسم أو الهاتف أو المحافظة</span></div></div>
      <div className="customers-toolbar"><div className="customers-search-wrap"><span>⌕</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث باسم العميل أو الهاتف أو المحافظة..." /></div><span className="customers-result-count">عرض {Math.min(page * pageSize, filteredCustomers.length)} من أصل {filteredCustomers.length}</span></div>
      {error && <p className="customers-error">{error}</p>}
      {visibleCustomers.length === 0 ? <EmptyState title="لا يوجد عملاء بعد" description="أضف بيانات زبائنك لتظهر بسرعة عند إصدار الفواتير." actionLabel="إضافة أول عميل" onAction={() => router.push('/dashboard/customers/new')} /> : <div className="customers-table-shell overflow-x-auto"><Table>
        <TableHeader><TableRow><TableHead className="customer-col-name">الاسم</TableHead><TableHead className="customer-col-phone">رقم الهاتف</TableHead><TableHead className="customer-col-governorate">المحافظة</TableHead><TableHead className="customer-col-channel">نوع الزبون</TableHead><TableHead className="customer-col-balance">الرصيد</TableHead><TableHead className="customer-col-actions">الإجراءات</TableHead></TableRow></TableHeader>
        <TableBody>{visibleCustomers.map((c) => <TableRow key={c.id}><TableCell className="customer-name-cell"><button type="button" className="customer-name-link" onClick={() => router.push(`/dashboard/customers/${c.id}`)}>{c.name}</button></TableCell><TableCell><div className="flex items-center gap-2"><span>{c.phone || '—'}</span>{c.phone && <a href={`https://wa.me/${normalizeCustomerPhone(c.phone).replace(/^0/, '964')}`} target="_blank" rel="noreferrer" aria-label={`واتساب ${c.name}`} className="inline-flex rounded-lg p-1.5 text-emerald-300 hover:bg-emerald-500/15"><MessageCircle className="h-4 w-4" /></a>}</div></TableCell><TableCell>{c.governorate || '—'}</TableCell><TableCell><span className={`customer-channel-badge ${c.customer_type === 'online' ? 'is-online' : 'is-store'}`}>{c.customer_type === 'online' ? 'أونلاين' : 'زيارة للمحل'}</span></TableCell><TableCell className={(c.balance ?? 0) < 0 ? 'text-red-500' : 'text-emerald-500'}>{(c.balance ?? 0).toLocaleString('en-US')} {currencySymbol()}</TableCell><TableCell><div className="customer-actions">{canManage && <><Button variant="ghost" size="sm" aria-label={`تعديل ${c.name}`} onClick={() => openEditCustomer(c)} className="border border-orange-500/25 bg-orange-500/15 text-orange-400 hover:bg-orange-500/25 hover:text-orange-300"><Pencil className="h-4 w-4" /><span className="sr-only">تعديل</span></Button><Button variant="ghost" size="sm" aria-label={`حذف ${c.name}`} onClick={() => removeCustomer(c.id)}><Trash2 className="w-4 h-4" /><span className="sr-only">حذف</span></Button></>}</div></TableCell></TableRow>)}</TableBody>
      </Table></div>}
      {filteredCustomers.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-400"><span>صفحة {page} من {pageCount}</span><div className="flex items-center gap-2"><Button variant="outline" size="sm" data-pagination disabled={page <= 1} onClick={() => setPage(current => current - 1)}>السابق</Button><Button variant="outline" size="sm" data-pagination disabled={page >= pageCount} onClick={() => setPage(current => current + 1)}>التالي</Button></div></div>}
      {editingCustomer && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/35 p-4 backdrop-blur-sm" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setEditingCustomer(null); }}><form onSubmit={saveCustomerEdit} className="w-full max-w-xl rounded-2xl border border-white/[0.07] bg-[#141417] p-6 shadow-2xl" dir="rtl"><div className="flex items-start justify-between gap-3"><div><p className="customers-kicker">دليل العملاء</p><h2 className="text-xl font-bold text-slate-100">تعديل بيانات العميل</h2></div><button type="button" aria-label="إغلاق" onClick={() => setEditingCustomer(null)} className="rounded-lg p-2 text-slate-400 hover:bg-[#18181B] hover:text-slate-300"><X className="h-5 w-5" /></button></div><div className="mt-5 grid gap-4 sm:grid-cols-2"><label className="grid gap-1.5 text-sm font-semibold text-slate-300">الاسم الكامل<input required value={editForm.name} onChange={event => setEditForm({ ...editForm, name: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">رقم الهاتف<input value={editForm.phone} onChange={event => setEditForm({ ...editForm, phone: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">المحافظة / المنطقة<input value={editForm.governorate} onChange={event => setEditForm({ ...editForm, governorate: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300">العنوان التفصيلي<input value={editForm.address} onChange={event => setEditForm({ ...editForm, address: event.target.value })} className="h-10 rounded-xl border border-[#3F3F46] px-3 font-normal outline-none focus:border-orange-400" /></label><label className="grid gap-1.5 text-sm font-semibold text-slate-300 sm:col-span-2">نوع الزبون<select value={editForm.customer_type} onChange={event => setEditForm({ ...editForm, customer_type: event.target.value as 'online' | 'in_store' })} className="h-10 rounded-xl border border-[#3F3F46] bg-[#141417] px-3 font-normal outline-none focus:border-orange-400"><option value="in_store">زيارة للمحل</option><option value="online">أونلاين</option></select></label></div>{error && <p className="mt-4 rounded-xl bg-rose-500/15 px-3 py-2 text-sm text-rose-300">{error}</p>}<div className="mt-6 flex justify-start gap-2"><Button type="button" variant="outline" onClick={() => setEditingCustomer(null)}>إلغاء</Button><Button type="submit" disabled={savingEdit} className="bg-orange-500 text-white hover:bg-orange-600">{savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديل'}</Button></div></form></div>}
    </div>
  );
}
