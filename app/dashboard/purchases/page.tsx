'use client';

import { friendlyError } from '@/lib/friendly-error';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Plus } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { exportToExcel } from '@/lib/export-excel';
import { soundEngine } from '@/lib/sound-engine';
import { logAuditEvent } from '@/lib/audit';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';
import { PeriodNavigator } from '@/components/ui/PeriodNavigator';
import { periodRange, periodSelectionLabel } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { useBarcodeScanner } from '@/lib/barcode-scanner';

type Product = { id: string; name: string; quantity: number | null; cost_price: number | null; sku?: string | null; code?: string | null };
type Supplier = { id: string; name: string };
type Warehouse = { id: string; name: string; is_default: boolean };
type Purchase = { id: string; payment_type?: string | null; supplier_name: string | null; product_id: string | null; product_name: string | null; quantity: number | null; unit_cost: number | null; total_cost: number; created_at: string };

type PurchaseForm = { paymentType: 'cash' | 'credit'; supplierName: string; productId: string; productName: string; warehouseId: string; quantity: string; unitCost: string; sellPrice: string; extraCosts: string; addToInventory: boolean };
const emptyForm: PurchaseForm = { paymentType: 'cash', supplierName: '', productId: '', productName: '', warehouseId: '', quantity: '', unitCost: '', sellPrice: '', extraCosts: '', addToInventory: true };

type SupabaseErrorLike = { message?: string; details?: string; hint?: string; code?: string };
const getSupabaseErrorMessage = (error: unknown, fallback: string) => {
  const details = error as SupabaseErrorLike;
  return friendlyError(error, fallback);
};

