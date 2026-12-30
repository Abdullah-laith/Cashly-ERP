'use client';
import HelpTip from '@/components/HelpTip';
import {catalogPages} from '@/lib/catalog-pages';
import {Expiry,type Packs} from '@/components/PackOptions';
import {StockCount} from '@/components/StockCount';

import { friendlyError } from '@/lib/friendly-error';
import { currencySymbol, formatMoney, useCurrencySubscription } from '@/lib/currency';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import Link from 'next/link';
import { Button, buttonVariants } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Barcode, Box, FileUp, ImagePlus, Minus, Pencil, Plus, Search, Trash2, Warehouse as WarehouseIcon, X } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore, useShown } from '@/components/ui/ShowMore';
import { exportToExcel } from '@/lib/export-excel';
import { CurrencyInput, normalizeCurrencyDigits } from '@/components/ui/CurrencyInput';
import { soundEngine } from '@/lib/sound-engine';
import { getCached, invalidateCache, setCached } from '@/src/lib/fast-cache';
import { useUserRole } from '@/lib/permissions';
import { barcodeConflict, productBarcode, productCode } from '@/lib/product-code';
import { useOrganization } from '@/components/organization-provider';
import { normalizeCustomerText } from '@/lib/customer-normalization';
import { quantityHint, quantityNumber, wholeNumber } from '@/lib/whole-number';
import { qtyLabel, qtyText, roundQty, unitName } from '@/lib/quantity';
import { businessProfile, storeFeatures, storeWords } from '@/lib/business-profiles';
import { PRODUCT_IMAGE_ACCEPT, prepareProductImage, productImageUrl, removeProductImage, uploadProductImage } from '@/lib/product-image';

type Product = Packs & { id: string; name: string; sell_price: number | null; cost_price: number | null; quantity: number | null; code?: string | null; sku?: string | null; category?: string | null; unit?: string | null; supplier_id?: string | null; supplier_name?: string | null; min_stock?: number | null; notes?: string | null; image_path?: string | null; by_weight?: boolean | null; no_stock?: boolean | null };
type Warehouse = { id: string; name: string; location: string | null; notes: string | null; is_default: boolean };
type Stock = { product_id: string; warehouse_id: string; quantity: number; avg_cost: number };
type ProductRow = Product & { stocks: Stock[]; selectedQuantity: number; totalQuantity: number };
type Supplier = { id: string; name: string; phone?: string | null };
type ProductForm = { noStock: boolean; byWeight: boolean; carton:string; dozen:boolean; expiry:string; name: string; sku: string; category: string; unit: string; costPrice: string; sellPrice: string; quantity: string; warehouseId: string; minStock: string; supplierId: string; supplierName: string; notes: string };
type WarehouseForm = { name: string; location: string; notes: string; is_default: boolean };
type SupabaseErrorLike = { message?: string; details?: string; hint?: string; code?: string };

const getSupabaseErrorMessage = (error: unknown, fallback: string) => {
  return friendlyError(error, fallback);
};

const throwSupabaseError = (error: unknown): never => {
  const err = error as SupabaseErrorLike;
  throw new Error(getSupabaseErrorMessage(err, 'حدث خطأ في قاعدة البيانات'));
};

const describeSupabaseError = (error: unknown) => {
  const err = error as SupabaseErrorLike;
  return { message: err.message, details: err.details, hint: err.hint, code: err.code };
};

const parseNumber = (value: string) => Number(normalizeCurrencyDigits(value)) || 0;
const emptyForm: ProductForm = { noStock: false, byWeight: false, carton:'', dozen:false, expiry:'', name: '', sku: '', category: '', unit: 'قطعة', costPrice: '', sellPrice: '', quantity: '', warehouseId: '', minStock: '5', supplierId: '', supplierName: '', notes: '' };
const emptyWarehouse: WarehouseForm = { name: '', location: '', notes: '', is_default: false };
const emptyTransfer = { productId: '', fromWarehouseId: '', toWarehouseId: '', quantity: '1' };
const noImage = { blob: null as Blob | null, preview: '', removed: false };

