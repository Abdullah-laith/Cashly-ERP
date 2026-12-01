'use client';

import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { FormEvent, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { getVouchers } from '@/lib/finance';
import { supabase } from '@/lib/supabase';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { Plus, X } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';
import { logAuditEvent } from '@/lib/audit';
import { invalidateCache } from '@/src/lib/fast-cache';
import { useOrganization } from '@/components/organization-provider';

const categories = ['إيجار', 'كهرباء', 'رواتب', 'نقل', 'مصاريف نثرية', 'مشتريات', 'أخرى'];
const paymentMethods = ['نقداً', 'بطاقة', 'تحويل مصرفي', 'آجل'];
const arabicNumber = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،]/g, '').replace(/٫/g, '.');
const parseAmount = (value: string) => Number(arabicNumber(value)) || 0;

type VoucherForm = { type: 'expense' | 'receipt'; category: string; amount: string; date: string; paymentMethod: string; description: string };
const initialForm = (type: 'expense' | 'receipt' = 'expense'): VoucherForm => ({ type, category: categories[0], amount: '', date: new Date().toISOString().slice(0, 10), paymentMethod: paymentMethods[0], description: '' });

export default function ExpensesPage() {
  useCurrencySubscription();
  const searchParams = useSearchParams();
  const { organizationId } = useOrganization();
  const [vouchers, setVouchers] = useState<any[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [parties, setParties] = useState<any[]>([]);
  const [partyType, setPartyType] = useState<'customer' | 'supplier'>('customer');
  const [partyId, setPartyId] = useState('');
  const [treasuryId, setTreasuryId] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<VoucherForm>(initialForm);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');

  const loadVouchers = async () => {
    try {
      const [expenseRows, receiptRows, treasuryRows, customerRows, supplierRows] = await Promise.all([
        getVouchers('expense'), getVouchers('receipt'), supabase.from('treasuries').select('id, name').order('name'), supabase.from('customers').select('id, name').is('deleted_at', null).order('name'), supabase.from('suppliers').select('id, name').is('deleted_at', null).order('name'),
      ]);
      setVouchers([...expenseRows, ...receiptRows].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()));
      setTreasuries(treasuryRows.data || []); setTreasuryId(current => current || treasuryRows.data?.[0]?.id || '');
      setParties((customerRows.data || []).map(item => ({ ...item, partyType: 'customer' })).concat((supplierRows.data || []).map(item => ({ ...item, partyType: 'supplier' }))));
    } catch (loadError) { setError(loadError instanceof Error ? loadError.message : 'تعذر تحميل السندات'); soundEngine.playError(); }
  };
  useEffect(() => {
    void loadVouchers();
    const action = searchParams.get('action');
    if (action === 'new-receipt' || action === 'new-expense') {
      setForm(initialForm(action === 'new-receipt' ? 'receipt' : 'expense'));
      setShowForm(true);
    }
  }, [searchParams]);

  const saveVoucher = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    const amount = parseAmount(form.amount);
    if (amount <= 0) { setError('أدخل مبلغاً صحيحاً أكبر من صفر'); soundEngine.playError(); return; }
    setIsSubmitting(true); setError('');
    const payload: Record<string, unknown> = { type: form.type, amount, description: form.description.trim() || form.category, category: form.category, payment_method: form.paymentMethod, transaction_date: form.date, treasury_id: treasuryId || null, account_id: partyId || null, party_type: partyType };
    if (organizationId) payload.organization_id = organizationId;
    try {
      const { data, error: saveError } = await supabase.from('vouchers').insert(payload).select().single();
      if (saveError) throw saveError;
      await logAuditEvent({ action: 'create_voucher', entityType: 'voucher', entityId: data?.id, details: { type: form.type, category: form.category, amount, payment_method: form.paymentMethod } });
      invalidateCache('expenses'); invalidateCache('finance'); invalidateCache('dashboard');
      soundEngine.playSave(); setVouchers(current => [data, ...current]); setForm(initialForm()); setPartyId(''); setShowForm(false);
    } catch (saveError) { setError(saveError instanceof Error ? saveError.message : 'تعذر حفظ السند'); soundEngine.playError(); }
    finally { setIsSubmitting(false); }
  };

  return <div dir="rtl" className="min-h-screen space-y-6 bg-[#0B1120] p-6 text-slate-100">
    <div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-sm text-slate-400">المالية</p><h1 className="text-2xl font-bold">سندات القبض والصرف</h1><p className="mt-1 text-sm text-slate-400">لتسجيل دفعات تسديد الديون الواردة من العملاء أو المدفوعات الصادرة للموردين بدون فاتورة.</p></div><div className="flex gap-2"><Button type="button" onClick={() => { setError(''); setForm(initialForm('receipt')); setShowForm(true); }} className="bg-emerald-600 text-white"><Plus className="ml-2 h-4 w-4" /> سند قبض</Button><Button type="button" onClick={() => { setError(''); setForm(initialForm('expense')); setShowForm(true); }} className="bg-gradient-to-r from-orange-500 to-amber-500 text-white"><Plus className="ml-2 h-4 w-4" /> سند صرف</Button></div></div>
    {error && <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/150/15 p-3 text-sm text-rose-300">{error}</p>}
    {showForm && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"><form onSubmit={saveVoucher} className="w-full max-w-2xl space-y-5 rounded-2xl bg-[#111C2E] p-6 shadow-2xl"><div className="flex items-center justify-between"><h2 className="text-xl font-bold">{form.type === 'receipt' ? 'إضافة سند قبض جديد' : 'إضافة سند صرف جديد'}</h2><Button type="button" variant="ghost" size="icon" aria-label="إغلاق" onClick={() => setShowForm(false)}><X className="h-4 w-4" /></Button></div><div className="grid gap-4 md:grid-cols-2"><label className="space-y-1 text-sm font-semibold">نوع السند / التصنيف<select className="h-10 w-full rounded-xl border border-[#263752] bg-[#111C2E] px-3 font-normal" value={form.category} onChange={event => setForm({ ...form, category: event.target.value })}>{categories.map(category => <option key={category}>{category}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">المبلغ ({currencySymbol()})<CurrencyInput placeholder="مثال: ١٥٠٬٠٠٠" value={form.amount} onValueChange={value => setForm({ ...form, amount: value })} required /></label><label className="space-y-1 text-sm font-semibold">التاريخ<Input type="date" value={form.date} onChange={event => setForm({ ...form, date: event.target.value })} required /></label><label className="space-y-1 text-sm font-semibold">الخزينة / الصندوق<select className="h-10 w-full rounded-xl border border-[#263752] bg-[#111C2E] px-3 font-normal" value={treasuryId} onChange={event => setTreasuryId(event.target.value)}><option value="">الصندوق الافتراضي</option>{treasuries.map(treasury => <option key={treasury.id} value={treasury.id}>{treasury.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">الطرف المرتبط<select className="h-10 w-full rounded-xl border border-[#263752] bg-[#111C2E] px-3 font-normal" value={`${partyType}:${partyId}`} onChange={event => { const [nextType, nextId] = event.target.value.split(':'); setPartyType(nextType as 'customer' | 'supplier'); setPartyId(nextId || ''); }}><option value="customer:">بدون طرف مرتبط</option>{parties.map(party => <option key={`${party.partyType}:${party.id}`} value={`${party.partyType}:${party.id}`}>{party.partyType === 'customer' ? 'عميل' : 'مورد'} · {party.name}</option>)}</select></label><label className="space-y-1 text-sm font-semibold">طريقة الدفع<select className="h-10 w-full rounded-xl border border-[#263752] bg-[#111C2E] px-3 font-normal" value={form.paymentMethod} onChange={event => setForm({ ...form, paymentMethod: event.target.value })}>{paymentMethods.map(method => <option key={method}>{method}</option>)}</select></label><label className="space-y-1 text-sm font-semibold md:col-span-2">البيان / الملاحظات<textarea className="min-h-24 w-full rounded-xl border border-[#263752] p-3 font-normal" placeholder="اكتب تفاصيل المصروف..." value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label></div><Button type="submit" disabled={isSubmitting} className={`w-full text-white ${form.type === 'receipt' ? 'bg-emerald-600' : 'bg-orange-500/150'}`}>{isSubmitting ? 'جارٍ الحفظ...' : 'حفظ السند'}</Button></form></div>}
    <div className="overflow-hidden rounded-2xl border border-[#263752]/80 bg-[#111C2E]"><Table><TableHeader><TableRow><TableHead>رقم السند</TableHead><TableHead>التاريخ</TableHead><TableHead>التصنيف / البيان</TableHead><TableHead>طريقة الدفع</TableHead><TableHead>المبلغ</TableHead></TableRow></TableHeader><TableBody>{vouchers.map(v => <TableRow key={v.id}><TableCell>{String(v.id).slice(0, 8)}</TableCell><TableCell>{new Date(v.transaction_date || v.created_at).toLocaleDateString('ar-IQ')}</TableCell><TableCell>{v.category || v.description || '—'}</TableCell><TableCell>{v.payment_method || '—'}</TableCell><TableCell className="font-bold">{Number(v.amount || 0).toLocaleString('en-US')} {currencySymbol()}</TableCell></TableRow>)}</TableBody></Table></div>
  </div>;
}