export default function PurchasesPage() {
  useCurrencySubscription();
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [form, setForm] = useState<PurchaseForm>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // Receiving stock: scanning an item picks it as the purchased product.
  useBarcodeScanner(raw => {
    const code = raw.trim().toLowerCase();
    const product = products.find(item => [item.sku, item.code].some(value => value?.trim().toLowerCase() === code));
    if (!product) { soundEngine.playError(); setMessage({ type: 'error', text: `الباركود ${raw} غير مسجل لأي منتج` }); return; }
    setForm(current => ({ ...current, productId: product.id, productName: '', unitCost: product.cost_price != null ? String(product.cost_price) : current.unitCost }));
    setMessage({ type: 'success', text: `تم اختيار ${product.name}` });
  });
  const [period, setPeriod] = useSharedPeriod();
  const periodName = periodSelectionLabel(period);
  const periodPurchases = useMemo(() => {
    const range = periodRange(period);
    if (!range) return purchases;
    return purchases.filter(purchase => { const time = Date.parse(purchase.created_at); return time >= range.start.getTime() && time <= range.end.getTime(); });
  }, [purchases, period]);

  const loadData = async () => {
    const cached = getCached<{ products: Product[]; suppliers: Supplier[]; warehouses: Warehouse[]; purchases: Purchase[] }>('purchases');
    if (cached) { setProducts(cached.products); setSuppliers(cached.suppliers); setWarehouses(cached.warehouses); setPurchases(cached.purchases); }
    const [{ data: productData, error: productError }, supplierResult, warehouseResult, purchaseResult] = await Promise.all([
      supabase.from('products_costed').select('*').is('deleted_at', null).order('name'),
      supabase.from('suppliers').select('*').is('deleted_at', null).order('name'),
      supabase.from('warehouses').select('*').order('name'),
      supabase.from('purchases').select('*').is('deleted_at', null).order('created_at', { ascending: false }),
    ]);
    if (productError) console.error('Failed to load products for purchases:', productError.message);
    if (supplierResult.error) console.error('Failed to load suppliers:', supplierResult.error.message);
    if (warehouseResult.error) console.error('Failed to load warehouses:', warehouseResult.error.message);
    if (productError) throw new Error(`تعذر تحميل المنتجات: ${productError.message}`);
    if (supplierResult.error) throw new Error(`تعذر تحميل الموردين: ${friendlyError(supplierResult.error)}`);
    if (warehouseResult.error) throw new Error(`تعذر تحميل المخازن: ${friendlyError(warehouseResult.error)}`);
    const { data: purchaseData, error: purchaseError } = purchaseResult;
    const fallback = purchaseError
      ? await supabase.from('purchases').select('*').order('created_at', { ascending: false })
      : { data: purchaseData, error: null };
    if (purchaseError) console.error('Failed to load active purchases; retrying without soft-delete filter:', purchaseError.message);
    if (fallback.error) {
      console.error('Failed to load purchase history:', fallback.error.message);
      throw new Error(`تعذر تحميل سجل المشتريات: ${friendlyError(fallback.error)}`);
    }
    type PurchaseRow = { id: string; payment_type?: string | null; supplier_name: string | null; product_id: string | null; product_name?: string | null; quantity?: number | null; unit_cost?: number | null; total_cost: number | null; created_at: string };
    const productsById = new Map((productData || []).map(product => [product.id, product.name]));
    const purchasesWithNames = ((fallback.data || []) as PurchaseRow[]).map(purchase => ({
      ...purchase,
      product_name: purchase.product_name || (purchase.product_id ? productsById.get(purchase.product_id) || null : null),
      quantity: purchase.quantity == null ? null : Number(purchase.quantity),
      unit_cost: purchase.unit_cost == null ? null : Number(purchase.unit_cost),
      total_cost: Number(purchase.total_cost || 0),
    }));
    setProducts((productData || []) as Product[]);
    setSuppliers((supplierResult.data || []) as Supplier[]);
    setWarehouses((warehouseResult.data || []) as Warehouse[]);
    setForm((current) => current.warehouseId || !warehouseResult.data?.length ? current : { ...current, warehouseId: (warehouseResult.data.find(warehouse => warehouse.is_default) || warehouseResult.data[0]).id });
    setCached('purchases', { products: (productData || []) as Product[], suppliers: (supplierResult.data || []) as Supplier[], warehouses: (warehouseResult.data || []) as Warehouse[], purchases: purchasesWithNames as Purchase[] });
    setPurchases(purchasesWithNames as Purchase[]);
  };

  useEffect(() => { void loadData().catch((error) => { const message = friendlyError(error, 'تعذر تحميل سجل المشتريات'); console.error('Failed to load purchases page:', message); setMessage({ type: 'error', text: message }); }); }, []);

  const total = useMemo(() => {
    const quantity = Number(form.quantity) || 0;
    return quantity * (Number(form.unitCost) || 0) + (Number(form.extraCosts) || 0);
  }, [form.quantity, form.unitCost, form.extraCosts]);

  const savePurchase = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const quantity = Number(form.quantity);
    const unitCost = Number(form.unitCost);
    const sellPrice = Number(form.sellPrice) || 0;
    const extraCosts = Number(form.extraCosts) || 0;
    const product = products.find((item) => item.id === form.productId);
    const productName = product?.name || form.productName.trim();
    if (!form.supplierName.trim() || !productName || !form.warehouseId || !Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitCost) || unitCost < 0) {
      setMessage({ type: 'error', text: 'أكمل المورد والمخزن والمنتج والكمية وسعر الشراء بقيم صحيحة' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const totalCost = quantity * unitCost + extraCosts;
      let productId = product?.id || null;
      if (!productId && form.addToInventory) {
        const code = `PUR-${crypto.randomUUID()}`;
        const { data: createdProduct, error: productError } = await supabase.from('products').insert({ code, sku: code, name: productName, cost_price: unitCost, buy_price: unitCost, sell_price: sellPrice, quantity: 0, supplier_name: form.supplierName.trim() || null }).select('id').single();
        if (productError) throw productError;
        productId = createdProduct?.id || null;
      }
      const { error: purchaseError } = await supabase.rpc('create_purchase_with_stock', {
        supplier_name_param: form.supplierName.trim(),
        product_id_param: productId,
        product_name_param: productName,
        warehouse_id_param: form.warehouseId,
        quantity_param: quantity,
        unit_cost_param: unitCost,
        total_cost_param: totalCost,
        payment_type_param: form.paymentType,
      });
      if (purchaseError) throw purchaseError;
      void logAuditEvent({ action: 'create_purchase', entityType: 'purchase', entityId: productId || undefined, details: { supplier: form.supplierName.trim(), product: productName, quantity, unit_cost: unitCost, sell_price: sellPrice, total: totalCost } });
      soundEngine.playSave();
      invalidateCache('products');
      invalidateCache('purchases');
      invalidateCache('dashboard');
      setForm(emptyForm);
      await loadData();
      setMessage({ type: 'success', text: `${product ? 'تم حفظ الشراء وتحديث كمية المخزون' : 'تم حفظ المنتج اليدوي في سجل المشتريات'} · ${form.paymentType === 'credit' ? 'أُضيف المبلغ إلى دين المورد' : 'خُصم المبلغ من الصندوق'}` });
    } catch (error) {
      console.error('Purchase save failed:', error);
      soundEngine.playError();
      setMessage({ type: 'error', text: getSupabaseErrorMessage(error, friendlyError(error, 'تعذر حفظ الشراء')) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div dir="rtl" className="min-h-screen space-y-8 p-6">
      <div><h1 className="text-3xl font-bold">سجل المشتريات</h1><p className="mt-2 text-sm text-muted-foreground">أضف شراءً لمنتج موجود ليُحدّث المخزون، أو سجّل غرضاً جديداً يدوياً.</p></div>
      <Card><CardContent className="p-6">
        <form onSubmit={savePurchase} className="space-y-5">
          <h2 className="text-lg font-bold">إضافة شراء سريع</h2>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div><label className="mb-1 block text-sm">اسم المورد</label><Input list="supplier-names" placeholder="اختر أو اكتب مورداً" value={form.supplierName} onChange={(event) => setForm({ ...form, supplierName: event.target.value })} required /><datalist id="supplier-names">{suppliers.map((supplier) => <option key={supplier.id} value={supplier.name} />)}</datalist></div>
            <div><label className="mb-1 block text-sm">المنتج الموجود</label><select className="h-9 w-full rounded-xl border border-white/10 bg-[#141417]/[0.045] px-3 text-sm" value={form.productId} onChange={(event) => { const product = products.find(item => item.id === event.target.value); setForm({ ...form, productId: event.target.value, productName: '', unitCost: product?.cost_price != null ? String(product.cost_price) : form.unitCost }); }}><option value="">شراء منتج جديد يدوياً</option>{products.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select></div>
            <div><label className="mb-1 block text-sm">المخزن المستلم</label><select className="h-9 w-full rounded-xl border border-white/10 bg-[#141417]/[0.045] px-3 text-sm" value={form.warehouseId} onChange={(event) => setForm({ ...form, warehouseId: event.target.value })} required><option value="">اختر المخزن</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></div>
            <div><label className="mb-1 block text-sm">اسم المنتج اليدوي</label><Input placeholder="يُستخدم عند عدم اختيار منتج" value={form.productName} disabled={Boolean(form.productId)} onChange={(event) => setForm({ ...form, productName: event.target.value })} /></div>
            <div><label className="mb-1 block text-sm">الكمية</label><Input inputMode="decimal" min="0.01" step="0.01" value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} required /></div>
            <div><label className="mb-1 block text-sm">سعر الشراء للوحدة</label><CurrencyInput value={form.unitCost} onValueChange={value => setForm({ ...form, unitCost: value })} required /></div>
            {!form.productId && <div><label className="mb-1 block text-sm">سعر البيع ({currencySymbol()})</label><CurrencyInput value={form.sellPrice} onValueChange={value => setForm({ ...form, sellPrice: value })} /></div>}
            <div><label className="mb-1 block text-sm">مصاريف إضافية</label><CurrencyInput value={form.extraCosts} onValueChange={value => setForm({ ...form, extraCosts: value })} /></div>
            <div><span className="mb-1 block text-sm">طريقة الدفع</span><div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="طريقة دفع الشراء">{([['cash', 'نقدي من الصندوق'], ['credit', 'آجل على المورد']] as const).map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={form.paymentType === key} onClick={() => setForm({ ...form, paymentType: key })} className={`h-9 rounded-xl border px-3 text-sm transition-colors ${form.paymentType === key ? 'border-orange-400 bg-orange-500/15 font-bold text-orange-200' : 'border-white/10 text-slate-300 hover:border-white/20'}`}>{label}</button>)}</div></div>
            {!form.productId && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.addToInventory} onChange={event => setForm({ ...form, addToInventory: event.target.checked })} />إضافة المنتج إلى المخزون تلقائياً</label>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4"><p className="text-lg font-bold">الإجمالي: {total.toLocaleString('en-US')} {currencySymbol()}</p><Button type="submit" disabled={saving} className="bg-orange-500 text-white hover:bg-orange-600"><Plus className="ml-2 h-4 w-4" />{saving ? 'جارٍ الحفظ...' : 'حفظ الشراء'}</Button></div>
        </form>
      </CardContent></Card>
      {message && <p role="status" className={message.type === 'error' ? 'text-sm text-red-500' : 'text-sm text-emerald-500'}>{message.text}</p>}
      <PeriodNavigator value={period} onChange={setPeriod} />
      {periodPurchases.length === 0 ? <EmptyState title={purchases.length ? `لا توجد مشتريات في ${periodName}` : 'لا توجد مشتريات بعد'} description={purchases.length ? 'اختر فترة أخرى، أو سجّل عملية شراء جديدة.' : 'سجّل أول عملية شراء لتحديث المخزون ومتابعة التكلفة.'} actionLabel="إضافة أول شراء" onAction={() => document.querySelector('form')?.scrollIntoView({ behavior: 'smooth' })} /> : <div className="space-y-3"><div className="flex justify-end"><Button type="button" variant="outline" onClick={() => { soundEngine.playPrint(); void exportToExcel({ fileName: 'purchases.xlsx', sheetName: 'المشتريات', title: `سجل المشتريات — ${periodName}`, columns: [{ header: 'المورد', key: 'supplier' }, { header: 'المنتج', key: 'product' }, { header: 'الكمية', key: 'quantity', numeric: true }, { header: 'سعر الوحدة', key: 'unitCost', numeric: true }, { header: 'الإجمالي', key: 'total', numeric: true }, { header: 'التاريخ', key: 'date' }], rows: periodPurchases.map(purchase => ({ supplier: purchase.supplier_name || '', product: purchase.product_name || '', quantity: Number(purchase.quantity || 0), unitCost: Number(purchase.unit_cost || 0), total: Number(purchase.total_cost || 0), date: new Date(purchase.created_at).toLocaleDateString('ar-IQ-u-nu-latn') })), summaryRow: { supplier: 'الإجمالي', product: '', quantity: periodPurchases.reduce((sum, purchase) => sum + Number(purchase.quantity || 0), 0), unitCost: '', total: periodPurchases.reduce((sum, purchase) => sum + Number(purchase.total_cost || 0), 0), date: '' } }); }}>تصدير Excel</Button></div><div className="overflow-x-auto rounded-xl border border-border"><Table><TableHeader><TableRow><TableHead className="px-4 py-3 text-right whitespace-nowrap">المورد</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">المنتج</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">الكمية</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">سعر الوحدة</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">الإجمالي</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">الدفع</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">التاريخ</TableHead></TableRow></TableHeader><TableBody>{periodPurchases.map((purchase) => <TableRow key={purchase.id}><TableCell className="px-4 py-3 text-right whitespace-nowrap">{purchase.supplier_name || '—'}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap">{purchase.product_name || '—'}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap">{(purchase.quantity ?? 0).toLocaleString('en-US')}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap">{(purchase.unit_cost ?? 0).toLocaleString('en-US')} {currencySymbol()}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap font-bold">{Number(purchase.total_cost || 0).toLocaleString('en-US')} {currencySymbol()}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap">{purchase.payment_type === 'credit' ? <span className="text-orange-300">آجل</span> : 'نقدي'}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap">{new Date(purchase.created_at).toLocaleDateString('ar-IQ-u-nu-latn')}</TableCell></TableRow>)}</TableBody></Table></div></div>}
    </div>
  );
}
