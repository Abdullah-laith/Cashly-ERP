'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Printer, Undo2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { catalogPages } from '@/lib/catalog-pages';
import { formatMoney, useCurrencySubscription } from '@/lib/currency';
import { formatBaghdadDateTime, utc } from '@/lib/date-format';
import { friendlyError } from '@/lib/friendly-error';
import { printReportPDF } from '@/lib/print-engine';
import { qtyLabel } from '@/lib/quantity';
import { returnedByPurchase, supplierStatement, type StatementRow, type SupplierPayment, type SupplierPurchase, type SupplierReturn } from '@/lib/supplier-statement';
import { useOrganization } from '@/components/organization-provider';
import { PurchaseReturn } from '@/components/PurchaseReturn';
import { ShowMore, useShown } from '@/components/ui/ShowMore';
import { Button, buttonVariants } from '@/components/ui/button';

type Supplier = { id: string; name: string; phone: string | null; balance: number | null };
const kinds: Record<StatementRow['kind'], string> = { purchase: 'شراء', return: 'إرجاع بضاعة', payment: 'تسديد' };
const tones: Record<StatementRow['kind'], string> = { purchase: 'text-slate-100', return: 'text-amber-300', payment: 'text-emerald-300' };
const howPaid = (row: StatementRow) => row.kind === 'payment' ? row.note || 'نقداً' : row.cash ? 'نقدي' : 'على الحساب';
const cell = 'px-4 py-3 text-right';

