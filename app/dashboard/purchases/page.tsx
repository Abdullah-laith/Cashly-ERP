'use client';

import { friendlyError } from '@/lib/friendly-error';
import { currencySymbol, formatMoney, useCurrencySubscription } from '@/lib/currency';
import { useOrganization } from '@/components/organization-provider';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { catalogPages } from '@/lib/catalog-pages';
import { formatBaghdadDateTime, utc } from '@/lib/date-format';
import { normalizeCustomerText } from '@/lib/customer-normalization';
import { productCode } from '@/lib/product-code';
import { quantityHint, quantityNumber } from '@/lib/whole-number';
import { qtyLabel, qtyText } from '@/lib/quantity';
import { restockList, type Movement } from '@/lib/restock';
import { returnedByPurchase } from '@/lib/supplier-statement';
import { PurchaseReturn } from '@/components/PurchaseReturn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Plus, Undo2 } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { CurrencyInput, normalizeCurrencyDigits } from '@/components/ui/CurrencyInput';
import { exportToExcel } from '@/lib/export-excel';
import { soundEngine } from '@/lib/sound-engine';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';
import { PeriodNavigator } from '@/components/ui/PeriodNavigator';
import { ShowMore, useShown } from '@/components/ui/ShowMore';
import { periodRange, periodSelectionLabel } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { useBarcodeScanner } from '@/lib/barcode-scanner';

type Product = { id: string; name: string; quantity: number | null; cost_price: number | null; sku?: string | null; code?: string | null; by_weight?: boolean | null; no_stock?: boolean | null };
type Supplier = { id: string; name: string };
type Warehouse = { id: string; name: string; is_default: boolean };
type Purchase = { id: string; payment_type?: string | null; supplier_id?: string | null; money_applied?: boolean | null; supplier_name: string | null; product_id: string | null; product_name: string | null; quantity: number | null; unit_cost: number | null; total_cost: number; created_at: string };

type PurchaseForm = { paymentType: 'cash' | 'credit'; supplierName: string; productId: string; productName: string; warehouseId: string; quantity: string; unitCost: string; sellPrice: string; extraCosts: string; addToInventory: boolean; byWeight: boolean };
const emptyForm: PurchaseForm = { paymentType: 'cash', supplierName: '', productId: '', productName: '', warehouseId: '', quantity: '', unitCost: '', sellPrice: '', extraCosts: '', addToInventory: true, byWeight: false };

const getSupabaseErrorMessage = (error: unknown, fallback: string) => {
  return friendlyError(error, fallback);
};