export default function InventoryPage() {
  useCurrencySubscription();
  const [products, setProducts] = useState<Product[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [selectedWarehouse, setSelectedWarehouse] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [showProductForm, setShowProductForm] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [form, setForm] = useState<ProductForm>(emptyForm);
  const [showSupplierForm, setShowSupplierForm] = useState(false);
  const [newSupplier, setNewSupplier] = useState({ name: '', phone: '' });
  const [showWarehouseForm, setShowWarehouseForm] = useState(false);
  const [showTransfer, setShowTransfer] = useState(false);
  const [editingWarehouse, setEditingWarehouse] = useState<string | null>(null);
  const [warehouseForm, setWarehouseForm] = useState<WarehouseForm>(emptyWarehouse);
  const [transfer, setTransfer] = useState(emptyTransfer);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const formTop = useRef<HTMLFormElement>(null);
  // What the form showed when it opened, so a sale made meanwhile is never overwritten.
  const shown = useRef<{ warehouseId: string; quantity: number | null }>({ warehouseId: '', quantity: null });
  const [legacyWarehouseSchema, setLegacyWarehouseSchema] = useState(false);
  const { can } = useUserRole();
  const canSeeSensitive = can('view_cost_prices');
  const canManage = can('manage_inventory');
  const canWriteProduct = canManage && canSeeSensitive;
  const canUseSuppliers = canWriteProduct && can('manage_purchases');
  const canDelete = canManage && can('delete_records');
  const { organizationId, organization, user, isOwner } = useOrganization();
  const canShowMargin = canSeeSensitive && can('view_dashboard_profits');
  const cacheKey = ['products', organizationId, user?.id, canSeeSensitive, canUseSuppliers].join(':');
  const profile = businessProfile(organization.business_category);
  const features = storeFeatures(organization);
  const words = storeWords(organization);
  const [image, setImage] = useState(noImage);

  const load = async () => {
    const cached = getCached<{ products: Product[]; warehouses: Warehouse[]; stocks: Stock[]; suppliers: Supplier[] }>(cacheKey);
    if (cached) { setProducts(cached.products); setWarehouses(cached.warehouses); setStocks(cached.stocks); setSuppliers(cached.suppliers); setLoaded(true); }
    const [{ data: productData, error: productError }, { data: stockData, error: stockError }, { data: supplierData, error: supplierError }, warehouseResult] = await Promise.all([
      catalogPages<unknown>((a,b)=>(canSeeSensitive ? supabase.from('products_costed').select(canUseSuppliers ? '*' : 'id,name,sku,code,category,quantity,sell_price,min_stock,image_path,unit,notes,cost_price,carton_size,dozen_enabled,expiry_date,by_weight,no_stock').is('deleted_at', null).order('name')
        : supabase.from('products').select('id,name,sku,code,category,quantity,sell_price,min_stock,image_path,carton_size,dozen_enabled,expiry_date,by_weight,no_stock').is('deleted_at', null).order('name')).order('id').range(a,b)),
      catalogPages((a,b)=>(!canSeeSensitive ? supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity')
        : supabase.from('product_warehouse_stock_costed').select('product_id, warehouse_id, quantity, avg_cost')).order('product_id').order('warehouse_id').range(a,b)),
      canUseSuppliers ? catalogPages((a, b) => supabase.from('suppliers').select('id, name, phone').is('deleted_at', null).order('name').order('id').range(a, b)) : { data: [], error: null },
      supabase.from('warehouses').select('id, name, location, notes, is_default').order('name'),
    ]);
    let { data: warehouseData, error: warehouseError } = warehouseResult;
    let isLegacy = false;
    if (warehouseError?.code === '42703') {
      const fallback = await supabase.from('warehouses').select('id, name, location').order('name');
      warehouseData = fallback.data?.map(warehouse => ({ ...warehouse, notes: null, is_default: false })) || null;
      warehouseError = fallback.error; isLegacy = !fallback.error;
    }
    const error = productError || stockError || supplierError || warehouseError;
    if (error) throw new Error(error.message);
    const next = { products: (productData || []) as Product[], warehouses: (warehouseData || []) as Warehouse[], stocks: (stockData || []).map(stock => ({ ...stock, quantity: Number(stock.quantity || 0), avg_cost: Number(('avg_cost' in stock && stock.avg_cost) || 0) })) as Stock[], suppliers: (supplierData || []) as Supplier[] };
    setCached(cacheKey, next); setProducts(next.products); setWarehouses(next.warehouses); setStocks(next.stocks); setSuppliers(next.suppliers); setLegacyWarehouseSchema(isLegacy); setLoaded(true);
  };

  useEffect(() => { load().catch(error => { setMessage({ type: 'error', text: friendlyError(error, 'تعذر تحميل المنتجات') }); soundEngine.playError(); }); }, [cacheKey]);

  const selectedWarehouseId = selectedWarehouse === 'all' ? null : selectedWarehouse;
  const rows = useMemo<ProductRow[]>(() => products.map(product => {
    const productStocks = stocks.filter(stock => stock.product_id === product.id);
    const totalQuantity = productStocks.reduce((sum, stock) => sum + stock.quantity, 0);
    const selectedQuantity = selectedWarehouseId ? productStocks.find(stock => stock.warehouse_id === selectedWarehouseId)?.quantity || 0 : Number(product.quantity || totalQuantity);
    return { ...product, stocks: productStocks, selectedQuantity, totalQuantity };
  }).filter(product => normalizeCustomerText(product.name).includes(normalizeCustomerText(searchTerm)) || productBarcode(product).toLowerCase().includes(searchTerm.trim().toLowerCase())), [products, stocks, selectedWarehouseId, searchTerm]);
  const listed = useShown(50, `${selectedWarehouse}|${searchTerm}`);
  const summary = useMemo(() => ({ itemCount: rows.filter(row => row.no_stock || row.selectedQuantity > 0).length, cost: rows.reduce((sum, row) => sum + row.selectedQuantity * Number(row.cost_price || 0), 0), value: rows.reduce((sum, row) => sum + row.selectedQuantity * Number(row.sell_price || 0), 0), low: rows.filter(row => !row.no_stock && row.selectedQuantity <= Number(row.min_stock ?? 5)).length }), [rows]);
  // Pieces of deleted products still sit in the stock table; they count for deleting a warehouse, not on screen.
  const liveCounts = useMemo(() => { const live = new Set(products.map(product => product.id)); const counts = new Map<string, number>(); for (const stock of stocks) if (live.has(stock.product_id)) { counts.set(stock.warehouse_id, (counts.get(stock.warehouse_id) || 0) + stock.quantity); counts.set('all', (counts.get('all') || 0) + stock.quantity); } return counts; }, [products, stocks]);
  const warehouseCounts = useMemo(() => new Map(warehouses.map(warehouse => [warehouse.id, stocks.filter(stock => stock.warehouse_id === warehouse.id).reduce((sum, stock) => sum + stock.quantity, 0)])), [warehouses, stocks]);
  // The switch in Settings decides; a product already sold by weight keeps the choice visible.
  const askWeight = !!organization.sells_by_weight || !!editingProduct?.by_weight;
  // The same for the other choices: what a product already uses never disappears from its form.
  const askNoStock = features.made || !!editingProduct?.no_stock;
  const askPacks = !form.noStock && !form.byWeight && (features.wholesale || !!editingProduct?.carton_size || !!editingProduct?.dozen_enabled);
  const askExpiry = features.expiry || !!editingProduct?.expiry_date;
  const losing = form.noStock && editingProduct && !editingProduct.no_stock ? stocks.filter(stock => stock.product_id === editingProduct.id).reduce((sum, stock) => sum + stock.quantity, 0) : 0;
  // A dish or a service is never counted, moved or bought by the piece.
  const counted = useMemo(() => products.filter(product => !product.no_stock), [products]);
  const setField = (key: keyof ProductForm, value: string) => setForm(current => ({ ...current, [key]: value }));
  const formWarehouse = selectedWarehouseId || warehouses.find(warehouse => warehouse.is_default)?.id || warehouses[0]?.id || '';
  // The form can open before warehouses load; fill the default once they arrive.
  useEffect(() => { if (showProductForm && formWarehouse) setForm(current => current.warehouseId ? current : { ...current, warehouseId: formWarehouse }); }, [showProductForm, formWarehouse]);
  useEffect(() => { if (showProductForm) formTop.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [showProductForm, editingProduct?.id]);
  const stockIn = (productId: string, warehouseId: string) => stocks.find(stock => stock.product_id === productId && stock.warehouse_id === warehouseId)?.quantity ?? null;
  /** Writes a stock only if it is still what the screen showed (null = no row yet), then refreshes the product total. */
  const writeStock = async (productId: string, warehouseId: string, expected: number | null, next: number) => {
    const table = supabase.from('product_warehouse_stock');
    const { data, error } = expected === null
      ? await table.insert({ product_id: productId, warehouse_id: warehouseId, quantity: next }).select('product_id')
      : await table.update({ quantity: next }).eq('product_id', productId).eq('warehouse_id', warehouseId).eq('quantity', expected).select('product_id');
    if (error && error.code !== '23505') throwSupabaseError(error);
    if (error || !data?.length) { await load().catch(() => undefined); throw new Error('تغيّرت كمية المنتج من جهاز آخر. راجع الكمية الجديدة ثم أعد المحاولة'); }
    const { error: syncError } = await supabase.rpc('sync_product_total', { product_id_param: productId }); if (syncError) throwSupabaseError(syncError);
  };
  const categoryOptions = useMemo(() => [...new Set([...profile.categories, ...products.map(product => product.category || '').filter(Boolean)])], [profile, products]);
  const pickImage = async (file?: File) => { if (!file) return; try { const blob = await prepareProductImage(file); setImage({ blob, preview: URL.createObjectURL(blob), removed: false }); setMessage(null); } catch (error) { setMessage({ type: 'error', text: friendlyError(error, 'تعذر تجهيز الصورة') }); } };
  const openCreate = () => { setImage(noImage); setEditingProduct(null); setForm({ ...emptyForm, noStock: features.made && profile.on.includes('made'), warehouseId: formWarehouse }); setShowSupplierForm(false); setMessage(null); setShowProductForm(true); };
  const openEdit = (product: Product) => { shown.current = { warehouseId: formWarehouse, quantity: stockIn(product.id, formWarehouse) }; setImage({ ...noImage, preview: productImageUrl(product.image_path) }); setEditingProduct(product); setForm({ noStock: !!product.no_stock, byWeight: !!product.by_weight, carton:String(product.carton_size??''),dozen:!!product.dozen_enabled,expiry:product.expiry_date||'',name: product.name, sku: productBarcode(product), category: product.category || '', unit: product.unit || 'قطعة', costPrice: String(product.cost_price ?? ''), sellPrice: String(product.sell_price ?? ''), quantity: String(stocks.find(s=>s.product_id===product.id&&s.warehouse_id===formWarehouse)?.quantity??0), warehouseId: formWarehouse, minStock: String(product.min_stock ?? 5), supplierId: product.supplier_id || '', supplierName: product.supplier_name || '', notes: product.notes || '' }); setShowSupplierForm(false); setMessage(null); setShowProductForm(true); };

  const saveSupplier = async () => {
    if (!canUseSuppliers || saving) return;
    if (!newSupplier.name.trim()) return setMessage({ type: 'error', text: 'اكتب اسم المورد أولاً' });
    setSaving(true); setMessage(null);
    try {
      const { data, error } = await supabase.from('suppliers').insert({ name: newSupplier.name.trim(), phone: newSupplier.phone.trim() || null }).select('id, name, phone').single();
      if (error) throwSupabaseError(error);
      const supplier = data as Supplier; setSuppliers(current => [...current, supplier].sort((a, b) => a.name.localeCompare(b.name)));
      setForm(current => ({ ...current, supplierId: supplier.id, supplierName: supplier.name })); setNewSupplier({ name: '', phone: '' }); setShowSupplierForm(false); invalidateCache('products'); soundEngine.playSave(); setMessage({ type: 'success', text: 'تم حفظ المورد واختياره للمنتج' });
    } catch (error) { const details = describeSupabaseError(error); console.error('Supplier save failed:', JSON.stringify(details)); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, friendlyError(error, 'تعذر حفظ المورد')) }); soundEngine.playError(); } finally { setSaving(false); }
  };

  const saveProduct = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); if (!canWriteProduct || saving) return;
    const cost = parseNumber(form.costPrice); const sell = parseNumber(form.sellPrice);
    if (form.noStock) { if (!form.name.trim() || !form.sellPrice.trim()) return setMessage({ type: 'error', text: 'اكتب الاسم وسعر البيع' }); }
    else if (!form.name.trim() || !form.warehouseId || !form.costPrice.trim() || !form.sellPrice.trim() || !form.quantity.trim()) return setMessage({ type: 'error', text: 'أكمل اسم المنتج والأسعار والكمية والمخزن' });
    const sameQuantity = Boolean(editingProduct) && form.quantity.trim() === String(shown.current.quantity ?? 0);
    const quantity = form.noStock ? 0 : quantityNumber(form.quantity, form.byWeight);
    if (quantity === null && !sameQuantity) return setMessage({ type: 'error', text: quantityHint(form.byWeight) });
    const minStock = wholeNumber(form.minStock || '0');
    if (minStock === null) return setMessage({ type: 'error', text: 'اكتب الحد الأدنى للتنبيه رقماً صحيحاً' });
    setSaving(true); setMessage(null);
    let newImage: string | null = null; let productSaved = false;
    try {
      const sku = form.sku.trim() || null;
      const conflict = await barcodeConflict(sku, editingProduct?.id); if (conflict) throw new Error(conflict);
      const code = productCode(sku, editingProduct?.code);
      if (image.blob) { if (!organizationId) throw new Error('تعذر تحديد المتجر، أعد تحميل الصفحة'); newImage = await uploadProductImage(organizationId, image.blob); }
      const oldImage = editingProduct?.image_path || null;
      const payload = { no_stock: form.noStock, by_weight: form.byWeight, carton_size:form.carton&&!form.byWeight&&!form.noStock?Number(form.carton):null,dozen_enabled:form.dozen&&!form.byWeight&&!form.noStock,expiry_date:form.expiry||null,name: form.name.trim(), sku, code, category: form.category.trim() || null, unit: form.unit.trim() || 'قطعة', ...(canUseSuppliers ? { supplier_id: form.supplierId || null, supplier_name: form.supplierName.trim() || null } : {}), cost_price: cost, sell_price: sell, min_stock: minStock, notes: form.notes.trim() || null, ...(newImage ? { image_path: newImage } : image.removed ? { image_path: null } : {}) };
      let productId = editingProduct?.id;
      if (productId) { const { error } = await supabase.from('products').update(payload).eq('id', productId); if (error) throwSupabaseError(error); }
      else { const { data, error } = await supabase.from('products').insert({ ...payload, quantity }).select('id').single(); if (error) throwSupabaseError(error); if (!data?.id) throw new Error('لم تُرجع قاعدة البيانات معرّف المنتج بعد الحفظ'); productId = data.id; shown.current = { warehouseId: '', quantity: null }; setEditingProduct({ ...payload, id: productId } as Product); }
      productSaved = true;
      if (oldImage && (newImage || image.removed)) void removeProductImage(oldImage);
      if (form.noStock) { /* nothing to count */ }
      else if (!editingProduct || !shown.current.warehouseId) {
        const { error: stockError } = await supabase.from('product_warehouse_stock').upsert({ product_id: productId, warehouse_id: form.warehouseId, quantity }, { onConflict: 'product_id,warehouse_id' }); if (stockError) throwSupabaseError(stockError);
        const { error: syncError } = await supabase.rpc('sync_product_total', { product_id_param: productId }); if (syncError) throwSupabaseError(syncError);
      } else if (!sameQuantity) await writeStock(productId!, form.warehouseId, shown.current.quantity, quantity!);
      invalidateCache('products'); invalidateCache('dashboard');
      setShowProductForm(false); setEditingProduct(null); setForm(emptyForm);
      setMessage({ type: 'success', text: editingProduct ? 'تم تعديل المنتج بنجاح' : 'تمت إضافة المنتج بنجاح' });
      try { soundEngine.playSave(); } catch (soundError) { console.warn('Product save sound failed:', soundError); }
      try { await load(); } catch (reloadError) { console.warn('Product list refresh failed after save:', reloadError); }
    } catch (error) {
      if (!productSaved) void removeProductImage(newImage);
      const details = describeSupabaseError(error);
      console.error('Product save failed:', JSON.stringify(details));
      const errorMessage = getSupabaseErrorMessage(error, friendlyError(error, 'تعذر حفظ المنتج'));
      setMessage({ type: 'error', text: errorMessage });
      try { soundEngine.playError(); } catch (soundError) { console.warn('Product error sound failed:', soundError); }
    } finally { setSaving(false); }
  };

  const changeQuantity = async (row: ProductRow, delta: number) => { if (saving) return; if (!selectedWarehouseId) return setMessage({ type: 'error', text: 'اختر مخزناً محدداً لتعديل الكمية' }); const next = roundQty(row.selectedQuantity + delta); if (next < 0) return; setSaving(true); try { await writeStock(row.id, selectedWarehouseId, stockIn(row.id, selectedWarehouseId), next); invalidateCache('products'); invalidateCache('dashboard'); soundEngine.playSave(); setMessage(null); await load().catch(() => undefined); } catch (error) { console.error('Stock update failed:', JSON.stringify(describeSupabaseError(error))); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, 'تعذر تعديل كمية المخزون') }); } finally { setSaving(false); } };
  const removeProduct = async (row: ProductRow) => { if (!canDelete) return; if (!window.confirm('هل أنت متأكد من حذف المنتج؟')) return; try { const { error } = await supabase.from('products').update({ deleted_at: new Date().toISOString() }).eq('id', row.id); if (error) throwSupabaseError(error); invalidateCache('products'); invalidateCache('dashboard'); soundEngine.playSave(); await load(); } catch (error) { console.error('Product delete failed:', JSON.stringify(describeSupabaseError(error))); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, 'تعذر حذف المنتج') }); } };
  const openWarehouse = (warehouse?: Warehouse) => { setEditingWarehouse(warehouse?.id || null); setWarehouseForm(warehouse ? { name: warehouse.name, location: warehouse.location || '', notes: warehouse.notes || '', is_default: warehouse.is_default } : emptyWarehouse); setMessage(null); setShowWarehouseForm(true); };
  const saveWarehouse = async () => { if (saving) return; if (!warehouseForm.name.trim()) return setMessage({ type: 'error', text: 'اكتب اسم المخزن أولاً' }); setSaving(true); try { if (warehouseForm.is_default && !legacyWarehouseSchema) { const { error } = await supabase.from('warehouses').update({ is_default: false }).neq('id', editingWarehouse || '00000000-0000-0000-0000-000000000000'); if (error) throwSupabaseError(error); } const payload = legacyWarehouseSchema ? { name: warehouseForm.name.trim(), location: warehouseForm.location.trim() || null } : { ...warehouseForm, name: warehouseForm.name.trim(), location: warehouseForm.location.trim() || null, notes: warehouseForm.notes.trim() || null }; const query = editingWarehouse ? supabase.from('warehouses').update(payload).eq('id', editingWarehouse) : supabase.from('warehouses').insert(payload); const { error } = await query; if (error) throwSupabaseError(error); setShowWarehouseForm(false); setMessage({ type: 'success', text: editingWarehouse ? 'تم تعديل المخزن' : 'تمت إضافة المخزن' }); await load().catch(() => undefined); } catch (error) { console.error('Warehouse save failed:', JSON.stringify(describeSupabaseError(error))); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, friendlyError(error, 'تعذر حفظ المخزن')) }); } finally { setSaving(false); } };
  const deleteWarehouse = async (id: string) => { if (!canDelete) return; if ((warehouseCounts.get(id) || 0) > 0) return setMessage({ type: 'error', text: 'لا يمكن حذف مخزن يحتوي على منتجات' }); try { const { error } = await supabase.from('warehouses').delete().eq('id', id); if (error) throwSupabaseError(error); setConfirmDelete(null); if (selectedWarehouse === id) setSelectedWarehouse('all'); await load(); } catch (error) { console.error('Warehouse delete failed:', JSON.stringify(describeSupabaseError(error))); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, 'تعذر حذف المخزن') }); } };
  const doTransfer = async () => { if (saving) return; if (!transfer.productId || !transfer.fromWarehouseId || !transfer.toWarehouseId) return setMessage({ type: 'error', text: 'أكمل بيانات التحويل' }); const moved = products.find(product => product.id === transfer.productId); const quantity = quantityNumber(transfer.quantity, moved?.by_weight); if (!quantity) return setMessage({ type: 'error', text: quantityHint(moved?.by_weight) }); setSaving(true); try { const { error } = await supabase.rpc('transfer_stock', { product_id_param: transfer.productId, from_warehouse_id_param: transfer.fromWarehouseId, to_warehouse_id_param: transfer.toWarehouseId, quantity_param: quantity }); if (error) throwSupabaseError(error); setShowTransfer(false); setTransfer(emptyTransfer); invalidateCache('products'); setMessage({ type: 'success', text: 'تم تحويل المخزون' }); await load().catch(() => undefined); } catch (error) { console.error('Stock transfer failed:', JSON.stringify(describeSupabaseError(error))); setMessage({ type: 'error', text: getSupabaseErrorMessage(error, friendlyError(error, 'تعذر تحويل المخزون')) }); } finally { setSaving(false); } };
  const dialogError = message?.type === 'error' && <p role="alert" className="rounded-lg bg-rose-500/15 px-3 py-2 text-sm text-rose-300">{message.text}</p>;
  const profit = parseNumber(form.sellPrice) - parseNumber(form.costPrice); const margin = parseNumber(form.sellPrice) > 0 ? profit / parseNumber(form.sellPrice) * 100 : 0;

  return <div dir="rtl" className="inventory-page min-h-screen min-w-0 max-w-full overflow-x-hidden bg-[#09090B] p-6 text-slate-100">
    <div className="mb-5 flex min-w-0 flex-wrap items-center justify-between gap-3"><div><div className="flex items-center gap-1"><h1 className="text-2xl font-bold">{words.stock}</h1><HelpTip title="إدارة المخزون">اختر المخزن قبل الجرد. امسح الباركود وسجّل الكمية التي عدَدتها والتالف حسب الحقول، ثم راجع الفرق قبل الحفظ.</HelpTip></div></div><div className="flex flex-wrap gap-2"><Button onClick={() => { soundEngine.playPrint(); void exportToExcel({ fileName: 'inventory.xlsx', sheetName: 'المخزون', title: 'تقرير إدارة المخزون', columns: [{ header: 'المنتج', key: 'name' }, { header: 'الباركود', key: 'barcode' }, { header: 'سعر البيع', key: 'sellPrice', numeric: true }, { header: 'الكمية', key: 'quantity', numeric: true }], rows: rows.map(row => ({ name: row.name, barcode: productBarcode(row), sellPrice: Number(row.sell_price || 0), quantity: row.no_stock ? '' : row.selectedQuantity })), summaryRow: { name: 'الإجمالي', sellPrice: '', quantity: rows.reduce((sum, row) => sum + row.selectedQuantity, 0) } }); }} variant="outline">تصدير Excel</Button><Link href="/dashboard/inventory/labels" className={buttonVariants({ variant: 'outline' })}><Barcode className="ml-2 h-4 w-4" />ملصقات باركود</Link>{isOwner && <Link href="/dashboard/import" className={buttonVariants({ variant: 'outline' })}><FileUp className="ml-2 h-4 w-4" />استيراد من ملف</Link>}{canManage && <><Button onClick={() => { setMessage(null); setShowTransfer(true); }} variant="outline"><WarehouseIcon className="ml-2 h-4 w-4" />تحويل بين المخازن</Button><Button onClick={() => openWarehouse()} className="bg-orange-500 text-white"><Plus className="ml-2 h-4 w-4" />إضافة مخزن جديد</Button></>}</div></div>
    {products.some(p=>p.expiry_date)&&<details className="rounded-xl border border-white/10 p-4 text-sm"><summary className="cursor-pointer">تواريخ الصلاحية · الأقرب أولاً</summary>{products.filter(p=>p.expiry_date).sort((a,b)=>a.expiry_date!.localeCompare(b.expiry_date!)).map(p=><div key={p.id} className="flex flex-wrap justify-between gap-2 border-b border-white/10 py-2">{p.name}<Expiry date={p.expiry_date}/><time>{p.expiry_date}</time></div>)}</details>}
    {can('manage_inventory') && (counted.length > 0 || !features.made) && <StockCount key={organizationId} products={counted} warehouses={warehouses} stocks={stocks} reload={load} />}
    {message && <div role="status" className={`mb-4 rounded-lg px-3 py-2 text-sm ${message.type === 'error' ? 'bg-rose-500/15 text-rose-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{message.text}</div>}
    <div className="mb-5 flex min-w-0 max-w-full gap-2 overflow-x-auto rounded-2xl border border-white/[0.07] bg-[#141417] p-2"><button onClick={() => setSelectedWarehouse('all')} className={`whitespace-nowrap rounded-xl px-4 py-2 text-sm ${selectedWarehouse === 'all' ? 'bg-orange-500 text-white' : 'text-slate-300 hover:bg-orange-500/15'}`}>كل المخازن <span className="mr-1 text-xs opacity-75">{qtyText(liveCounts.get('all'))}</span></button>{warehouses.map(warehouse => <div key={warehouse.id} className="flex shrink-0 items-center gap-1"><button onClick={() => setSelectedWarehouse(warehouse.id)} className={`whitespace-nowrap rounded-xl px-4 py-2 text-sm ${selectedWarehouse === warehouse.id ? 'bg-orange-500 text-white' : 'text-slate-300 hover:bg-orange-500/15'}`}>{warehouse.name} <span className="mr-1 text-xs opacity-75">{qtyText(liveCounts.get(warehouse.id))}</span></button>{canManage && <><button aria-label={`تعديل ${warehouse.name}`} onClick={() => openWarehouse(warehouse)} className="rounded p-1 text-slate-400 hover:text-orange-500"><Pencil className="h-3.5 w-3.5" /></button>{canDelete && <button aria-label={`حذف ${warehouse.name}`} onClick={() => { setMessage(null); setConfirmDelete(warehouse.id); }} className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}</>}</div>)}</div>
    <div className="mb-5 grid grid-cols-1 gap-4 md:grid-cols-4">{[['مواد متوفرة', summary.itemCount.toLocaleString('en-US'), 'text-slate-100'], ...(canSeeSensitive ? [['قيمة المخزون بالتكلفة', `${formatMoney(summary.cost)}`, 'text-blue-500'], ['قيمة المبيعات المتوقعة', `${formatMoney(summary.value)}`, 'text-emerald-500']] : []), ['مواد قاربت على النفاد', summary.low.toLocaleString('en-US'), 'text-rose-500']].map(([label, value, color]) => <Card key={label} className="border-white/[0.07] bg-[#141417]"><CardContent className="p-4"><p className="text-xs text-slate-400">{label}</p><p className={`mt-1 text-xl font-bold ${color}`}>{value}</p></CardContent></Card>)}</div>
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><div className="relative"><Search className="absolute right-3 top-3 h-4 w-4 text-slate-400" /><Input placeholder="بحث بالاسم أو الباركود..." autoComplete="off" className="w-72 max-w-full bg-[#141417] pr-10" value={searchTerm} onChange={event => setSearchTerm(event.target.value)} /></div>{canWriteProduct && <Button onClick={openCreate} className="bg-gradient-to-r from-orange-500 to-amber-500 text-white"><Plus className="ml-2 h-4 w-4" />{words.addItem}</Button>}</div>
    {canWriteProduct && showProductForm && <form ref={formTop} onSubmit={saveProduct} autoComplete="off" className="mb-5 scroll-mt-20 rounded-2xl border border-orange-500/40 bg-[#141417] p-5 shadow-lg"><div className="mb-5 flex items-center justify-between"><div><p className="text-xs font-semibold text-orange-300">تفاصيل المنتج والمخزون</p><h2 className="text-xl font-bold">{editingProduct ? 'تعديل المنتج' : words.addItem}</h2></div><Button type="button" variant="ghost" size="icon" aria-label="إغلاق" onClick={() => setShowProductForm(false)}><X className="h-4 w-4" /></Button></div><div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
      <label className="space-y-1 text-sm font-bold text-slate-300">اسم {words.item} *<Input required placeholder={`مثال: ${profile.productExample}`} value={form.name} onChange={event => setField('name', event.target.value)} /></label>
      {askNoStock && <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-bold text-slate-300"><input type="checkbox" checked={form.noStock} onChange={event => setForm(current => ({ ...current, noStock: event.target.checked }))} className="h-4 w-4 accent-[#F97316]" /><span>تنباع بدون كمية<span className="block text-xs font-normal text-slate-400">{losing > 0 ? <span className="text-amber-300">كميتها الحالية ({qtyLabel(losing, editingProduct?.by_weight)}) راح تنمسح</span> : 'أكلة أو خدمة، ما تنقص من المخزن'}</span></span></label>}
      <label className="space-y-1 text-sm font-bold text-slate-300">الباركود / الكود (SKU)<Input autoComplete="off" dir="ltr" className="text-right" placeholder="امسح الباركود أو اكتبه" onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} value={form.sku} onChange={event => setField('sku', event.target.value)} /></label>
      <label className="space-y-1 text-sm font-bold text-slate-300">التصنيف / الفئة<Input list="product-category-options" autoComplete="off" placeholder={categoryOptions.slice(0, 3).join('، ') || 'مثال: إكسسوارات'} value={form.category} onChange={event => setField('category', event.target.value)} /><datalist id="product-category-options">{categoryOptions.map(option => <option key={option} value={option} />)}</datalist></label>
      {askWeight && <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-bold text-slate-300"><input type="checkbox" checked={form.byWeight} onChange={event => setForm(current => ({ ...current, byWeight: event.target.checked, unit: event.target.checked ? 'كغم' : current.unit === 'كغم' ? 'قطعة' : current.unit }))} className="h-4 w-4 accent-[#F97316]" /><span>يُباع بالوزن<span className="block text-xs font-normal text-slate-400">السعر والكمية بالكيلو</span></span></label>}
      {askPacks && <label className="space-y-1 text-sm font-bold text-slate-300">عدد القطع بالكارتون<Input type="number" min={2} max={100000} step={1} placeholder="اختياري" value={form.carton} onChange={e=>setField('carton',e.target.value)}/></label>}
      {askExpiry && <label className="space-y-1 text-sm font-bold text-slate-300">انتهاء الصلاحية<Input type="date" value={form.expiry} onChange={e=>setField('expiry',e.target.value)}/></label>}
      {askPacks && <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2 text-sm font-bold text-slate-300"><input type="checkbox" className="h-4 w-4 accent-[#F97316]" checked={form.dozen} onChange={e=>setForm({...form,dozen:e.target.checked})}/> البيع بالدرزن (12 قطعة)</label>}
      <label className="space-y-1 text-sm font-bold text-slate-300">الوحدة<Input list="product-unit-options" autoComplete="off" placeholder={profile.units.join('، ')} value={form.unit} onChange={event => setField('unit', event.target.value)} /><datalist id="product-unit-options">{profile.units.map(option => <option key={option} value={option} />)}</datalist></label>
      <div className="space-y-1 text-sm font-bold text-slate-300"><span>صورة المنتج <span className="font-normal text-slate-500">(اختياري)</span></span><div className="flex items-center gap-3"><label className="grid h-16 w-16 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-xl border border-dashed border-white/[0.15] bg-[#18181B] transition hover:border-orange-400">{image.preview ? <img src={image.preview} alt="صورة المنتج" className="h-full w-full object-cover" /> : <ImagePlus className="h-5 w-5 text-orange-300" />}<input type="file" aria-label="اختيار صورة المنتج" accept={PRODUCT_IMAGE_ACCEPT} className="sr-only" onChange={event => { void pickImage(event.target.files?.[0]); event.target.value = ''; }} /></label><div className="text-xs font-normal text-slate-400">{image.preview ? <button type="button" className="text-rose-300 hover:underline" onClick={() => setImage({ ...noImage, removed: true })}>إزالة الصورة</button> : profile.visual ? 'الصورة تساعد الكاشير يميّز المنتج بسرعة' : 'PNG أو JPG أو WEBP'}</div></div></div>
      <label className="space-y-1 text-sm font-bold text-slate-300">{form.noStock ? 'الكلفة عليك' : 'سعر التكلفة / الشراء'}{form.byWeight ? ' للكيلو' : ''} ({currencySymbol()}) {form.noStock ? <span className="font-normal text-slate-500">(اختياري، حتى يطلع الربح)</span> : '*'}<CurrencyInput required={!form.noStock} placeholder="مثال: 25000" value={form.costPrice} onValueChange={value => setField('costPrice', value)} /></label>
      <label className="space-y-1 text-sm font-bold text-slate-300">سعر البيع{form.byWeight ? ' للكيلو' : ''} ({currencySymbol()}) *<CurrencyInput required placeholder="مثال: 35000" value={form.sellPrice} onValueChange={value => setField('sellPrice', value)} /></label>
      {!form.noStock && <><label className="space-y-1 text-sm font-bold text-slate-300">{form.byWeight ? 'الكمية بالكيلو' : 'الكمية في المخزن'} *<Input required inputMode="decimal" placeholder={form.byWeight ? 'مثال: 12.5' : 'مثال: 10'} value={form.quantity} onChange={event => setField('quantity', event.target.value)} /></label>
      <label className="space-y-1 text-sm font-bold text-slate-300">المخزن *<select required className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 font-normal" value={form.warehouseId} onChange={event => { if (editingProduct) shown.current = { warehouseId: event.target.value, quantity: stockIn(editingProduct.id, event.target.value) }; setForm({...form, warehouseId:event.target.value, quantity: editingProduct?String(stocks.find(s=>s.product_id===editingProduct.id&&s.warehouse_id===event.target.value)?.quantity??0):form.quantity}); }}><option value="">اختر المخزن</option>{warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label>
      <label className="space-y-1 text-sm font-bold text-slate-300">الحد الأدنى للتنبيه<Input inputMode="numeric" placeholder="5" value={form.minStock} onChange={event => setField('minStock', event.target.value)} /></label></>}
      {canUseSuppliers && <div className="space-y-1 text-sm font-bold text-slate-300"><span>المورد</span><div className="flex gap-2"><select className="h-10 min-w-0 flex-1 rounded-xl border border-white/[0.07] bg-[#141417] px-3 font-normal" value={form.supplierId} onChange={event => { const supplier = suppliers.find(item => item.id === event.target.value); setForm(current => ({ ...current, supplierId: event.target.value, supplierName: supplier?.name || '' })); }}><option value="">اختر المورد</option>{suppliers.map(supplier => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select><Button type="button" variant="outline" className="h-10 shrink-0 border-orange-500/40 text-orange-300" onClick={() => setShowSupplierForm(current => !current)}><Plus className="ml-1 h-3.5 w-3.5" />مورد جديد</Button></div>{showSupplierForm && <div className="mt-2 space-y-2 rounded-xl border border-orange-500/40 bg-orange-500/15 p-3"><Input placeholder="اسم المورد" value={newSupplier.name} onChange={event => setNewSupplier(current => ({ ...current, name: event.target.value }))} /><div className="flex gap-2"><Input placeholder="رقم الهاتف (اختياري)" value={newSupplier.phone} onChange={event => setNewSupplier(current => ({ ...current, phone: event.target.value }))} /><Button type="button" disabled={saving} onClick={() => void saveSupplier()} className="shrink-0 bg-orange-500 text-white">حفظ المورد</Button></div></div>}</div>}
      <label className="space-y-1 text-sm font-bold text-slate-300 md:col-span-2 lg:col-span-3">ملاحظات المنتج<textarea className="min-h-20 w-full rounded-xl border border-white/[0.07] p-3 font-normal" placeholder="ملاحظات اختيارية" value={form.notes} onChange={event => setField('notes', event.target.value)} /></label>
    </div>{message?.type === 'error' && <div role="alert" className="mt-5 rounded-xl border border-rose-500/40 bg-rose-500/15 p-3 text-sm text-rose-300">{message.text}</div>}{canShowMargin && <div className={`mt-5 rounded-xl border p-4 text-sm ${profit < 0 ? 'border-rose-500/40 bg-rose-500/15 text-rose-300' : 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'}`}><span className="font-bold">الربح المتوقع {form.byWeight ? 'للكيلو' : 'للقطعة'}:</span> {formatMoney(profit)} <span className="mx-2">•</span><span className="font-bold">نسبة الهامش:</span> {margin.toFixed(1)}% {profit < 0 && <span className="mr-2 font-bold">⚠ سعر البيع أقل من التكلفة</span>}</div>}<div className="mt-5 flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => setShowProductForm(false)}>إلغاء</Button><Button type="submit" disabled={saving} className="bg-gradient-to-r from-orange-500 to-amber-500 text-white">{saving ? 'جارٍ الحفظ...' : editingProduct ? 'حفظ التعديل' : 'حفظ المنتج'}</Button></div></form>}
    {!loaded ? <p role="status" className="p-10 text-center text-slate-400">{message?.type === 'error' ? '' : 'جاري تحميل المنتجات...'}</p> : rows.length === 0 ? products.length ? <p className="p-10 text-center text-slate-400">لا توجد نتائج مطابقة.</p> : <EmptyState title="مخزونك فارغ حالياً" description={canWriteProduct ? `أضف أول منتج (مثلاً: ${profile.productExample}) لتبدأ بمتابعة الكميات والمبيعات.` : "لا توجد منتجات للعرض."} actionLabel={canWriteProduct ? "إضافة أول منتج" : undefined} onAction={canWriteProduct ? openCreate : undefined} /> : <div className="inventory-table-wrap max-w-full overflow-x-auto rounded-2xl border border-white/[0.07] bg-[#141417]"><Table><TableHeader><TableRow><TableHead className="px-6 py-4 text-right">اسم المنتج</TableHead>{canSeeSensitive && <TableHead className="px-6 py-4 text-right">التكلفة</TableHead>}<TableHead className="px-6 py-4 text-right">سعر البيع</TableHead>{canShowMargin && <TableHead className="px-6 py-4 text-right">الربح</TableHead>}<TableHead className="px-6 py-4 text-right">الكمية</TableHead><TableHead className="px-6 py-4 text-right">إجراءات</TableHead></TableRow></TableHeader><TableBody>{rows.slice(0, listed.count).map(row => <TableRow key={row.id}><TableCell className="px-6 py-4 font-bold"><div className="flex items-center gap-2">{row.image_path ? <img src={productImageUrl(row.image_path)} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-lg object-cover" /> : <Box className="h-4 w-4 text-blue-500" />}{row.name}</div><div className="mt-1 flex flex-wrap gap-1 text-[11px] font-normal text-slate-400">{canUseSuppliers && row.supplier_name && <span className="rounded-full bg-orange-500/15 px-2 py-0.5 text-orange-300">المورد: {row.supplier_name}</span>}{row.category && <span className="rounded-full bg-[#18181B] px-2 py-0.5">{row.category}</span>}{productBarcode(row) && <span dir="ltr" className="rounded-full bg-[#18181B] px-2 py-0.5 tabular-nums">{productBarcode(row)}</span>}<span className="rounded-full bg-[#18181B] px-2 py-0.5">{row.unit || unitName(row)} {!row.no_stock && ` · حد التنبيه ${Number(row.min_stock ?? 5)}`}</span></div>{row.notes && <p className="mt-1 max-w-xs truncate text-[11px] font-normal text-slate-500" title={row.notes}>{row.notes}</p>}{selectedWarehouse === 'all' && <div className="mt-1 flex flex-wrap gap-1">{row.stocks.filter(stock => stock.quantity > 0).map(stock => <span key={stock.warehouse_id} className="rounded-full bg-orange-500/15 px-2 py-0.5 text-[11px] text-orange-300">{warehouses.find(warehouse => warehouse.id === stock.warehouse_id)?.name}: {qtyLabel(stock.quantity, row.by_weight)}</span>)}</div>}</TableCell>{canSeeSensitive && <TableCell className="px-6 py-4">{formatMoney(Number(row.cost_price || 0))}</TableCell>}<TableCell className="px-6 py-4 text-emerald-500">{formatMoney(Number(row.sell_price || 0))}</TableCell>{canShowMargin && <TableCell className="px-6 py-4">{formatMoney((Number(row.sell_price || 0) - Number(row.cost_price || 0)))}</TableCell>}<TableCell className="px-6 py-4">{row.no_stock ? <span className="rounded bg-white/[0.06] px-2 py-1 text-xs font-bold text-slate-300">بدون كمية</span> : <div className="flex items-center gap-2">{selectedWarehouseId && <Button size="sm" variant="outline" className="h-6 w-6 p-0" aria-label={`إنقاص كمية ${row.name}`} disabled={saving || row.selectedQuantity <= 0} onClick={() => void changeQuantity(row, -1)}><Minus className="h-3 w-3" /></Button>}<span className={`rounded px-2 py-1 text-xs font-bold ${row.selectedQuantity === 0 ? 'bg-rose-500/15 text-rose-300' : row.selectedQuantity <= Number(row.min_stock ?? 5) ? 'bg-orange-500/15 text-orange-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{row.selectedQuantity === 0 ? 'نافد' : qtyLabel(row.selectedQuantity, row.by_weight)}</span>{selectedWarehouseId && <Button size="sm" variant="outline" className="h-6 w-6 p-0" aria-label={`زيادة كمية ${row.name}`} disabled={saving} onClick={() => void changeQuantity(row, 1)}><Plus className="h-3 w-3" /></Button>}</div>}</TableCell><TableCell className="px-6 py-4">{canManage && <>{canSeeSensitive && <Button variant="ghost" size="icon" aria-label="تعديل المنتج" onClick={() => openEdit(row)}><Pencil className="h-4 w-4" /></Button>}{canDelete && <Button variant="ghost" size="icon" aria-label="حذف المنتج" onClick={() => void removeProduct(row)}><Trash2 className="h-4 w-4 text-red-500" /></Button>}</>}</TableCell></TableRow>)}</TableBody></Table><ShowMore total={rows.length} {...listed} /></div>}
    {canManage && showWarehouseForm && <div role="dialog" aria-modal="true" aria-label={editingWarehouse ? 'تعديل المخزن' : 'إضافة مخزن جديد'} className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4"><Card className="w-full max-w-lg bg-[#141417]"><CardContent className="space-y-4 p-6"><div className="flex items-center justify-between"><h2 className="text-lg font-bold">{editingWarehouse ? 'تعديل المخزن' : 'إضافة مخزن جديد'}</h2><Button variant="ghost" size="icon" aria-label="إغلاق" onClick={() => setShowWarehouseForm(false)}><X className="h-4 w-4" /></Button></div><Input placeholder="اسم المخزن" value={warehouseForm.name} onChange={event => setWarehouseForm({ ...warehouseForm, name: event.target.value })} /><Input placeholder="الموقع / المنطقة" value={warehouseForm.location} onChange={event => setWarehouseForm({ ...warehouseForm, location: event.target.value })} /><textarea className="min-h-20 w-full rounded-xl border border-white/[0.07] p-3 text-sm" placeholder="ملاحظات" value={warehouseForm.notes} onChange={event => setWarehouseForm({ ...warehouseForm, notes: event.target.value })} /><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={warehouseForm.is_default} onChange={event => setWarehouseForm({ ...warehouseForm, is_default: event.target.checked })} />تعيين كمخزن افتراضي</label>{dialogError}<Button disabled={saving} onClick={() => void saveWarehouse()} className="w-full bg-orange-500 text-white">حفظ</Button></CardContent></Card></div>}
    {canManage && showTransfer && <div role="dialog" aria-modal="true" aria-label="تحويل بين المخازن" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4"><Card className="w-full max-w-lg bg-[#141417]"><CardContent className="space-y-4 p-6"><div className="flex items-center justify-between"><h2 className="text-lg font-bold">تحويل بين المخازن</h2><Button variant="ghost" size="icon" aria-label="إغلاق" onClick={() => setShowTransfer(false)}><X className="h-4 w-4" /></Button></div><select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-sm" aria-label="المنتج" value={transfer.productId} onChange={event => setTransfer({ ...transfer, productId: event.target.value })}><option value="">اختر المنتج</option>{counted.map(product => <option key={product.id} value={product.id}>{product.name}</option>)}</select><div className="grid grid-cols-2 gap-3"><select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-sm" aria-label="من مخزن" value={transfer.fromWarehouseId} onChange={event => setTransfer({ ...transfer, fromWarehouseId: event.target.value })}><option value="">من مخزن</option>{warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select><select className="h-10 w-full rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-sm" aria-label="إلى مخزن" value={transfer.toWarehouseId} onChange={event => setTransfer({ ...transfer, toWarehouseId: event.target.value })}><option value="">إلى مخزن</option>{warehouses.map(warehouse => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></div><Input inputMode="decimal" aria-label="الكمية" value={transfer.quantity} onChange={event => setTransfer({ ...transfer, quantity: event.target.value })} />{dialogError}<Button disabled={saving} onClick={() => void doTransfer()} className="w-full bg-orange-500 text-white">تنفيذ التحويل</Button></CardContent></Card></div>}
    {confirmDelete && <div role="dialog" aria-modal="true" aria-label="تأكيد حذف المخزن" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4"><Card className="w-full max-w-sm bg-[#141417]"><CardContent className="space-y-4 p-6"><h2 className="font-bold">تأكيد حذف المخزن</h2><p className="text-sm text-slate-400">سيتم رفض الحذف إذا كان المخزن يحتوي على كمية.</p>{dialogError}<div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setConfirmDelete(null)}>إلغاء</Button><Button className="bg-red-600 text-white" onClick={() => void deleteWarehouse(confirmDelete)}>حذف</Button></div></CardContent></Card></div>}
  </div>;
}
