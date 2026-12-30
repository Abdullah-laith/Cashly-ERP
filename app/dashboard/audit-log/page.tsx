'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, Activity, ChevronLeft, ChevronRight } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useUserRole } from '@/lib/permissions';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { paymentMethods } from '@/lib/payment-methods';
import { ROLE_LABELS } from '@/lib/staff-access';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { friendlyError } from '@/lib/friendly-error';

const labels: Record<string, string> = { merge_customers: 'دمج عملاء مكررين', import_data: 'استيراد بيانات قديمة', convert_currency: 'تحويل العملة الأساسية', cancel_refused_sale: 'إلغاء بيع مرفوض (ويندوز)',create_staff: 'إضافة موظف', update_staff: 'تعديل موظف', deactivate_staff: 'إيقاف موظف', admin_reset_password: 'تغيير كلمة مرور (أدمن)', admin_update_email: 'تغيير بريد (أدمن)', admin_activate: 'تفعيل اشتراك (أدمن)', admin_extend_trial: 'تمديد تجربة (أدمن)', admin_set_days: 'تعديل مدة (أدمن)', admin_lifetime: 'اشتراك دائم (أدمن)', admin_suspend: 'إيقاف متجر (أدمن)', admin_update_notes: 'ملاحظات (أدمن)', admin_delete_organization: 'حذف متجر (أدمن)', create_sale: 'إتمام بيع', return_invoice: 'إرجاع فاتورة', undo_return: 'إلغاء إرجاع', delete_invoice: 'حذف فاتورة', update_stock: 'تعديل مخزون', stock_transfer: 'تحويل مخزني', delete_product: 'حذف منتج', create_purchase: 'إضافة شراء', return_purchase: 'إرجاع بضاعة لمورد', restore_deleted: 'استعادة من المحذوفات', permanent_delete: 'حذف نهائي', edit_invoice: 'تعديل فاتورة', delete_customer: 'حذف عميل', create_voucher: 'إنشاء سند', create_product: 'إضافة منتج', edit_product: 'تعديل منتج', debt_payment: 'تحصيل دين', supplier_payment: 'تسديد مورد', cancel_debt: 'إلغاء دين', delete_voucher: 'حذف سند', delete_purchase: 'حذف شراء', edit_voucher: 'تعديل سند', delete_record: 'حذف سجل' };
const colors: Record<string, string> = { create_sale: 'bg-emerald-500/15 text-emerald-300', return_invoice: 'bg-rose-500/15 text-rose-300', undo_return: 'bg-white/[0.06] text-slate-300', delete_invoice: 'bg-rose-500/15 text-rose-300', update_stock: 'bg-orange-500/15 text-orange-300', stock_transfer: 'bg-orange-500/15 text-orange-300', delete_product: 'bg-rose-500/15 text-rose-300', return_purchase: 'bg-rose-500/15 text-rose-300', create_purchase: 'bg-[#18181B] text-slate-300' };
const detailNames: Record<string, string> = { invoice_number: 'رقم الفاتورة', total: 'المجموع', payment: 'الدفع', amount: 'المبلغ', reason: 'السبب', name: 'الاسم', email: 'البريد', role: 'الدور', store: 'المتجر', days: 'الأيام', status: 'الحالة', quantity: 'الكمية', product_id: 'المنتج', from: 'من', to: 'إلى', rate: 'سعر الصرف', changed: 'ما تغيّر', type: 'النوع', customer: 'العميل', customer_name: 'العميل', supplier_name: 'المورد', refunded: 'المبلغ المرجع', password_changed: 'تغيير كلمة المرور', phone: 'الهاتف', description: 'الوصف', supplier: 'المورد', product: 'المنتج', category: 'التصنيف', payment_method: 'الدفع', sale_date: 'تاريخ البيع', items: 'المواد', sku: 'الباركود', sell_price: 'سعر البيع', unit_cost: 'سعر الشراء', old_total: 'المجموع قبل', old_payment: 'الدفع قبل', old_quantity: 'الكمية قبل', new_quantity: 'الكمية بعد', moved_balance: 'الدين المنقول', partial: 'إرجاع جزئي', restore_stock: 'رجع للمخزون', result: 'النتيجة', tab: 'القسم', mode: 'النوع', trial_ends_at: 'نهاية التجربة', subscription_ends_at: 'نهاية الاشتراك' };
// Row numbers of the database: they say nothing to the shop owner.
const internal = new Set(['product_id', 'warehouse_id', 'voucher_id', 'kept', 'merged', 'moved_invoices']);
const words: Record<string, string> = { ...paymentMethods, credit: 'آجل', expense: 'مصروف', receipt: 'قبض', deleted: 'محذوف', invoices: 'الفواتير', customers: 'العملاء', suppliers: 'الموردين', products: 'المنتجات', ...ROLE_LABELS };
const detailText = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'نعم' : 'لا';
  if (typeof value === 'number') return value.toLocaleString('en-US');
  if (Array.isArray(value)) return value.map(item => item && typeof item === 'object' && 'name' in item ? `${item.name} ×${item.quantity ?? 1}` : detailText(item)).join('، ');
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  if (/^-?\d+\.\d+$/.test(text)) return Number(text).toLocaleString('en-US');
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) return formatBaghdadDateTime(text).date;
  return Object.hasOwn(words, text) ? words[text] : text;
};
const detailsOf = (details: Record<string, unknown> | null) => Object.entries(details || {}).filter(([key, value]) => !internal.has(key) && value !== null && value !== '').map(([key, value]) => `${detailNames[key] || key}: ${detailText(value)}`).join(' · ');

