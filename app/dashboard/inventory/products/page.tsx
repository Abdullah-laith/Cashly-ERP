'use client';

import { friendlyError } from '@/lib/friendly-error';
import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { barcodeConflict, productBarcode, productCode } from '@/lib/product-code';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { Plus, Pencil, Trash2, X, Check, Loader2, Minus } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';
import { logAuditEvent } from '@/lib/audit';
import { useUndoToast } from '@/components/ui/UndoToastProvider';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';
import { useUserRole } from '@/lib/permissions';

type Product = { id: string; name: string; serial_number?: string | null; code?: string | null; sku?: string | null; category?: string | null; unit?: string | null; supplier_id?: string | null; supplier_name?: string | null; sell_price: number | null; quantity: number | null; cost_price: number | null; min_stock?: number | null; notes?: string | null };
type Warehouse = { id: string; name: string; is_default: boolean };
type Stock = { product_id: string; warehouse_id: string; quantity: number; avg_cost?: number };
type Supplier = { id: string; name: string };
type ProductForm = { name: string; sku: string; category: string; unit: string; supplierId: string; supplierName: string; sellPrice: string; costPrice: string; quantity: string; minStock: string; notes: string; warehouseId: string };

type ProductRow = Product & { productStocks: Stock[]; selectedQuantity: number; totalQuantity: number };

const normalizeDigits = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[٬،]/g, '').replace(/٫/g, '.');
const parseNumber = (value: string) => Number(normalizeDigits(value)) || 0;
const formatNumber = (value: number) => Number(value || 0).toLocaleString('en-US');
const emptyForm: ProductForm = { name: '', sku: '', category: '', unit: 'قطعة', supplierId: '', supplierName: '', sellPrice: '', costPrice: '', quantity: '', minStock: '5', notes: '', warehouseId: '' };

