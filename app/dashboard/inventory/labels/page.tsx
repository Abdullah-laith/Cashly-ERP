'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowRight, Printer, Search, Wand2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatMoney, useCurrencySubscription } from '@/lib/currency';
import { useUserRole } from '@/lib/permissions';
import { useOrganization } from '@/components/organization-provider';
import { barcodeConflict, productBarcode, randomStoreBarcode } from '@/lib/product-code';
import { printBarcodeLabels, type LabelSize } from '@/lib/print-engine';
import { invalidateCache } from '@/src/lib/fast-cache';
import { friendlyError } from '@/lib/friendly-error';
import { catalogPages } from '@/lib/catalog-pages';
import { normalizeCustomerText } from '@/lib/customer-normalization';

type Product = { id: string; name: string; sku: string | null; code: string | null; sell_price: number | null };

export default function BarcodeLabelsPage() {
  useCurrencySubscription();
  const { can } = useUserRole();
  const canManage = can('manage_inventory');
  const { organization } = useOrganization();
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [copies, setCopies] = useState<Record<string, number>>({});
  const [size, setSize] = useState<LabelSize>('thermal');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    catalogPages<Product>((a, b) => supabase.from('products_costed').select('id, name, sku, code, sell_price').is('deleted_at', null).order('name').order('id').range(a, b))
      .then(({ data, error }) => { if (error) toast.error(friendlyError(error, 'تعذر تحميل المنتجات')); setProducts(data || []); setLoading(false); });
  }, []);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const name = normalizeCustomerText(search);
    return products.filter(product => normalizeCustomerText(product.name).includes(name) || (productBarcode(product) || '').toLowerCase().includes(term));
  }, [products, search]);
  const total = products.reduce((sum, product) => sum + (productBarcode(product) ? copies[product.id] || 0 : 0), 0);

  const generate = async (product: Product) => {
    setBusy(product.id);
    try {
      let sku = randomStoreBarcode();
      for (let attempt = 0; await barcodeConflict(sku, product.id); attempt++) {
        if (attempt >= 4) throw new Error('تعذر توليد باركود فريد، حاول مرة أخرى');
        sku = randomStoreBarcode();
      }
      const { error } = await supabase.from('products').update({ sku, code: sku }).eq('id', product.id);
      if (error) throw error;
      setProducts(current => current.map(item => item.id === product.id ? { ...item, sku, code: sku } : item));
      setCopies(current => ({ ...current, [product.id]: current[product.id] || 1 }));
      invalidateCache('products');
      toast.success(`تم توليد باركود لـ ${product.name}`);
    } catch (error) { toast.error(friendlyError(error, 'تعذر توليد الباركود')); }
    finally { setBusy(null); }
  };

  const print = async () => {
    const labels = products.filter(product => productBarcode(product) && copies[product.id] > 0)
      .map(product => ({ name: product.name, barcode: productBarcode(product), price: formatMoney(Number(product.sell_price || 0)), copies: copies[product.id] }));
    if (!labels.length) return toast.error('اختر عدد الملصقات لمنتج واحد على الأقل');
    try { await printBarcodeLabels(labels, size, organization.business_name); }
    catch (error) { toast.error(friendlyError(error, 'تعذر تجهيز الملصقات')); }
  };

  const setCount = (id: string, value: number) => setCopies(current => ({ ...current, [id]: Math.max(0, Math.min(500, Math.floor(value) || 0)) }));

  return <div className="mx-auto max-w-4xl space-y-5" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><Link href="/dashboard/inventory" className="mb-1 inline-flex items-center gap-1 text-sm text-slate-400 hover:text-orange-400"><ArrowRight className="h-4 w-4" />المخزون</Link><h1 className="text-2xl font-bold">طباعة ملصقات الباركود</h1></div>
      <Button onClick={() => void print()} disabled={!total} className="bg-orange-500 text-white"><Printer className="ml-2 h-4 w-4" />طباعة {total ? `(${total} ملصق)` : ''}</Button>
    </div>

    <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/[0.07] bg-[#141417] p-4">
      <span className="text-sm text-slate-400">حجم الملصق:</span>
      {([['thermal', 'طابعة ملصقات 50×30 ملم'], ['a4', 'ورق A4 ملصقات (24 بالصفحة)']] as const).map(([value, label]) =>
        <button key={value} type="button" onClick={() => setSize(value)} className={`rounded-xl border px-3 py-1.5 text-sm ${size === value ? 'border-orange-500 bg-orange-500/15 text-orange-300' : 'border-white/[0.07] text-slate-300'}`}>{label}</button>)}
    </div>

    <div className="relative"><Search className="absolute right-3 top-3 w-4 text-slate-400" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder="ابحث باسم المنتج أو الباركود" className="pr-9" /></div>

    <div className="divide-y divide-white/[0.05] rounded-2xl border border-white/[0.07] bg-[#141417]">
      {loading ? <p className="p-6 text-center text-slate-400">جارٍ التحميل…</p> : visible.length === 0 ? <p className="p-6 text-center text-slate-400">لا توجد منتجات</p> : visible.map(product => {
        const barcode = productBarcode(product);
        return <div key={product.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="min-w-0"><p className="truncate font-bold">{product.name}</p><p className="text-xs text-slate-400">{barcode ? <span dir="ltr" className="tabular-nums">{barcode}</span> : 'بدون باركود'} · {formatMoney(Number(product.sell_price || 0))}</p></div>
          {barcode
            ? <label className="flex items-center gap-2 text-sm text-slate-400">عدد الملصقات<Input type="number" min={0} max={500} inputMode="numeric" value={copies[product.id] || ''} placeholder="0" onChange={event => setCount(product.id, Number(event.target.value))} className="h-9 w-20 text-center" /></label>
            : canManage && <Button size="sm" variant="outline" disabled={busy === product.id} onClick={() => void generate(product)}><Wand2 className="ml-2 h-4 w-4" />{busy === product.id ? 'جارٍ التوليد…' : 'توليد باركود'}</Button>}
        </div>;
      })}
    </div>
  </div>;
}
