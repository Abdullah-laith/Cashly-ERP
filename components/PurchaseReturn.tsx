'use client';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatMoney } from '@/lib/currency';
import { friendlyError } from '@/lib/friendly-error';
import { quantityHint, quantityNumber } from '@/lib/whole-number';
import { qtyLabel } from '@/lib/quantity';
import { invalidateCache } from '@/src/lib/fast-cache';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type Returnable = { id: string; product_name: string | null; supplier_name?: string | null; unit_cost: number | null; by_weight?: boolean | null };

/** Sends part of one purchase back: the stock goes down, and the money comes back in cash or off the supplier's debt. */
export function PurchaseReturn({ purchase, left, owed, close, saved }: {
  purchase: Returnable;
  /** what is still here of this purchase */ left: number;
  /** what the store owes this supplier, when known */ owed?: number;
  close: () => void;
  saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [quantity, setQuantity] = useState('');
  const [cash, setCash] = useState(owed !== undefined && owed <= 0);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef(''); // the same press sent twice is saved once
  useEffect(() => { dialog.current?.showModal(); }, []);
  const weighed = purchase.by_weight || !Number.isInteger(left);
  const count = quantityNumber(quantity, weighed);
  const value = (count || 0) * Number(purchase.unit_cost || 0);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!count) return setError(quantityHint(weighed));
    if (count > left) return setError(`الباقي من هذا الشراء ${qtyLabel(left, weighed)}`);
    setBusy(true); setError('');
    request.current ||= crypto.randomUUID();
    const { data, error: failed } = await supabase.rpc('return_purchase', { p_purchase: purchase.id, p_quantity: count, p_cash: cash, p_note: note.trim() || null, p_request: request.current });
    setBusy(false);
    if (failed) return setError(friendlyError(failed, 'تعذر حفظ الإرجاع'));
    for (const key of ['products', 'purchases', 'dashboard']) invalidateCache(key);
    const amount = Number((data as { amount?: number } | null)?.amount ?? value);
    saved(`تم الإرجاع · ${cash ? `دخل الصندوق ${formatMoney(amount)}` : `نقص دين المورد ${formatMoney(amount)}`}`);
  }

  return (
    <dialog ref={dialog} dir="rtl" aria-label="إرجاع بضاعة للمورد" onCancel={event => { event.preventDefault(); if (!busy) close(); }}
      className="m-auto max-h-[90dvh] w-[min(94vw,28rem)] overflow-auto rounded-2xl border border-white/10 bg-[#141417] p-5 text-sm text-slate-100 backdrop:bg-black/70">
      <form onSubmit={submit} className="space-y-4">
        <div><h2 className="text-lg font-bold">إرجاع بضاعة للمورد</h2><p className="mt-1 text-slate-400">{purchase.product_name || 'بضاعة'}{purchase.supplier_name ? ` · ${purchase.supplier_name}` : ''}</p></div>
        <label className="block">{weighed ? 'الوزن المرتجع (كغم)' : 'الكمية المرتجعة'}<span className="text-slate-400"> · الباقي من هذا الشراء {qtyLabel(left, weighed)}</span>
          <Input autoFocus inputMode="decimal" className="mt-1" value={quantity} onChange={event => { setQuantity(event.target.value); request.current = ''; }} />
        </label>
        <div role="radiogroup" aria-label="المبلغ" className="grid grid-cols-2 gap-2">
          {([[false, 'ينقص من دينه'], [true, 'رجّع المبلغ نقداً']] as const).map(([value, label]) => <button key={label} type="button" role="radio" aria-checked={cash === value} onClick={() => { setCash(value); request.current = ''; }} className={`min-h-10 rounded-xl border px-2 transition-colors ${cash === value ? 'border-orange-400 bg-orange-500/15 font-bold text-orange-200' : 'border-white/10 text-slate-300 hover:border-white/20'}`}>{label}</button>)}
        </div>
        <label className="block">السبب (اختياري)<Input className="mt-1" maxLength={300} value={note} onChange={event => setNote(event.target.value)} /></label>
        {value > 0 && <p className="text-slate-300">قيمة الإرجاع <b className="tabular-nums text-emerald-300">{formatMoney(value)}</b>{!cash && owed !== undefined && value > owed ? <span className="mt-1 block text-xs text-amber-300">أكثر من دينه، فالفرق يبقى إلك عنده.</span> : null}</p>}
        {error && <p role="alert" className="rounded-lg bg-rose-500/15 px-3 py-2 text-rose-300">{error}</p>}
        <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={busy} onClick={close}>إلغاء</Button><Button type="submit" disabled={busy} className="bg-orange-500 text-white">{busy ? 'جارٍ الحفظ...' : 'تأكيد الإرجاع'}</Button></div>
      </form>
    </dialog>
  );
}
