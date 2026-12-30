'use client';
import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { formatMoney } from '@/lib/currency';
import { friendlyError } from '@/lib/friendly-error';
import { paymentMethodLabel } from '@/lib/payment-methods';
import { currencyDecimals } from '@/lib/currency';
import { lineTotal, qtyLabel } from '@/lib/quantity';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Invoice = {
  id: string;
  invoice_number?: string | null;
  total_amount: number;
  subtotal_amount?: number | null;
  shipping_amount?: number | null;
  warehouse_id?: string | null;
  payment_method?: string | null;
};
type Product = { id: string; name: string; sell_price: number; sku: string | null; code: string | null; by_weight?: boolean | null };
type Line = { id: string; name: string; price: number; quantity: number; product_id: string; by_weight?: boolean };

export function Exchange({
  invoice,
  close,
  saved,
}: {
  invoice: Invoice;
  close: () => void;
  saved: (message: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [lines, setLines] = useState<Line[]>([]),
    [products, setProducts] = useState<Product[]>([]);
  const [lineId, pickLine] = useState(''),
    [productId, pickProduct] = useState(''),
    [query, search] = useState('');
  const [qty, count] = useState('1'),
    [units, replace] = useState('1'),
    [restore, restock] = useState(true);
  const [busy, wait] = useState(false),
    [error, say] = useState(''),
    [ready, enable] = useState(false);
  const operation = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let alive = true;
    void Promise.all([
      supabase
        .from('invoice_items')
        .select('id,product_id,quantity,price,products(name,by_weight)')
        .eq('invoice_id', invoice.id),
      supabase.from('products').select('id,name,sell_price,sku,code,by_weight').is('deleted_at', null).order('name'),
    ]).then(([items, goods]) => {
      if (!alive) return;
      if (items.error || goods.error || !items.data.length) {
        say('تعذّر تحميل الأصناف، أعد فتح الفاتورة');
        return;
      }
      const rows = items.data.map((i) => ({
        ...i,
        name: (i.products as unknown as { name?: string })?.name || 'منتج',
        by_weight: !!(i.products as unknown as { by_weight?: boolean })?.by_weight,
        quantity: Number(i.quantity),
        price: Number(i.price),
      }));
      setLines(rows);
      pickLine(rows[0].id);
      setProducts(goods.data);
      enable(true);
    });
    return () => {
      alive = false;
      modal.close();
    };
  }, [invoice.id]);
  const line = lines.find((l) => l.id === lineId),
    product = products.find((p) => p.id === productId);
  const amount = (price: number, units: number) => lineTotal(price, units, currencyDecimals());
  const full = lines.length === 1 && Number(qty) === line?.quantity;
  const goods = Number(invoice.subtotal_amount) || lines.reduce((sum, x) => sum + amount(x.price, x.quantity), 0);
  const net = Number(invoice.total_amount) - Number(invoice.shipping_amount || 0);
  const refund = full
    ? Number(invoice.total_amount)
    : Math.round((line ? amount(line.price, line.quantity) - amount(line.price, Math.max(0, Number((line.quantity - Number(qty)).toFixed(3)))) : 0) * (goods ? net / goods : 1) * 100) / 100;
  const difference = amount(product?.sell_price || 0, Number(units) || 0) - refund;
  const matches = products.filter(
    (p) =>
      (!restore || p.id !== line?.product_id) &&
      [p.name, p.sku, p.code].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  const allowed = (text: string, byWeight?: boolean | null) =>
    (byWeight ? /^\d{1,6}(\.\d{1,3})?$/ : /^[1-9]\d{0,5}$/).test(text) && Number(text) > 0;
  const valid =
    !!line &&
    !!product &&
    (!restore || product.id !== line.product_id) &&
    allowed(qty, line.by_weight) &&
    allowed(units, product.by_weight) &&
    Number(qty) <= line.quantity &&
    refund >= 0;
  const label = (n: number) =>
    n > 0 ? 'يُستلم من الزبون ' + formatMoney(n) : n < 0 ? 'يُعاد للزبون ' + formatMoney(-n) : 'بدون فرق';
  async function submit() {
    if (busy || !valid || !line || !product) return;
    const args = {
      p_invoice: invoice.id,
      p_line: line.id,
      p_quantity: Number(qty),
      p_product: product.id,
      p_units: Number(units),
      p_original_qty: line.quantity,
      p_original_total: invoice.total_amount,
      p_price: product.sell_price,
      p_refund: refund,
      p_restore: restore,
    };
    const key = JSON.stringify(args);
    if (operation.current?.key !== key) operation.current = { key, id: crypto.randomUUID() };
    wait(true);
    say('');
    try {
      const { data, error } = await supabase.rpc('exchange_pos_item', {
        ...args,
        p_operation: operation.current.id,
      });
      if (error || !data?.number)
        return say(friendlyError(error, 'تعذر تأكيد الاستبدال، راجع السجل قبل المحاولة مجدداً'));
      saved('تم الاستبدال · ' + data.number + ' · ' + label(Number(data.difference)));
    } finally {
      wait(false);
    }
  }
  return (
    <dialog
      dir="rtl"
      ref={dialog}
      aria-label="استبدال منتج"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="m-auto max-h-[90dvh] w-[min(94vw,32rem)] overflow-auto rounded-2xl border border-white/10 bg-[#141417] p-5 text-sm text-white backdrop:bg-black/70"
    >
      <h2 className="text-xl font-bold">استبدال منتج</h2>
      <p className="mb-4 text-slate-400">
        {invoice.invoice_number} · {paymentMethodLabel(invoice.payment_method)} · من نفس المخزن بسعر المفرد
      </p>
      <fieldset disabled={!ready || busy} className="grid min-w-0 gap-3">
        <label>
          القطعة المرتجعة
          <select
            className="pos-field mt-1 h-10 w-full"
            value={lineId}
            onChange={(e) => {
              pickLine(e.target.value);
              count('1');
              pickProduct('');
            }}
          >
            {lines.map((l) => (
              <option value={l.id} key={l.id}>
                {l.name} × {qtyLabel(l.quantity, l.by_weight)}
              </option>
            ))}
          </select>
        </label>
        <label>
          الكمية المرتجعة
          <Input
            type="number"
            min={line?.by_weight ? '0.001' : '1'}
            step={line?.by_weight ? '0.001' : '1'}
            max={line?.quantity}
            value={qty}
            onChange={(e) => count(e.target.value)}
          />
        </label>
        <label>
          <input type="checkbox" checked={restore} onChange={(e) => restock(e.target.checked)} /> إعادة القطعة
          للمخزون السليم
        </label>
        <label>
          البديل
          <Input
            placeholder="اسم المنتج أو الباركود"
            value={query}
            onChange={(e) => {
              search(e.target.value);
              pickProduct('');
            }}
          />
        </label>
        <select
          aria-label="المنتج البديل"
          className="pos-field h-10 w-full"
          value={productId}
          onChange={(e) => pickProduct(e.target.value)}
        >
          <option value="">اختر المنتج البديل</option>
          {matches.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {formatMoney(p.sell_price)}
            </option>
          ))}
        </select>
        <label>
          {product?.by_weight ? 'وزن البديل (كغم)' : 'كمية البديل'}
          <Input type="number" min={product?.by_weight ? '0.001' : '1'} step={product?.by_weight ? '0.001' : '1'} value={units} onChange={(e) => replace(e.target.value)} />
        </label>
        {valid && (
          <div className="rounded-xl border border-white/10 p-3">
            قيمة الإرجاع {formatMoney(refund)} · البديل{' '}
            {formatMoney(amount(Number(product?.sell_price), Number(units)))}
            <b className="mt-2 block text-lg text-orange-300">{label(difference)}</b>
            <p className="text-xs text-slate-400">
              تأكّد من تسوية الفرق بنفس طريقة الدفع قبل التأكيد. النظام يسجّل العملية فقط.
            </p>
          </div>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="mt-3 text-rose-300">
          {error}
        </p>
      )}
      <div className="mt-4 flex gap-2">
        <Button disabled={busy || !valid} onClick={submit}>
          {busy ? 'جارٍ التأكيد' : 'تأكيد الاستبدال'}
        </Button>
        <Button variant="outline" disabled={busy} onClick={close}>
          إلغاء
        </Button>
      </div>
    </dialog>
  );
}