export default function ProductsPage() {
  useCurrencySubscription();
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('all');
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [quantitySaving, setQuantitySaving] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const { showUndo } = useUndoToast();
  const { can } = useUserRole();
  const canManage = can('manage_inventory');
  const canSeeSensitive = can('view_cost_prices');

  const load = async () => {
    const cached = getCached<{ products: Product[]; warehouses: Warehouse[]; stocks: Stock[]; suppliers: Supplier[] }>('products');
    if (cached) { setProducts(cached.products); setWarehouses(cached.warehouses); setStocks(cached.stocks); setSuppliers(cached.suppliers); }
    const [productsResult, warehousesResult, stocksResult, supplierResult] = await Promise.all([
      supabase.from('products_costed').select('*').is('deleted_at', null).order('created_at', { ascending: false }),
      supabase.from('warehouses').select('id, name, is_default').order('name'),
      supabase.from('product_warehouse_stock_costed').select('product_id, warehouse_id, quantity, avg_cost'),
      supabase.from('suppliers').select('id, name').is('deleted_at', null).order('name'),
    ]);
    const errors = [productsResult.error, warehousesResult.error, stocksResult.error, supplierResult.error].filter(Boolean);
    if (errors.length) throw new Error(errors.map(error => error?.message).join(' | '));
    const next = {
      products: (productsResult.data || []) as Product[],
      warehouses: (warehousesResult.data || []) as Warehouse[],
      stocks: (stocksResult.data || []).map(stock => ({ ...stock, quantity: Number(stock.quantity || 0), avg_cost: Number(stock.avg_cost || 0) })) as Stock[],
      suppliers: (supplierResult.data || []) as Supplier[],
    };
    setCached('products', next); setProducts(next.products); setWarehouses(next.warehouses); setStocks(next.stocks); setSuppliers(next.suppliers);
  };

  useEffect(() => { load().catch(error => { setMessage({ type: 'error', text: friendlyError(error, 'تعذر تحميل المنتجات') }); soundEngine.playError(); }); }, []);

  const defaultWarehouse = warehouses.find(warehouse => warehouse.is_default)?.id || warehouses[0]?.id || '';
  const selectedWarehouse = selectedWarehouseId === 'all' ? null : selectedWarehouseId;
  const quantityWarehouseId = selectedWarehouse || defaultWarehouse;
  const rows = useMemo<ProductRow[]>(() => products.map(product => {
    const productStocks = stocks.filter(stock => stock.product_id === product.id);
    const totalQuantity = productStocks.reduce((sum, stock) => sum + stock.quantity, 0);
    const selectedQuantity = selectedWarehouse ? productStocks.find(stock => stock.warehouse_id === selectedWarehouse)?.quantity || 0 : totalQuantity;
    return { ...product, productStocks, selectedQuantity, totalQuantity };
  }).filter(product => `${product.name} ${productBarcode(product)}`.toLowerCase().includes(searchTerm.trim().toLowerCase())), [products, stocks, selectedWarehouse, searchTerm]);
  const setField = (key: keyof ProductForm, value: string) => setForm(current => ({ ...current, [key]: value }));
  const warehouseForForm = () => selectedWarehouse || defaultWarehouse;
  const openCreate = () => { setEditingId(null); setForm({ ...emptyForm, warehouseId: warehouseForForm() }); setMessage(null); setShowForm(true); };
  const openEdit = (product: Product) => { setEditingId(product.id); setForm({ name: product.name, sku: productBarcode(product), category: product.category || '', unit: product.unit || 'قطعة', supplierId: product.supplier_id || '', supplierName: product.supplier_name || '', sellPrice: String(product.sell_price ?? ''), costPrice: String(product.cost_price ?? ''), quantity: String(product.quantity ?? ''), minStock: String(product.min_stock ?? 5), notes: product.notes || '', warehouseId: warehouseForForm() }); setMessage(null); setShowForm(true); };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canManage || saving) return;
    const quantity = parseNumber(form.quantity); const cost = parseNumber(form.costPrice); const sell = parseNumber(form.sellPrice); const minStock = Math.max(0, Math.floor(parseNumber(form.minStock)));
    if (!form.name.trim() || !form.warehouseId || !form.quantity.trim() || quantity < 0) { setMessage({ type: 'error', text: 'أكمل اسم المنتج والمخزن والكمية بشكل صحيح' }); soundEngine.playError(); return; }
    setSaving(true); setMessage(null);
    try {
      const sku = form.sku.trim();
      const conflict = await barcodeConflict(sku || null, editingId); if (conflict) throw new Error(conflict);
      const payload = { name: form.name.trim(), sku: sku || null, code: productCode(sku || null, products.find(item => item.id === editingId)?.code), category: form.category.trim() || null, unit: form.unit.trim() || 'قطعة', supplier_id: form.supplierId.trim() || null, supplier_name: form.supplierName.trim() || null, sell_price: sell, cost_price: cost, min_stock: minStock, notes: form.notes.trim() || null };
      let productId = editingId;
      if (editingId) {
        const { error } = await supabase.from('products').update(payload).eq('id', editingId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from('products').insert({ ...payload, quantity }).select('id').single();
        if (error) throw error;
        productId = data.id;
      }
      const { error: stockError } = await supabase.from('product_warehouse_stock').upsert({ product_id: productId, warehouse_id: form.warehouseId, quantity }, { onConflict: 'product_id,warehouse_id' });
      if (stockError) throw stockError;
      const { error: syncError } = await supabase.rpc('sync_product_total', { product_id_param: productId });
      if (syncError) throw syncError;
      await logAuditEvent({ action: editingId ? 'edit_product' : 'create_product', entityType: 'product', entityId: productId, details: { name: payload.name, sku: payload.sku, warehouse_id: form.warehouseId, quantity } });
      invalidateCache('products'); invalidateCache('dashboard'); soundEngine.playSave(); setShowForm(false); setEditingId(null); setForm(emptyForm); await load(); setMessage({ type: 'success', text: editingId ? 'تم تعديل المنتج بنجاح' : 'تمت إضافة المنتج بنجاح' });
    } catch (error) { setMessage({ type: 'error', text: friendlyError(error, 'تعذر حفظ المنتج') }); soundEngine.playError(); } finally { setSaving(false); }
  };

  const changeDraft = (id: string, delta: number) => setQuantityDrafts(current => ({ ...current, [id]: String(Math.max(0, parseNumber(current[id] ?? String(rows.find(row => row.id === id)?.selectedQuantity || 0)) + delta)) }));
  const saveQuantity = async (product: ProductRow, value: string) => {
    if (!canManage || !quantityWarehouseId || quantitySaving) return;
    const next = parseNumber(value); const currentStock = product.productStocks.find(stock => stock.warehouse_id === quantityWarehouseId); const old = currentStock?.quantity || 0;
    if (!value.trim() || next < 0) { setMessage({ type: 'error', text: 'الكمية يجب أن تكون صفراً أو أكبر' }); soundEngine.playError(); return; }
    if (next === old) return;
    setQuantitySaving(product.id); setMessage(null);
    try {
      const { error } = await supabase.from('product_warehouse_stock').upsert({ product_id: product.id, warehouse_id: quantityWarehouseId, quantity: next }, { onConflict: 'product_id,warehouse_id' });
      if (error) throw error;
      const { error: syncError } = await supabase.rpc('sync_product_total', { product_id_param: product.id });
      if (syncError) throw syncError;
      await logAuditEvent({ action: 'update_stock', entityType: 'product', entityId: product.id, details: { product: product.name, old_quantity: old, new_quantity: next, warehouse_id: quantityWarehouseId } });
      invalidateCache('products'); invalidateCache('dashboard'); soundEngine.playSave(); await load(); setQuantityDrafts(current => ({ ...current, [product.id]: String(next) })); setMessage({ type: 'success', text: `تم تحديث كمية ${product.name}` });
    } catch (error) { setMessage({ type: 'error', text: friendlyError(error, 'تعذر تحديث الكمية') }); soundEngine.playError(); } finally { setQuantitySaving(null); }
  };

  const remove = async (product: ProductRow) => {
    if (!canManage || saving || !window.confirm('هل أنت متأكد من حذف المنتج؟')) return;
    setSaving(true); setMessage(null);
    try {
      const { error } = await supabase.from('products').update({ deleted_at: new Date().toISOString() }).eq('id', product.id).is('deleted_at', null);
      if (error) throw error;
      await logAuditEvent({ action: 'delete_product', entityType: 'product', entityId: product.id, details: { product: product.name } });
      invalidateCache('products'); invalidateCache('dashboard'); setProducts(current => current.filter(item => item.id !== product.id)); showUndo('تم نقل المنتج إلى سلة المحذوفات', async () => { await supabase.from('products').update({ deleted_at: null }).eq('id', product.id); await load(); soundEngine.playSave(); }); soundEngine.playSave();
    } catch (error) { setMessage({ type: 'error', text: friendlyError(error, 'تعذر حذف المنتج') }); soundEngine.playError(); } finally { setSaving(false); }
  };

  const profit = parseNumber(form.sellPrice) - parseNumber(form.costPrice); const margin = parseNumber(form.sellPrice) > 0 ? profit / parseNumber(form.sellPrice) * 100 : 0;

  return <div dir="rtl" className="min-h-screen space-y-5 bg-[#09090B] p-6 text-slate-100">
    <div className="flex flex-wrap items-center justify-between gap-4"><div><p className="text-sm text-slate-400">المخزون</p><h1 className="text-2xl font-bold">إدارة المنتجات</h1></div>{canManage && <Button type="button" onClick={openCreate} className="bg-gradient-to-r from-orange-500 to-amber-500 text-white"><Plus className="ml-2 h-4 w-4" /> إضافة منتج</Button>}</div>
    <div className="flex flex-wrap gap-2 rounded-2xl border border-white/[0.07] bg-[#141417] p-2"><Button type="button" variant={selectedWarehouseId === 'all' ? 'default' : 'outline'} onClick={() => setSelectedWarehouseId('all')} className={selectedWarehouseId === 'all' ? 'bg-orange-500 text-white' : ''}>كل المخازن</Button>{warehouses.map(warehouse => <Button key={warehouse.id} type="button" variant={selectedWarehouseId === warehouse.id ? 'default' : 'outline'} onClick={() => setSelectedWarehouseId(warehouse.id)} className={selectedWarehouseId === warehouse.id ? 'bg-orange-500 text-white' : ''}>{warehouse.name}</Button>)}</div>
    {selectedWarehouseId === 'all' && canManage && <p className="text-xs text-orange-300">التعديل في وضع «كل المخازن» يحفظ الكمية في المخزن الافتراضي.</p>}
    {message && <p role="status" className={`rounded-lg px-3 py-2 text-sm ${message.type === 'error' ? 'bg-rose-500/15 text-rose-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{message.text}</p>}
    {showForm && <form onSubmit={save} className="space-y-4 rounded-2xl border border-orange-500/40 bg-[#141417] p-5 shadow-lg"><div className="flex items-center justify-between"><h2 className="text-lg font-bold">{editingId ? 'تعديل المنتج' : 'إضافة منتج إلى المخزن'}</h2><Button type="button" variant="ghost" size="icon" onClick={() => setShowForm(false)}><X className="h-4 w-4" /></Button></div><div className="grid gap-3 md:grid-cols-3">
      <label className="space-y-1 text-right text-sm font-semibold">اسم المنتج *<Input required autoComplete="off" className="text-right" value={form.name} onChange={event => setField('name', event.target.value)} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">الباركود / SKU<Input autoComplete="off" className="text-right" value={form.sku} onChange={event => setField('sku', event.target.value)} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">التصنيف<Input autoComplete="off" className="text-right" value={form.category} onChange={event => setField('category', event.target.value)} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">سعر التكلفة ({currencySymbol()}) *<CurrencyInput required autoComplete="off" className="text-right" value={form.costPrice} onValueChange={value => setField('costPrice', value)} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">سعر البيع ({currencySymbol()}) *<CurrencyInput required autoComplete="off" className="text-right" value={form.sellPrice} onValueChange={value => setField('sellPrice', value)} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">الكمية في المخزن *<Input required inputMode="decimal" autoComplete="off" className="text-right" value={form.quantity} onChange={event => setField('quantity', normalizeDigits(event.target.value))} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">المخزن *<select required autoComplete="off" className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-right font-normal" value={form.warehouseId} onChange={event => setField('warehouseId', event.target.value)}><option value="">اختر المخزن</option>{warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
      <label className="space-y-1 text-right text-sm font-semibold">حد التنبيه<Input inputMode="numeric" autoComplete="off" className="text-right" value={form.minStock} onChange={event => setField('minStock', normalizeDigits(event.target.value))} /></label>
      <label className="space-y-1 text-right text-sm font-semibold">المورد<select autoComplete="off" className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-right font-normal" value={form.supplierId} onChange={event => { const supplier = suppliers.find(item => item.id === event.target.value); setForm(current => ({ ...current, supplierId: event.target.value, supplierName: supplier?.name || '' })); }}><option value="">غير مسجل</option>{suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label>
      <label className="space-y-1 text-right text-sm font-semibold md:col-span-3">ملاحظات المنتج<textarea rows={2} autoComplete="off" className="w-full resize-none rounded-xl border border-white/[0.07] p-3 text-right font-normal" value={form.notes} onChange={event => setField('notes', event.target.value)} /></label>
    </div><div className={`rounded-xl border p-3 text-sm ${profit < 0 ? 'border-rose-500/40 bg-rose-500/15 text-rose-300' : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'}`}>الربح المتوقع: <b>{formatNumber(profit)} {currencySymbol()}</b><span className="mx-2">•</span>الهامش: <b>{margin.toFixed(1)}%</b></div>{message?.type === 'error' && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-sm font-medium text-rose-300">{message.text}</div>}<div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => setShowForm(false)}>إلغاء</Button><Button type="submit" disabled={saving} className="bg-gradient-to-r from-orange-500 to-amber-500 text-white">{saving ? 'جارٍ الحفظ...' : editingId ? 'حفظ التعديل' : 'حفظ المنتج'}</Button></div></form>}
    <div className="flex justify-end"><Input autoComplete="off" aria-label="بحث عن منتج" className="max-w-xs bg-[#141417] text-right" value={searchTerm} onChange={event => setSearchTerm(event.target.value)} /></div>
    <div className="overflow-x-auto rounded-2xl border border-white/[0.07] bg-[#141417]"><Table><TableHeader><TableRow><TableHead className="text-right">المنتج</TableHead><TableHead className="text-right">الكود</TableHead><TableHead className="text-right">المورد / التصنيف</TableHead>{canSeeSensitive && <TableHead className="text-right">التكلفة</TableHead>}<TableHead className="text-right">سعر البيع</TableHead><TableHead className="text-right">الكمية</TableHead><TableHead className="text-right">إجراءات</TableHead></TableRow></TableHeader><TableBody>{rows.map(product => { const warehouseQuantity = product.productStocks.find(stock => stock.warehouse_id === quantityWarehouseId)?.quantity || 0; const draft = quantityDrafts[product.id] ?? String(warehouseQuantity); const changed = parseNumber(draft) !== warehouseQuantity; return <TableRow key={product.id}><TableCell className="font-bold text-right">{product.name}<div className="mt-1 flex flex-wrap gap-1 text-[11px] font-normal text-slate-400">{product.unit && <span className="rounded-full bg-[#18181B] px-2 py-0.5">{product.unit}</span>}</div></TableCell><TableCell className="text-right">{productBarcode(product) || '—'}</TableCell><TableCell className="text-right"><div>{product.supplier_name || suppliers.find(supplier => supplier.id === product.supplier_id)?.name || '—'}</div><div className="text-xs text-slate-400">{product.category || 'بدون تصنيف'}</div></TableCell>{canSeeSensitive && <TableCell className="text-right">{formatNumber(Number(product.cost_price || 0))} {currencySymbol()}</TableCell>}<TableCell className="text-right text-emerald-300">{formatNumber(Number(product.sell_price || 0))} {currencySymbol()}</TableCell><TableCell className="text-right"><div className="flex items-center justify-end gap-1">{canManage && <Button type="button" size="icon" variant="outline" className="h-7 w-7" disabled={!quantityWarehouseId || parseNumber(draft) <= 0} onClick={() => changeDraft(product.id, -1)}><Minus className="h-3 w-3" /></Button>}<Input aria-label={`كمية ${product.name}`} className="h-8 w-20 text-center" inputMode="decimal" autoComplete="off" value={draft} disabled={!canManage || !quantityWarehouseId} onChange={event => setQuantityDrafts(current => ({ ...current, [product.id]: normalizeDigits(event.target.value) }))} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void saveQuantity(product, draft); } }} />{canManage && <>{quantitySaving === product.id ? <Loader2 className="h-4 w-4 animate-spin text-orange-500" /> : changed && <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-emerald-300" aria-label="حفظ الكمية" onClick={() => void saveQuantity(product, draft)}><Check className="h-4 w-4" /></Button>}<Button type="button" size="icon" variant="outline" className="h-7 w-7" disabled={!quantityWarehouseId} onClick={() => changeDraft(product.id, 1)}><Plus className="h-3 w-3" /></Button></>}</div></TableCell><TableCell className="text-right">{canManage && <><Button type="button" variant="ghost" size="icon" aria-label="تعديل المنتج" disabled={saving} onClick={() => openEdit(product)}><Pencil className="h-4 w-4" /></Button><Button type="button" variant="ghost" size="icon" aria-label="حذف المنتج" disabled={saving} onClick={() => void remove(product)}><Trash2 className="h-4 w-4 text-red-500" /></Button></>}</TableCell></TableRow>; })}</TableBody></Table></div>
  </div>;
}