function Statement() {
  useCurrencySubscription();
  const id = useSearchParams().get('id') || '';
  const { organization, can } = useOrganization();
  const [supplier, setSupplier] = useState<Supplier | null>(null);
  const [purchases, setPurchases] = useState<SupplierPurchase[]>([]);
  const [returns, setReturns] = useState<SupplierReturn[]>([]);
  const [payments, setPayments] = useState<SupplierPayment[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [returning, setReturning] = useState<SupplierPurchase | null>(null);
  const shown = useShown(30, id);

  const load = useCallback(async () => {
    const [who, bought, back, paid, weighed] = await Promise.all([
      supabase.from('suppliers').select('id, name, phone, balance').eq('id', id).maybeSingle(),
      catalogPages<SupplierPurchase>((a, b) => supabase.from('purchases').select('id, product_id, product_name, quantity, unit_cost, total_cost, payment_type, money_applied, created_at').eq('supplier_id', id).is('deleted_at', null).order('created_at').order('id').range(a, b)),
      catalogPages<SupplierReturn>((a, b) => supabase.from('purchase_returns').select('id, purchase_id, product_name, quantity, amount, cash, note, created_at').eq('supplier_id', id).order('created_at').order('id').range(a, b)),
      supabase.rpc('supplier_payments', { p_supplier: id }),
      catalogPages<{ id: string }>((a, b) => supabase.from('products').select('id').eq('by_weight', true).order('id').range(a, b)),
    ]);
    const failed = who.error || bought.error || back.error || paid.error || weighed.error;
    if (failed) return setError(friendlyError(failed, 'تعذر تحميل كشف المورد'));
    if (!who.data) return setError('المورد غير موجود');
    setError(''); setSupplier(who.data as Supplier); setPayments((paid.data || []) as SupplierPayment[]);
    const kilos = new Set((weighed.data || []).map(row => row.id));
    setPurchases((bought.data || []).map(row => ({ ...row, by_weight: !!row.product_id && kilos.has(row.product_id), created_at: utc(row.created_at) }))); setReturns(back.data || []);
  }, [id]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  const balance = Number(supplier?.balance || 0);
  const sheet = useMemo(() => supplierStatement(balance, purchases, returns, payments), [balance, purchases, returns, payments]);
  const sentBack = useMemo(() => returnedByPurchase(returns), [returns]);
  const left = (row?: SupplierPurchase) => row ? Math.round((Number(row.quantity) - (sentBack.get(row.id) || 0)) * 1000) / 1000 : 0;
  const print = () => void printReportPDF({
    title: `كشف حساب المورد — ${supplier?.name}`, organization, period: supplier?.phone || '',
    columns: [{ key: 'date', label: 'التاريخ' }, { key: 'kind', label: 'الحركة' }, { key: 'title', label: 'البيان' }, { key: 'amount', label: 'المبلغ' }, { key: 'how', label: 'الدفع' }, { key: 'balance', label: 'المطلوب بعدها' }],
    rows: [...sheet.rows.map(row => ({ date: formatBaghdadDateTime(row.at).date, kind: kinds[row.kind], title: row.kind === 'payment' ? '' : `${row.title} × ${qtyLabel(row.quantity, row.byWeight)}`, amount: formatMoney(row.amount), how: howPaid(row), balance: formatMoney(row.balance) })),
      ...(sheet.opening ? [{ date: '', kind: 'رصيد سابق', title: '', amount: formatMoney(sheet.opening), how: '', balance: formatMoney(sheet.opening) }] : [])],
    summary: [{ label: 'اشتريت منه', value: formatMoney(sheet.bought) }, { label: 'رجّعت له', value: formatMoney(sheet.returned) }, { label: 'سدّدت له', value: formatMoney(sheet.paid) }],
    totalLabel: balance < 0 ? 'إلك عنده' : 'المطلوب له', totalValue: formatMoney(Math.abs(balance)),
  });

  return (
    <div dir="rtl" className="space-y-5 p-4 sm:p-6">
      <Link href="/dashboard/purchases/suppliers" className="inline-flex items-center gap-1 text-sm text-slate-400 hover:text-orange-300"><ArrowRight className="h-4 w-4" />الموردون</Link>
      {error && <p role="alert" className="rounded-xl bg-rose-500/15 p-3 text-sm text-rose-300">{error}</p>}
      {!supplier ? !error && <p role="status" className="p-10 text-center text-slate-400">جاري تحميل الكشف...</p> : <>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h1 className="text-2xl font-bold">{supplier.name}</h1><p className="mt-1 text-sm text-slate-400"><bdi dir="ltr">{supplier.phone || ''}</bdi>{!supplier.phone && 'بدون رقم هاتف'}</p></div>
          <div className="flex gap-2">{can('manage_finance') && balance > 0 && <Link href="/dashboard/debts?tab=suppliers" className={buttonVariants({ variant: 'outline' })}>تسديد</Link>}<Button variant="outline" onClick={print}><Printer className="ml-2 h-4 w-4" />طباعة الكشف</Button></div>
        </div>
        <div className="rounded-2xl border border-white/[0.07] bg-[#141417] p-5">
          <p className="text-sm text-slate-400">{balance < 0 ? 'إلك عند المورد' : 'المطلوب منك للمورد'}</p>
          <p className={`mt-1 text-3xl font-bold tabular-nums ${balance > 0 ? 'text-orange-300' : 'text-emerald-300'}`}>{formatMoney(Math.abs(balance))}</p>
          <p className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-400"><span>اشتريت منه <b className="tabular-nums text-slate-100">{formatMoney(sheet.bought)}</b></span><span>سدّدت له <b className="tabular-nums text-slate-100">{formatMoney(sheet.paid)}</b></span><span>رجّعت له <b className="tabular-nums text-slate-100">{formatMoney(sheet.returned)}</b></span></p>
        </div>
        {notice && <p role="status" className="rounded-xl bg-emerald-500/10 p-3 text-sm text-emerald-300">{notice}</p>}
        {sheet.rows.length === 0 && !sheet.opening ? <p className="rounded-2xl border border-dashed border-white/10 p-10 text-center text-slate-400">ما بيناتكم أي حركة لحد الآن. سجّل شراء من هذا المورد ويطلع هنا.</p> : <div className="overflow-hidden rounded-2xl border border-white/[0.07] bg-[#141417]">
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead className="border-b border-white/[0.07] bg-white/[0.03] text-xs text-slate-400"><tr><th className={cell}>الحركة</th><th className={cell}>المبلغ</th><th className={`${cell} hidden sm:table-cell`}>الدفع</th><th className={cell}>المطلوب بعدها</th><th className={cell}><span className="sr-only">إجراء</span></th></tr></thead>
            <tbody>
              {sheet.rows.slice(0, shown.count).map(row => <tr key={row.kind + row.key} className="border-b border-white/[0.05] last:border-0">
                <td className={cell}><span className={`font-bold ${tones[row.kind]}`}>{kinds[row.kind]}</span>{row.kind !== 'payment' && <span className="text-slate-300"> · <bdi>{row.title}</bdi> × <bdi>{qtyLabel(row.quantity, row.byWeight)}</bdi></span>}<span className="mt-0.5 block text-xs text-slate-500">{formatBaghdadDateTime(row.at).date}<span className="sm:hidden"> · {howPaid(row)}</span>{row.kind === 'return' && row.note ? ` · ${row.note}` : ''}{row.purchase && sentBack.get(row.key) ? ` · رجّعت منه ${qtyLabel(sentBack.get(row.key), row.byWeight)}` : ''}</span></td>
                <td className={`${cell} whitespace-nowrap tabular-nums`}>{formatMoney(row.amount)}</td>
                <td className={`${cell} hidden text-slate-400 sm:table-cell`}>{howPaid(row)}</td>
                <td className={`${cell} whitespace-nowrap tabular-nums text-slate-300`}>{formatMoney(row.balance)}</td>
                <td className={cell}>{row.purchase && left(row.purchase) > 0 && <Button size="sm" variant="outline" onClick={() => { setNotice(''); setReturning(row.purchase!); }}><Undo2 className="ml-1 h-3.5 w-3.5" />إرجاع</Button>}</td>
              </tr>)}
              {sheet.opening !== 0 && shown.count >= sheet.rows.length && <tr><td className={cell}><span className="font-bold">رصيد سابق</span><span className="mt-0.5 block text-xs text-slate-500">قبل أول حركة مسجلة هنا</span></td><td className={`${cell} tabular-nums`}>{formatMoney(sheet.opening)}</td><td className="hidden sm:table-cell" /><td className={`${cell} tabular-nums text-slate-300`}>{formatMoney(sheet.opening)}</td><td /></tr>}
            </tbody>
          </table></div>
          <ShowMore total={sheet.rows.length} {...shown} />
        </div>}
      </>}
      {returning && supplier && <PurchaseReturn purchase={{ ...returning, supplier_name: supplier.name }} left={left(returning)} owed={balance} close={() => setReturning(null)} saved={message => { setReturning(null); setNotice(message); void load(); }} />}
    </div>
  );
}

export default function SupplierStatementPage() { return <Suspense><Statement /></Suspense>; }