type Log = { id: string; user_id: string | null; user_name: string; action: string; entity_type: string; entity_id: string | null; details: Record<string, unknown>; created_at: string };

export default function AuditLogPage() {
  const { can, loading: roleLoading } = useUserRole();
  const allowed = can('view_audit_logs');
  const [logs, setLogs] = useState<Log[]>([]);
  // Names come from the profile behind the DB-stamped user_id; the stored user_name is whatever the member called themselves.
  const [members, setMembers] = useState<Record<string, string>>({});
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('all');
  const [page, setPage] = useState(1);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const request = useRef(0);
  const pageSize = 30;
  const load = useCallback(async () => {
    const mine = ++request.current;
    setState('loading');
    let query = supabase.from('audit_logs').select('id,user_id,user_name,action,entity_type,entity_id,details,created_at').order('created_at', { ascending: false });
    if (action !== 'all') query = query.eq('action', action);
    const [{ data, error }, { data: profiles }] = await Promise.all([
      query.range((page - 1) * pageSize, page * pageSize - 1),
      supabase.from('user_profiles').select('id,full_name,email'),
    ]);
    if (mine !== request.current) return;
    if (error) { console.error('Failed to load the audit log:', friendlyError(error)); setLogs([]); setState('error'); return; }
    setState('ready');
    setMembers(Object.fromEntries((profiles || []).map(profile => [profile.id, [profile.full_name, profile.email].filter(Boolean).join(' · ')])));
    setLogs((data || []) as Log[]);
  }, [page, action]);
  useEffect(() => { if (allowed) void load(); }, [load, allowed]);
  const memberName = useCallback((log: Log) => (log.user_id && members[log.user_id]) || log.user_name, [members]);
  const visible = useMemo(() => logs.filter(log => `${memberName(log)} ${labels[log.action] || log.action} ${detailsOf(log.details)} ${JSON.stringify(log.details)}`.toLowerCase().includes(search.toLowerCase())), [logs, memberName, search]);
  const actions = Object.keys(labels);
  if (roleLoading) return <div className="p-8" dir="rtl">جاري التحقق...</div>;
  if (!allowed) return <div className="p-8 text-center" dir="rtl">ليس لديك صلاحية للوصول لهذه الصفحة</div>;
  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#09090B] p-4 text-slate-100 sm:p-8">
    <div className="flex items-center gap-3"><div className="rounded-2xl bg-orange-500/15 p-3 text-orange-300"><Activity /></div><div><h1 className="text-2xl font-bold">سجل الحركات</h1><p className="mt-1 text-sm text-slate-400">تتبع العمليات الحساسة التي نفذها فريقك.</p></div></div>
    <div className="flex flex-wrap gap-3"><div className="relative min-w-64 flex-1"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input value={search} onChange={e => setSearch(e.target.value)} aria-label="بحث في هذه الصفحة" placeholder="بحث في هذه الصفحة باسم الموظف أو التفاصيل..." className="bg-[#141417] pr-10" /></div><select aria-label="نوع الحركة" value={action} onChange={e => { setAction(e.target.value); setPage(1); }} className="rounded-xl border border-white/[0.07] bg-[#141417] px-4 py-2 text-sm"><option value="all">كل الحركات</option>{actions.map(item => <option key={item} value={item}>{labels[item] || item}</option>)}</select></div>
    <Card className="overflow-hidden border-white/[0.07] bg-[#141417] shadow-xl"><CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full min-w-[820px] text-sm"><thead><tr className="border-b bg-[#18181B] text-right text-slate-400"><th className="px-4 py-3">الموظف</th><th className="px-4 py-3">نوع الحركة</th><th className="px-4 py-3">التفاصيل</th><th className="px-4 py-3">التاريخ والوقت</th></tr></thead><tbody>{visible.map(log => <tr key={log.id} className="border-b border-white/[0.07]"><td className="px-4 py-4 font-semibold">{memberName(log)}</td><td className="px-4 py-4"><Badge className={colors[log.action] || 'bg-[#18181B] text-slate-300'}>{labels[log.action] || log.action}</Badge></td><td className="max-w-md px-4 py-4 text-slate-300">{detailsOf(log.details) || '—'}</td><td className="whitespace-nowrap px-4 py-4 text-slate-400">{formatBaghdadDateTime(log.created_at).date} · {formatBaghdadDateTime(log.created_at).time}</td></tr>)}</tbody></table>{!visible.length && <p className="p-10 text-center text-slate-400">{state === 'loading' ? 'جاري التحميل...' : state === 'error' ? 'تعذر تحميل السجل. تأكد من الاتصال ثم أعد فتح الصفحة.' : 'لا توجد حركات مطابقة.'}</p>}</div><div className="flex items-center justify-between border-t p-3"><Button variant="outline" size="sm" data-pagination disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronRight className="ml-1 h-4 w-4" /> السابق</Button><span className="text-sm text-slate-400">صفحة {page}</span><Button variant="outline" size="sm" data-pagination disabled={logs.length < pageSize} onClick={() => setPage(p => p + 1)}>التالي <ChevronLeft className="mr-1 h-4 w-4" /></Button></div></CardContent></Card>
  </div>;
}