export default function PurchasesPage() {
  const { organizationId, organization, user } = useOrganization();
  const cacheKey = ['purchases', organizationId, user?.id].join(':');
  useCurrencySubscription();
  const [products, setProducts] = useState<Product[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [form, setForm] = useState<PurchaseForm>(emptyForm);
  const [movement, setMovement] = useState<Movement[]>([]);
  const [sentBack, setSentBack] = useState<{ purchase_id: string; quantity: number }[]>([]);
  const [returning, setReturning] = useState<Purchase | null>(null);
  const formCard = useRef<HTMLFormElement>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const attempt = useRef({ body: '', id: '' });
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  // One field for both cases: a name (or barcode) that is already in the store picks that product, anything else is a new one.
  const productLabels = useMemo(() => {
    const seen = new Map<string, number>();
    for (const product of products) { const key = normalizeCustomerText(product.name); seen.set(key, (seen.get(key) || 0) + 1); }
    return new Map(products.map(product => { const code = product.sku || product.code; return [product.id, code && seen.get(normalizeCustomerText(product.name))! > 1 ? `${product.name} (${code})` : product.name]; }));
  }, [products]);
  const matching = (text: string) => {
    const typed = normalizeCustomerText(text);
    if (!typed) return [];
    const labelled = products.filter(product => normalizeCustomerText(productLabels.get(product.id) || '') === typed);
    if (labelled.length === 1) return labelled;
    const named = products.filter(product => normalizeCustomerText(product.name) === typed);
    return named.length ? named : products.filter(product => [product.sku, product.code].some(value => value && normalizeCustomerText(value) === typed));
  };
  const picked = products.find(product => product.id === form.productId);
  const sameName = !picked && matching(form.productName).length > 1;
  const isNew = !picked && !sameName && Boolean(form.productName.trim());
  const weighed = picked ? Boolean(picked.by_weight) : isNew && form.byWeight;
  const pickProduct = (text: string) => {
    const found = matching(text); const product = found.length === 1 ? found[0] : undefined;
    setForm(current => {
      // A price filled from the product before must not stay on another one.
      const before = products.find(item => item.id === current.productId);
      const typedCost = before && current.unitCost === String(before.cost_price) ? '' : current.unitCost;
      return { ...current, productName: text, productId: product?.id || '', unitCost: product?.id === current.productId ? current.unitCost : product?.cost_price != null ? String(product.cost_price) : typedCost };
    });
  };
  // Receiving stock: scanning an item picks it as the purchased product.
  useBarcodeScanner(raw => {
    const code = raw.trim().toLowerCase();
    const product = products.find(item => [item.sku, item.code].some(value => value?.trim().toLowerCase() === code));
    if (!product) { soundEngine.playError(); setMessage({ type: 'error', text: `الباركود ${raw} غير مسجل لأي منتج` }); return; }
    setForm(current => ({ ...current, productId: product.id, productName: productLabels.get(product.id) || product.name, unitCost: product.cost_price != null ? String(product.cost_price) : current.unitCost }));
    setMessage({ type: 'success', text: `تم اختيار ${product.name}` });
  });
  const [period, setPeriod] = useSharedPeriod();
  const periodName = periodSelectionLabel(period);
  const periodPurchases = useMemo(() => {
    const range = periodRange(period);
    if (!range) return purchases;
    return purchases.filter(purchase => { const time = Date.parse(purchase.created_at); return time >= range.start.getTime() && time <= range.end.getTime(); });
  }, [purchases, period]);
  const shown = useShown(30, periodName);
  const returned = useMemo(() => returnedByPurchase(sentBack), [sentBack]);
  const leftOf = (purchase: Purchase) => Math.round((Number(purchase.quantity || 0) - (returned.get(purchase.id) || 0)) * 1000) / 1000;
  const toBuy = useMemo(() => restockList(products, movement), [products, movement]);
  const buyShown = useShown(5, 'restock');
  const fillFrom = (row: (typeof toBuy)[number]) => {
    const product = products.find(item => item.id === row.id);
    setForm(current => ({ ...current, productId: row.id, productName: productLabels.get(row.id) || row.name, quantity: String(row.suggest), unitCost: product?.cost_price != null ? String(product.cost_price) : '', supplierName: row.supplier || current.supplierName }));
    setMessage(null);
    formCard.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const boughtTotal = periodPurchases.reduce((sum, purchase) => sum + purchase.total_cost, 0);
  const boughtOnCredit = periodPurchases.reduce((sum, purchase) => purchase.payment_type === 'credit' ? sum + purchase.total_cost : sum, 0);

  type PurchaseRow = { id: string; payment_type?: string | null; supplier_id?: string | null; money_applied?: boolean | null; supplier_name: string | null; product_id: string | null; product_name?: string | null; quantity?: number | null; unit_cost?: number | null; total_cost: number | null; created_at: string };
  const loadData = async () => {
    const cached = getCached<{ products: Product[]; suppliers: Supplier[]; warehouses: Warehouse[]; purchases: Purchase[] }>(cacheKey);
    if (cached) { setProducts(cached.products); setSuppliers(cached.suppliers); setWarehouses(cached.warehouses); setPurchases(cached.purchases); setLoaded(true); }
    const [{ data: productData, error: productError }, supplierResult, warehouseResult, purchaseResult] = await Promise.all([
      catalogPages<Product>((a, b) => supabase.from('products_costed').select('id,name,quantity,cost_price,sku,code,by_weight,no_stock').is('deleted_at', null).order('name').order('id').range(a, b)),
      catalogPages<Supplier>((a, b) => supabase.from('suppliers').select('id,name').is('deleted_at', null).order('name').order('id').range(a, b)),
      supabase.from('warehouses').select('*').order('name'),
      catalogPages<PurchaseRow>((a, b) => supabase.from('purchases').select('*').is('deleted_at', null).order('created_at', { ascending: false }).order('id').range(a, b)),
    ]);
    // Extras: the page works without them, so a failure here only hides them.
    void supabase.rpc('product_movement').then(({ data }) => { if (data) setMovement(data as Movement[]); });
    void catalogPages<{ purchase_id: string; quantity: number }>((a, b) => supabase.from('purchase_returns').select('purchase_id, quantity').order('id').range(a, b)).then(({ data }) => { if (data) setSentBack(data); });
    if (productError) console.error('Failed to load products for purchases:', productError.message);
    if (supplierResult.error) console.error('Failed to load suppliers:', supplierResult.error.message);
    if (warehouseResult.error) console.error('Failed to load warehouses:', warehouseResult.error.message);
    if (productError) throw new Error(`تعذر تحميل المنتجات: ${friendlyError(productError)}`);
    if (supplierResult.error) throw new Error(`تعذر تحميل الموردين: ${friendlyError(supplierResult.error)}`);
    if (warehouseResult.error) throw new Error(`تعذر تحميل المخازن: ${friendlyError(warehouseResult.error)}`);
    if (purchaseResult.error) {
      console.error('Failed to load purchase history:', purchaseResult.error.message);
      throw new Error(`تعذر تحميل سجل المشتريات: ${friendlyError(purchaseResult.error)}`);
    }
    const productsById = new Map((productData || []).map(product => [product.id, product.name]));
    const purchasesWithNames = (purchaseResult.data || []).map(purchase => ({
      ...purchase,
      created_at: utc(purchase.created_at),
      product_name: purchase.product_name || (purchase.product_id ? productsById.get(purchase.product_id) || null : null),
      quantity: purchase.quantity == null ? null : Number(purchase.quantity),
      unit_cost: purchase.unit_cost == null ? null : Number(purchase.unit_cost),
      total_cost: Number(purchase.total_cost || 0),
    }));
    setProducts((productData || []) as Product[]);
    setSuppliers((supplierResult.data || []) as Supplier[]);
    setWarehouses((warehouseResult.data || []) as Warehouse[]);
    setForm((current) => current.warehouseId || !warehouseResult.data?.length ? current : { ...current, warehouseId: (warehouseResult.data.find(warehouse => warehouse.is_default) || warehouseResult.data[0]).id });
    setCached(cacheKey, { products: (productData || []) as Product[], suppliers: (supplierResult.data || []) as Supplier[], warehouses: (warehouseResult.data || []) as Warehouse[], purchases: purchasesWithNames as Purchase[] });
    setPurchases(purchasesWithNames as Purchase[]);
    setLoaded(true);
  };

  useEffect(() => { void loadData().catch((error) => { const message = friendlyError(error, 'تعذر تحميل سجل المشتريات'); console.error('Failed to load purchases page:', message); setMessage({ type: 'error', text: message }); }); }, [cacheKey]);

  const total = useMemo(() => {
    const quantity = Number(normalizeCurrencyDigits(form.quantity)) || 0;
    return quantity * (Number(form.unitCost) || 0) + (Number(form.extraCosts) || 0);
  }, [form.quantity, form.unitCost, form.extraCosts]);

  const savePurchase = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    if (sameName) { setMessage({ type: 'error', text: 'أكو أكثر من منتج بهذا الاسم، اختار المنتج من القائمة' }); return; }
    // Stock is counted in whole pieces, or grams for what is sold by weight; a purchase that stays out of the stock may be any fraction.
    const intoStock = Boolean(form.productId) || form.addToInventory;
    const quantity = intoStock ? quantityNumber(form.quantity, weighed) ?? NaN : Number(normalizeCurrencyDigits(form.quantity) || NaN);
    if (intoStock && Number.isNaN(quantity)) { setMessage({ type: 'error', text: quantityHint(weighed) }); return; }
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
      const totalCost = Math.round((quantity * unitCost + extraCosts) * 10000) / 10000;
      let productId = product?.id || null;
      if (!productId && form.addToInventory) {
        const code = productCode(null);
        const { data: createdProduct, error: productError } = await supabase.from('products').insert({ code, name: productName, cost_price: unitCost, buy_price: unitCost, sell_price: sellPrice, quantity: 0, supplier_name: form.supplierName.trim() || null, by_weight: form.byWeight }).select('id').single();
        if (productError) throw productError;
        productId = createdProduct?.id || null;
        if (!productId) throw new Error('تعذر حفظ المنتج');
        // A retry after a failure must use this product, not create another one.
        const saved: Product = { id: productId, name: productName, quantity: 0, cost_price: unitCost, by_weight: form.byWeight };
        setProducts(current => [...current, saved]);
        setForm(current => ({ ...current, productId: saved.id }));
      }
      const purchase = {
        supplier_name_param: form.supplierName.trim(),
        product_id_param: productId,
        product_name_param: productName,
        warehouse_id_param: form.warehouseId,
        quantity_param: quantity,
        unit_cost_param: unitCost,
        total_cost_param: totalCost,
        payment_type_param: form.paymentType,
      };
      // The same purchase sent twice (weak line, double press) is saved once.
      const body = JSON.stringify(purchase);
      if (attempt.current.body !== body) attempt.current = { body, id: crypto.randomUUID() };
      const { error: purchaseError } = await supabase.rpc('create_purchase_with_stock', { ...purchase, request_param: attempt.current.id });
      if (purchaseError) throw purchaseError;
      attempt.current = { body: '', id: '' };
      soundEngine.playSave();
      invalidateCache('products');
      invalidateCache('purchases');
      invalidateCache('dashboard');
      setForm({ ...emptyForm, warehouseId: form.warehouseId });
      setMessage({ type: 'success', text: `${productId ? 'تم حفظ الشراء وتحديث كمية المخزون' : 'تم حفظ المنتج اليدوي في سجل المشتريات'} · ${form.paymentType === 'credit' ? 'أُضيف المبلغ إلى دين المورد' : 'خُصم المبلغ من الصندوق'}` });
      await loadData().catch(() => setMessage({ type: 'success', text: 'تم حفظ الشراء، لكن تعذر تحديث القائمة. أعد تحميل الصفحة.' }));
    } catch (error) {
      console.error('Purchase save failed:', error);
      soundEngine.playError();
      setMessage({ type: 'error', text: getSupabaseErrorMessage(error, friendlyError(error, 'تعذر حفظ الشراء')) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div dir="rtl" className="min-h-screen space-y-6 p-4 sm:p-6">
      <div><h1 className="text-2xl font-bold">المشتريات</h1><p className="mt-1 text-sm text-slate-400">سجّل البضاعة اللي اشتريتها، والمخزون يزيد وحده.</p></div>
      <Card><CardContent className="p-6">
        <form ref={formCard} onSubmit={savePurchase} className="scroll-mt-24 space-y-5">
          <h2 className="text-lg font-bold">شراء جديد</h2>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div><label className="mb-1 block text-sm">اسم المورد</label><Input aria-label="اسم المورد" list="supplier-names" placeholder="اختر أو اكتب مورداً" value={form.supplierName} onChange={(event) => setForm({ ...form, supplierName: event.target.value })} required /><datalist id="supplier-names">{suppliers.map((supplier) => <option key={supplier.id} value={supplier.name} />)}</datalist></div>
            <div><label htmlFor="purchase-product" className="mb-1 block text-sm">المنتج</label><Input id="purchase-product" list="purchase-products" autoComplete="off" placeholder="اختر منتجاً، أو اكتب اسم منتج جديد" value={form.productName} onChange={(event) => pickProduct(event.target.value)} aria-describedby="purchase-product-hint" required /><datalist id="purchase-products">{products.map((product) => <option key={product.id} value={productLabels.get(product.id)} />)}</datalist><p id="purchase-product-hint" className={`mt-1 text-xs md:min-h-5 ${sameName ? 'text-amber-300' : picked ? 'text-emerald-300' : 'text-slate-400'}`}>{sameName ? 'أكو أكثر من منتج بهذا الاسم، اختاره من القائمة' : picked ? `${picked.name} · الموجود هسه ${qtyLabel(picked.quantity, picked.by_weight)}` : form.productName.trim() ? 'منتج جديد' : ''}</p></div>
            <div><label className="mb-1 block text-sm">{weighed ? 'الوزن (كغم)' : 'الكمية'}</label><Input inputMode="decimal" aria-label={weighed ? 'الوزن (كغم)' : 'الكمية'} value={form.quantity} onChange={(event) => setForm({ ...form, quantity: event.target.value })} required /></div>
            <div><label className="mb-1 block text-sm">{weighed ? 'سعر شراء الكيلو' : 'سعر الشراء للوحدة'}</label><CurrencyInput aria-label={weighed ? 'سعر شراء الكيلو' : 'سعر الشراء للوحدة'} value={form.unitCost} onValueChange={value => setForm({ ...form, unitCost: value })} required /></div>
            {isNew && <div><label className="mb-1 block text-sm">{weighed ? 'سعر بيع الكيلو' : 'سعر البيع'} ({currencySymbol()})</label><CurrencyInput aria-label="سعر البيع" value={form.sellPrice} onValueChange={value => setForm({ ...form, sellPrice: value })} /></div>}
            <div><label className="mb-1 block text-sm">مصاريف إضافية</label><CurrencyInput aria-label="مصاريف إضافية" value={form.extraCosts} onValueChange={value => setForm({ ...form, extraCosts: value })} /></div>
            <div><span className="mb-1 block text-sm">طريقة الدفع</span><div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="طريقة دفع الشراء">{([['cash', 'نقدي من الصندوق'], ['credit', 'آجل على المورد']] as const).map(([key, label]) => <button key={key} type="button" role="radio" aria-checked={form.paymentType === key} onClick={() => setForm({ ...form, paymentType: key })} className={`min-h-9 rounded-xl border px-2 py-1.5 text-sm transition-colors ${form.paymentType === key ? 'border-orange-400 bg-orange-500/15 font-bold text-orange-200' : 'border-white/10 text-slate-300 hover:border-white/20'}`}>{label}</button>)}</div></div>
            {warehouses.length !== 1 && <div><label className="mb-1 block text-sm">المخزن المستلم</label><select aria-label="المخزن المستلم" className="h-9 w-full rounded-xl border border-white/10 bg-[#141417]/[0.045] px-3 text-sm" value={form.warehouseId} onChange={(event) => setForm({ ...form, warehouseId: event.target.value })} required><option value="">اختر المخزن</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></div>}
            {isNew && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.addToInventory} onChange={event => setForm({ ...form, addToInventory: event.target.checked })} />ضيف المنتج الجديد للمخزون</label>}
            {isNew && Boolean(organization?.sells_by_weight) && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.byWeight} onChange={event => setForm({ ...form, byWeight: event.target.checked })} />ينباع بالوزن (كيلو)</label>}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4"><p className="text-lg font-bold">الإجمالي: {formatMoney(total)}</p><Button type="submit" disabled={saving} className="bg-orange-500 text-white hover:bg-orange-600"><Plus className="ml-2 h-4 w-4" />{saving ? 'جارٍ الحفظ...' : 'حفظ الشراء'}</Button></div>
        </form>
      </CardContent></Card>
      {message && <p role="status" className={message.type === 'error' ? 'text-sm text-red-500' : 'text-sm text-emerald-500'}>{message.text}</p>}
      {toBuy.length > 0 && <section aria-labelledby="restock-title" className="overflow-hidden rounded-xl border border-border">
        <div className="px-4 py-3"><h2 id="restock-title" className="font-bold">لازم تشتري <span className="text-sm font-normal tabular-nums text-slate-400">({toBuy.length.toLocaleString('en-US')})</span></h2><p className="mt-0.5 text-sm text-slate-400">تخلص خلال أسبوع حسب بيعك، والكمية المقترحة تكفي شهر.</p></div>
        <ul>{toBuy.slice(0, buyShown.count).map(row => <li key={row.id} className="flex items-center justify-between gap-3 border-t border-white/[0.05] px-4 py-3">
          <div className="min-w-0"><p className="font-semibold">{row.name}</p><p className="mt-0.5 text-xs text-slate-400"><span className={row.stock > 0 ? 'text-amber-300' : 'text-rose-300'}>{row.stock > 0 ? `باقي ${qtyLabel(row.stock, row.byWeight)} · ${row.daysLeft < 1 ? 'تخلص اليوم' : `تكفي ${row.daysLeft} يوم`}` : 'خلص من المخزون'}</span>{row.supplier && ` · آخر مورد: ${row.supplier}`}</p></div>
          <Button type="button" variant="outline" className="shrink-0" onClick={() => fillFrom(row)}>اشتري {qtyLabel(row.suggest, row.byWeight)}</Button>
        </li>)}</ul>
        <ShowMore total={toBuy.length} {...buyShown} />
      </section>}
      <PeriodNavigator value={period} onChange={setPeriod} />
      {!loaded ? <p role="status" className="p-10 text-center text-slate-400">جاري تحميل المشتريات...</p> : periodPurchases.length === 0 ? <EmptyState title={purchases.length ? `لا توجد مشتريات في ${periodName}` : 'لا توجد مشتريات بعد'} description={purchases.length ? 'اختر فترة أخرى، أو سجّل عملية شراء جديدة.' : 'سجّل أول عملية شراء لتحديث المخزون ومتابعة التكلفة.'} actionLabel="إضافة أول شراء" onAction={() => document.querySelector('form')?.scrollIntoView({ behavior: 'smooth' })} /> : <div className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><p className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-400"><span>اشتريت بـ <strong className="tabular-nums text-slate-100">{formatMoney(boughtTotal)}</strong></span><span>نقدي <strong className="tabular-nums text-slate-100">{(boughtTotal - boughtOnCredit).toLocaleString('en-US')}</strong></span><span>آجل <strong className="tabular-nums text-orange-300">{boughtOnCredit.toLocaleString('en-US')}</strong></span></p><Button type="button" variant="outline" onClick={() => { soundEngine.playPrint(); void exportToExcel({ fileName: 'purchases.xlsx', sheetName: 'المشتريات', title: `سجل المشتريات — ${periodName}`, columns: [{ header: 'المورد', key: 'supplier' }, { header: 'المنتج', key: 'product' }, { header: 'الكمية', key: 'quantity', numeric: true }, { header: 'سعر الوحدة', key: 'unitCost', numeric: true }, { header: 'الإجمالي', key: 'total', numeric: true }, { header: 'التاريخ', key: 'date' }], rows: periodPurchases.map(purchase => ({ supplier: purchase.supplier_name || '', product: purchase.product_name || '', quantity: Number(purchase.quantity || 0), unitCost: Number(purchase.unit_cost || 0), total: Number(purchase.total_cost || 0), date: new Date(purchase.created_at).toLocaleDateString('ar-IQ-u-nu-latn') })), summaryRow: { supplier: 'الإجمالي', product: '', quantity: periodPurchases.reduce((sum, purchase) => sum + Number(purchase.quantity || 0), 0), unitCost: '', total: periodPurchases.reduce((sum, purchase) => sum + Number(purchase.total_cost || 0), 0), date: '' } }); }}>تصدير Excel</Button></div><div className="overflow-x-auto rounded-xl border border-border"><Table><TableHeader><TableRow><TableHead className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">المورد</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">المنتج</TableHead><TableHead className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">الكمية</TableHead><TableHead className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">سعر الوحدة</TableHead><TableHead className="px-4 py-3 text-right whitespace-nowrap">الإجمالي</TableHead><TableHead className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">الدفع</TableHead><TableHead className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">التاريخ</TableHead><TableHead className="px-2 py-3"><span className="sr-only">إرجاع</span></TableHead></TableRow></TableHeader><TableBody>{periodPurchases.slice(0, shown.count).map((purchase) => <TableRow key={purchase.id}><TableCell className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">{purchase.supplier_name || '—'}</TableCell><TableCell className="px-4 py-3 text-right whitespace-normal sm:whitespace-nowrap">{purchase.product_name || '—'}<span className="mt-1 block text-xs text-slate-400 sm:hidden">{purchase.supplier_name || '—'} · <span className="tabular-nums">{formatBaghdadDateTime(purchase.created_at).date}</span></span></TableCell><TableCell className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap"><bdi>{qtyLabel(purchase.quantity)}</bdi>{returned.get(purchase.id) ? <span className="mt-1 block text-xs text-amber-300">رجّعت {qtyLabel(returned.get(purchase.id))}</span> : null}</TableCell><TableCell className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">{formatMoney((purchase.unit_cost ?? 0))}</TableCell><TableCell className="px-4 py-3 text-right whitespace-nowrap font-bold">{formatMoney(Number(purchase.total_cost || 0))}<span className={`mt-1 block text-xs font-normal sm:hidden ${purchase.payment_type === 'credit' ? 'text-orange-300' : 'text-slate-400'}`}>{Number.isInteger(Number(purchase.quantity || 0)) ? `${qtyText(purchase.quantity)} قطعة` : qtyLabel(purchase.quantity)} · {purchase.payment_type === 'credit' ? 'آجل' : 'نقدي'}</span></TableCell><TableCell className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">{purchase.payment_type === 'credit' ? <span className="text-orange-300">آجل</span> : 'نقدي'}</TableCell><TableCell className="hidden sm:table-cell px-4 py-3 text-right whitespace-nowrap">{formatBaghdadDateTime(purchase.created_at).date}</TableCell><TableCell className="px-2 py-3 text-left">{purchase.supplier_id && purchase.money_applied && leftOf(purchase) > 0 && <Button type="button" size="sm" variant="ghost" aria-label={`إرجاع ${purchase.product_name || 'بضاعة'} للمورد`} onClick={() => { setMessage(null); setReturning(purchase); }}><Undo2 className="h-4 w-4 sm:ml-1" /><span className="hidden sm:inline">إرجاع</span></Button>}</TableCell></TableRow>)}</TableBody></Table><ShowMore total={periodPurchases.length} {...shown} /></div></div>}
      {returning && <PurchaseReturn purchase={{ ...returning, by_weight: products.find(item => item.id === returning.product_id)?.by_weight }} left={leftOf(returning)} close={() => setReturning(null)} saved={text => { setReturning(null); setMessage({ type: 'success', text }); void loadData().catch(() => undefined); }} />}
    </div>
  );
}
