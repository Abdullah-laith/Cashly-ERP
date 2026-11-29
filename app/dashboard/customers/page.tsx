'use client';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { useState, useEffect } from 'react';
import { getCustomers, type Customer } from '@/lib/customers';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";
import { MapPin, Plus, Trash2, UsersRound } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { exportToExcel } from '@/lib/export-excel';
import { soundEngine } from '@/lib/sound-engine';
import { useUserRole, canManageProducts, canAddCustomers } from '@/lib/permissions';
import { useUndoToast } from '@/components/ui/UndoToastProvider';
import { logAuditEvent } from '@/lib/audit';
import { staleWhileRevalidate, invalidateCache } from '@/src/lib/fast-cache';

export default function CustomersPage() {
  useCurrencySubscription();
  const router = useRouter();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const { role } = useUserRole();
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
        const message = e instanceof Error ? e.message : 'تعذر تحميل العملاء';
        console.error('Failed to load customers page:', message);
        if (active) setError(message);
      });
    return () => { active = false; };
  }, []);

  const removeCustomer = async (id: string) => {
    if (!window.confirm('هل تريد حذف هذا العميل؟')) return;
    const { error: deleteError } = await supabase.from('customers').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null);
    if (deleteError) {
      setError(deleteError.message || 'تعذر حذف العميل');
      return;
    }
    const customer = customers.find(item => item.id === id);
    invalidateCache('customers');
    setCustomers((current) => current.filter((item) => item.id !== id));
    void logAuditEvent({ action: 'delete_customer', entityType: 'customer', entityId: id });
    showUndo(`تم نقل العميل ${customer?.name || ''} إلى سلة المحذوفات`, async () => {
      const { error } = await supabase.from('customers').update({ deleted_at: null, deleted_by: null }).eq('id', id);
      if (error) { setError(error.message); return; }
      void logAuditEvent({ action: 'restore_deleted', entityType: 'customer', entityId: id });
      const restored = await supabase.from('customers').select('id, name, phone, address, governorate, customer_type, customer_channel, balance, created_at').eq('id', id).single();
      if (restored.data) setCustomers(current => [restored.data as Customer, ...current]);
    });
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
      <div className="mb-4"><Button variant="outline" onClick={exportCustomers} className="border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100">تصدير Excel</Button></div><div className="customers-summary"><div><UsersRound /><span><strong>{customers.length}</strong> عميل مسجل</span></div><div><MapPin /><span>بحث سريع بالاسم أو الهاتف أو المحافظة</span></div></div>
      <div className="customers-toolbar"><div className="customers-search-wrap"><span>⌕</span><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="ابحث باسم العميل أو الهاتف أو المحافظة..." /></div><span className="customers-result-count">عرض {Math.min(page * pageSize, filteredCustomers.length)} من أصل {filteredCustomers.length}</span></div>
      {error && <p className="customers-error">{error}</p>}
      {visibleCustomers.length === 0 ? <EmptyState title="لا يوجد عملاء بعد" description="أضف بيانات زبائنك لتظهر بسرعة عند إصدار الفواتير." actionLabel="إضافة أول عميل" onAction={() => router.push('/dashboard/customers/new')} /> : <div className="customers-table-shell overflow-x-auto"><Table>
        <TableHeader><TableRow><TableHead className="customer-col-name">الاسم</TableHead><TableHead className="customer-col-phone">رقم الهاتف</TableHead><TableHead className="customer-col-governorate">المحافظة</TableHead><TableHead className="customer-col-channel">نوع الزبون</TableHead><TableHead className="customer-col-balance">الرصيد</TableHead><TableHead className="customer-col-actions">الإجراءات</TableHead></TableRow></TableHeader>
        <TableBody>{visibleCustomers.map((c) => <TableRow key={c.id}><TableCell className="customer-name-cell"><button type="button" className="customer-name-link" onClick={() => router.push(`/dashboard/customers/${c.id}`)}>{c.name}</button></TableCell><TableCell>{c.phone || '—'}</TableCell><TableCell>{c.governorate || '—'}</TableCell><TableCell><span className={`customer-channel-badge ${c.customer_type === 'online' ? 'is-online' : 'is-store'}`}>{c.customer_type === 'online' ? 'أونلاين' : 'زيارة للمحل'}</span></TableCell><TableCell className={(c.balance ?? 0) < 0 ? 'text-red-500' : 'text-emerald-500'}>{(c.balance ?? 0).toLocaleString('en-US')} {currencySymbol()}</TableCell><TableCell><div className="customer-actions">{canManage && <Button variant="ghost" size="sm" aria-label={`حذف ${c.name}`} onClick={() => removeCustomer(c.id)}><Trash2 className="w-4 h-4 text-red-500" /></Button>}</div></TableCell></TableRow>)}</TableBody>
      </Table></div>}
      {filteredCustomers.length > 0 && <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-500"><span>صفحة {page} من {pageCount}</span><div className="flex items-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(current => current - 1)}>السابق</Button><Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage(current => current + 1)}>التالي</Button></div></div>}
    </div>
  );
}
