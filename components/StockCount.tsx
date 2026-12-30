'use client';
import { useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { productBarcode } from '@/lib/product-code';
import { invalidateCache } from '@/src/lib/fast-cache';
import { qtyLabel } from '@/lib/quantity';
type Ref = { id: string; name: string };
type Product = Ref & { sku?: string | null; code?: string | null; by_weight?: boolean | null };
type Stock = { warehouse_id: string; product_id: string; quantity: number };
type Entry = {
  id: string;
  product_name: string;
  warehouse_name: string;
  before_qty: number;
  counted: number;
  damaged: number;
  note: string;
  created_at: string;
};
export function StockCount({
  products,
  warehouses,
  stocks,
  reload,
}: {
  products: Product[];
  warehouses: Ref[];
  stocks: Stock[];
  reload: () => Promise<void>;
}) {
  const [warehouse, choose] = useState(''),
    [term, search] = useState(''),
    [selected, pick] = useState<{ product: Product; before: number; id: string } | null>(null);
  const [amount, count] = useState(''),
    [damage, damaged] = useState('0'),
    [note, write] = useState(''),
    [busy, wait] = useState(false),
    [status, say] = useState('');
  const [rows, set] = useState<Entry[]>([]);
  const quantities = new Map(
    stocks.filter((s) => s.warehouse_id === warehouse).map((s) => [s.product_id, Number(s.quantity)]),
  );
  const q = term.trim().toLowerCase();
  const matches = products.filter(
    (p) =>
      quantities.has(p.id) &&
      (p.name.toLowerCase().includes(q) || productBarcode(p).toLowerCase().includes(q)),
  );
  function reset() {
    pick(null);
    count('');
    damaged('0');
    write('');
    search('');
    say('');
  }
  function select(p: Product) {
    if (selected && selected.product.id !== p.id) {
      say('أكمل جرد الصنف الحالي أو ألغِه أولاً');
      return;
    }
    if (!selected) {
      pick({ product: p, before: quantities.get(p.id)!, id: crypto.randomUUID() });
      count(p.by_weight ? '' : '1');
    } else if (!p.by_weight) count(String(Number(amount) + 1)); // a scan cannot tell a weight
    search('');
    say('');
  }
  const sellable = Number(amount) - Number(damage);
  const valid = [amount, damage].every((v) => /^\d{1,12}(\.\d{1,3})?$/.test(v)) && sellable >= 0;
  async function history() {
    const { data, error } = await supabase
      .from('stock_counts')
      .select('id,product_name,warehouse_name,before_qty,counted,damaged,note,created_at')
      .order('created_at', { ascending: false })
      .limit(10);
    if (error) return say('تعذّر تحميل سجل الجرد');
    set(data);
  }
  async function save() {
    if (!selected || !valid || busy) return;
    wait(true);
    try {
      const { error } = await supabase.rpc('record_stock_count', {
        p_id: selected.id,
        p_warehouse: warehouse,
        p_product: selected.product.id,
        p_before: selected.before,
        p_count: Number(amount),
        p_damaged: Number(damage),
        p_note: note,
      });
      if (error)
        return say(
          /[ء-ي]/.test(error.message) ? error.message : 'تعذر تأكيد الجرد، راجع السجل قبل المحاولة مجدداً',
        );
      invalidateCache('products');
      invalidateCache('dashboard');
      reset();
      say('تم حفظ الجرد');
      await Promise.all([
        reload().catch(() => say('تم حفظ الجرد، أعد فتح المخزون لتحديث الكميات')),
        history(),
      ]);
    } finally {
      wait(false);
    }
  }
  return (
    <details
      className="mb-4 rounded-2xl border border-white/10 bg-[#141417] p-4 text-sm"
      onToggle={(e) => {
        if (e.currentTarget.open) void history();
      }}
    >
      <summary className="cursor-pointer font-bold">جرد المخزون بالباركود</summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        <p className="text-slate-400">
          اختر المخزن ثم امسح كل قطعة أو اكتب العدد الفعلي شاملاً التالف. الحفظ يعدّل الكمية المتاحة مباشرة.
        </p>
        <div className="flex flex-wrap gap-2">
          <select
            aria-label="مخزن الجرد"
            disabled={!!selected}
            className="rounded-lg bg-[#202126] px-3"
            value={warehouse}
            onChange={(e) => {
              choose(e.target.value);
              reset();
            }}
          >
            <option value="">اختر المخزن</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <Input
            disabled={!warehouse}
            className="max-w-sm"
            placeholder="باركود أو اسم المنتج"
            value={term}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              e.currentTarget.select(); // the next scan replaces this text instead of joining it
              const exact = matches.filter((p) => productBarcode(p).toLowerCase() === q);
              if (q && exact.length === 1) select(exact[0]);
              else say('اختر الصنف المطابق من النتائج');
            }}
          />
        </div>
        {q && (
          <div className="flex flex-wrap gap-2">
            {matches.slice(0, 10).map((p) => (
              <Button variant="outline" key={p.id} onClick={() => select(p)}>
                {p.name} · {productBarcode(p)}
              </Button>
            ))}
            {!matches.length && 'لا يوجد رصيد مسجّل لهذا الصنف في المخزن المحدد'}
          </div>
        )}
        {selected && (
          <>
            <strong>
              {selected.product.name} · المسجّل {qtyLabel(selected.before, selected.product.by_weight)}
            </strong>
            <div className="flex flex-wrap items-end gap-2">
              <label>
                {selected.product.by_weight ? 'الوزن الفعلي (كغم)' : 'العدد الفعلي'}
                <Input min="0" step={selected.product.by_weight ? '0.001' : '1'} type="number" value={amount} onChange={(e) => count(e.target.value)} />
              </label>
              <label>
                التالف منه
                <Input min="0" step={selected.product.by_weight ? '0.001' : '1'} type="number" value={damage} onChange={(e) => damaged(e.target.value)} />
              </label>
              <label>
                سبب الفرق أو التلف
                <Input maxLength={300} value={note} onChange={(e) => write(e.target.value)} />
              </label>
              <Button
                onClick={save}
                disabled={
                  !valid ||
                  !!q ||
                  ((Number(amount) !== selected.before || Number(damage) > 0) && !note.trim())
                }
              >
                اعتماد الجرد
              </Button>
              <Button variant="outline" onClick={reset}>
                إلغاء
              </Button>
            </div>
            <p className="text-orange-300">
              {valid
                ? 'فرق العد ' +
                  Number((Number(amount) - selected.before).toFixed(3)) +
                  ' · المتاح بعد استبعاد التالف ' +
                  Number(sellable.toFixed(3))
                : 'راجع الكميات'}
            </p>
          </>
        )}
        <p role="status">{status}</p>
        {rows.map((r) => (
          <div key={r.id} className="border-t border-white/10 py-2">
            {new Date(r.created_at).toLocaleString('ar-IQ-u-nu-latn')} · {r.warehouse_name} · {r.product_name}{' '}
            · المسجّل {r.before_qty} · الفعلي {r.counted} · التالف {r.damaged} · {r.note}
          </div>
        ))}
      </fieldset>
    </details>
  );
}
