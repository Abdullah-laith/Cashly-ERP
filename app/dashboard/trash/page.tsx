'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Trash2, RotateCcw, ShieldAlert } from 'lucide-react';
import { useUserRole } from '@/lib/permissions';
import { soundEngine } from '@/lib/sound-engine';
import { toast } from 'sonner';
import { formatMoney } from '@/lib/currency';
import { friendlyError } from '@/lib/friendly-error';
import { catalogPages } from '@/lib/catalog-pages';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useDashboard } from '@/src/context/DashboardContext';

type Tab = 'invoices' | 'products' | 'customers' | 'purchases' | 'suppliers';
type TrashRow = { id: string; label: string; deleted_at: string; [key: string]: unknown };
const tabs: { id: Tab; label: string; table: string; select: string }[] = [
  { id: 'invoices', label: 'الفواتير', table: 'invoices', select: 'id, invoice_number, customer_name, customer_phone, total_amount, deleted_at' },
  { id: 'products', label: 'المنتجات', table: 'products', select: 'id, name, code, deleted_at' },
  { id: 'customers', label: 'العملاء', table: 'customers', select: 'id, name, phone, balance, deleted_at' },
  { id: 'purchases', label: 'المشتريات', table: 'purchases', select: 'id, product_name, supplier_name, total_cost, deleted_at' },
  { id: 'suppliers', label: 'الموردون', table: 'suppliers', select: 'id, name, phone, balance, deleted_at' },
];

export default function TrashPage() {
  const { can, loading: roleLoading } = useUserRole();
  const allowed = can('delete_records');
  const { refreshOrganization } = useDashboard();
  const request = useRef(0); const picked = useRef(false);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('invoices');
  const [rows, setRows] = useState<TrashRow[]>([]);
  const [loading, setLoading] = useState(true);
  const active = tabs.find(item => item.id === tab) || tabs[0];
  const load = useCallback(async () => {
    const mine = ++request.current;
    setLoading(true);
    const { data, error } = await catalogPages((a, b) => supabase.from(active.table).select(active.select).not('deleted_at', 'is', null).order('deleted_at', { ascending: false }).order('id').range(a, b));
    if (mine !== request.current) return; // another tab was opened meanwhile
    if (error) toast.error(friendlyError(error, 'تعذر تحميل المحذوفات'));
    setRows((data || []) as unknown as TrashRow[]);
    setLoading(false);
  }, [active.table, active.select]);
  useEffect(() => { void load(); }, [load]);
  // Open on the first tab that has deleted records instead of always on invoices.
  useEffect(() => {
    void (async () => {
      for (const item of tabs) {
        const { count } = await supabase.from(item.table).select('id', { count: 'exact', head: true }).not('deleted_at', 'is', null);
        if (picked.current) return;
        if (count) { setTab(item.id); return; }
      }
    })();
  }, []);
  if (roleLoading) return <div dir="rtl" className="p-8 text-slate-400">جارٍ التحقق من الصلاحية...</div>;
  if (!allowed) return <div dir="rtl" className="p-8"><Card><CardContent className="flex items-center gap-3 p-8 text-rose-300"><ShieldAlert /> هذه الصفحة متاحة للمدير فقط.</CardContent></Card></div>;

  const restore = async (row: TrashRow) => {
    const result = active.id === 'invoices'
      ? await supabase.rpc('restore_invoice_atomic', { p_invoice_id: row.id })
      : await supabase.from(active.table).update({ deleted_at: null, deleted_by: null }).eq('id', row.id);
    if (result.error) { soundEngine.playError(); toast.error(friendlyError(result.error, 'تعذر استعادة السجل')); return; }
    invalidateCache(active.id); soundEngine.playSave(); toast.success('تمت الاستعادة'); await load(); void refreshOrganization();
  };
  const permanentlyDelete = async (row: TrashRow) => {
    if (!window.confirm('سيتم حذف السجل نهائياً ولا يمكن التراجع. هل تريد المتابعة؟')) return;
    const { error } = await supabase.from(active.table).delete().eq('id', row.id);
    if (error) { soundEngine.playError(); toast.error(friendlyError(error, 'تعذر حذف السجل')); return; }
    soundEngine.playDelete(); await load(); void refreshOrganization();
  };
  const label = (row: TrashRow) => String(row.invoice_number || row.name || row.product_name || row.supplier_name || row.id.slice(0, 8));
  const query = search.trim().toLowerCase();
  const digits = (value: string) => value.replace(/^inv[-\s#]*/i, "").replace(/^0+/, "");
  const visibleRows = rows.filter(row => [row.invoice_number, row.customer_name, row.customer_phone, row.name, row.phone, row.product_name, row.supplier_name].some(value => String(value || "").toLowerCase().includes(query)) || (digits(query) !== "" && digits(String(row.invoice_number || "").toLowerCase()) === digits(query)));
  return <div dir="rtl" className="min-h-screen space-y-6 p-6"><div className="flex items-center gap-3"><div className="rounded-2xl bg-orange-500/15 p-3 text-orange-300"><Trash2 /></div><div><h1 className="text-2xl font-bold">سلة المحذوفات</h1><p className="text-sm text-slate-400">استعادة السجلات أو حذفها نهائياً.</p></div></div><div className="flex flex-wrap gap-2 rounded-2xl border border-orange-500/40 bg-[#141417] p-2 shadow-sm">{tabs.map(item => <Button key={item.id} variant={tab === item.id ? 'default' : 'outline'} aria-pressed={tab === item.id} onClick={() => { picked.current = true; setRows([]); setTab(item.id); }} className={tab === item.id ? 'bg-orange-500 text-white hover:bg-orange-600' : ''}>{item.label}</Button>)}</div><input aria-label="بحث في المحذوفات" placeholder="رقم الفاتورة أو الاسم أو الهاتف" value={search} onChange={event => setSearch(event.target.value)} className="w-full rounded-xl border p-3" /><Card><CardContent className="p-0">{loading ? <p className="p-8 text-slate-400">جارٍ التحميل...</p> : visibleRows.length === 0 ? <p className="p-8 text-center text-slate-400">لا توجد سجلات محذوفة.</p> : <div className="divide-y divide-slate-100">{visibleRows.map(row => <div key={row.id} className="flex flex-wrap items-center justify-between gap-4 p-4"><div><p className="font-semibold text-slate-100">{label(row)}</p><p className="text-sm text-slate-400">تم الحذف: {formatBaghdadDateTime(row.deleted_at).date} · {formatBaghdadDateTime(row.deleted_at).time}</p>{row.balance !== undefined && <p className={`text-sm ${Number(row.balance) > 0 ? 'text-amber-300' : 'text-slate-400'}`}>الرصيد: {formatMoney(Number(row.balance || 0))}</p>}</div><div className="flex gap-2"><Button variant="outline" onClick={() => void restore(row)}><RotateCcw className="ml-2 h-4 w-4" />استعادة</Button><Button variant="outline" onClick={() => void permanentlyDelete(row)} className="border-rose-500/40 text-rose-300 hover:bg-rose-500/15"><Trash2 className="ml-2 h-4 w-4" />حذف نهائي</Button></div></div>)}</div>}</CardContent></Card></div>;
}
