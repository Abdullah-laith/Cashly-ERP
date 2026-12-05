'use client';

import { currencySymbol, useCurrencySubscription } from '@/lib/currency';
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { CalendarDays, ClipboardList, Minus, Plus, Printer, Search, Trash2, UserPlus, X } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { useOrganization } from '@/components/organization-provider';
import { printInvoicePDF, type InvoiceData } from '@/lib/print-invoice';
import { CheckCircle2 } from 'lucide-react';
import { shareInvoiceViaWhatsApp } from '@/lib/whatsapp-invoice';
import { logAuditEvent } from '@/lib/audit';
import { invalidateCache } from '@/src/lib/fast-cache';
import { normalizeCustomerPhone, normalizeCustomerText } from '@/lib/customer-normalization';

type Product = {
  id: string;
  name: string;
  sku?: string;
  code?: string;
  category?: string;
  sell_price?: number;
  wholesale_price?: number;
  quantity?: number;
  min_quantity?: number;
};
type WarehouseStock = { product_id: string; warehouse_id: string; quantity: number };
type Customer = { id: string; name: string; phone?: string; address?: string; governorate?: string; customer_type?: 'online' | 'in_store' | null; customer_channel?: 'online' | 'store' | null; balance?: number };
type CartLine = Product & { qty: number; price: number };

const money = (value: number) => `${value.toLocaleString('en-US')} ${currencySymbol()}`;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const newInvoiceNumber = () => `INV-${new Date().getTime().toString().slice(-8)}`;
const normalizeDigits = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
const numberValue = (value: string) => Number(normalizeDigits(value)) || 0;

export default function InvoicingPage() {
  useCurrencySubscription();
  const { organization, organizationId, can } = useOrganization();
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [warehouseStocks, setWarehouseStocks] = useState<WarehouseStock[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('الكل');
  const [customerQuery, setCustomerQuery] = useState('');
  const [selectedCustomer, setSelectedCustomer] = useState<Customer | null>(null);
  const [customer, setCustomer] = useState({ name: '', phone: '', address: '' });
  const [customerMenuOpen, setCustomerMenuOpen] = useState(false);
  const [customerFocused, setCustomerFocused] = useState(false);
  const [customerHighlight, setCustomerHighlight] = useState(0);
  const customerSearchRef = useRef<HTMLDivElement>(null);
  const [customerType, setCustomerType] = useState<'online' | 'in_store'>('in_store');
  const [postSaleInvoice, setPostSaleInvoice] = useState<InvoiceData | null>(null);
  const [showPostSaleModal, setShowPostSaleModal] = useState(false);
  const [invoiceDate, setInvoiceDate] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [treasuryId, setTreasuryId] = useState('');
  const [priceMode, setPriceMode] = useState<'retail' | 'wholesale'>('retail');
  const [discount, setDiscount] = useState('');
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>('amount');
  const [shipping, setShipping] = useState('');
  const [payment, setPayment] = useState<'cash' | 'credit'>('cash');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'qi_card' | 'zain_cash' | 'balance'>('cash');
  const [paymentCurrency, setPaymentCurrency] = useState<'IQD' | 'USD'>('IQD');
  const [received, setReceived] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [suspended, setSuspended] = useState<any[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [showSuspended, setShowSuspended] = useState(false);
  const [delivery, setDelivery] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const suspendedStorageKey = `cashly-suspended-invoices:${organization.id || 'default'}`;

  useEffect(() => {
    setInvoiceDate(today());
    setInvoiceNumber(newInvoiceNumber());
    try { setSuspended(JSON.parse(localStorage.getItem(suspendedStorageKey) || '[]')); } catch { setSuspended([]); }

    const load = async () => {
      let customersQuery = supabase.from('customers').select('id, name, phone, address, governorate, customer_type, customer_channel, balance').is('deleted_at', null).order('name');
      if (organizationId) customersQuery = customersQuery.eq('organization_id', organizationId);
      const [p, c, w, t, s] = await Promise.all([
        supabase.from('products').select('id, name, sku, code, category, sell_price, wholesale_price, quantity, min_quantity').is('deleted_at', null).order('name'),
        customersQuery,
        supabase.from('warehouses').select('id, name, is_default').order('name'),
        supabase.from('treasuries').select('id, name, currency').order('name'),
        supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity'),
      ]);
      setProducts(p.data || []);
      setCustomers(c.data || []);
      setWarehouses(w.data || []);
      setWarehouseStocks((s.data || []).map(stock => ({ ...stock, quantity: Number(stock.quantity || 0) })));
      setTreasuries(t.data || []);
      const defaultWarehouse = w.data?.find(warehouse => warehouse.is_default) || w.data?.[0];
      if (defaultWarehouse) setWarehouseId(defaultWarehouse.id);
      const defaultTreasury = t.data?.find(x => x.currency === organization.default_currency) || t.data?.find(x => x.currency === 'IQD') || t.data?.[0];
      if (defaultTreasury) setTreasuryId(defaultTreasury.id);
    };
    void load();
  }, [organizationId, suspendedStorageKey]);

  useEffect(() => {
    setCart([]);
  }, [warehouseId]);

  useEffect(() => {
    const handleOutsideCustomerSearch = (event: MouseEvent) => {
      if (!customerSearchRef.current?.contains(event.target as Node)) {
        setCustomerFocused(false);
        setCustomerMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideCustomerSearch);
    return () => document.removeEventListener('mousedown', handleOutsideCustomerSearch);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (event.key === 'F2') { event.preventDefault(); if (!typing) void saveInvoice(false); }
      else if (event.key === 'F4') { event.preventDefault(); const input = document.querySelector<HTMLInputElement>('input[placeholder*="امسح"]'); input?.focus(); input?.select(); }
      else if (event.key === 'F8') { event.preventDefault(); if (!typing) suspendInvoice(); }
      else if (event.key === 'Escape') { setShowPostSaleModal(false); setShowSuspended(false); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const availableQuantity = (product: Product) => warehouseStocks.find(stock => stock.product_id === product.id && stock.warehouse_id === warehouseId)?.quantity || 0;
  const categories = useMemo(() => ['الكل', ...Array.from(new Set(products.map(p => p.category).filter(Boolean))) as string[]], [products]);
  const normalizedCustomerQuery = normalizeCustomerText(customerQuery);
  const normalizedPhoneQuery = normalizeCustomerPhone(customerQuery);
  const customerQueryHasText = customerQuery.trim().length > 0;
  const visibleCustomers = customers.filter(c => {
    if (!customerQueryHasText) return false;
    return normalizeCustomerText(c.name).includes(normalizedCustomerQuery) || normalizeCustomerPhone(c.phone).includes(normalizedPhoneQuery);
  }).slice(0, 8);
  const visibleProducts = products.filter(p => {
    const matchesQuery = !query || `${p.name} ${p.sku || ''} ${p.code || ''}`.toLowerCase().includes(query.toLowerCase());
    return matchesQuery && (category === 'الكل' || p.category === category);
  });
  const subtotal = cart.reduce((sum, line) => sum + line.price * line.qty, 0);
  const discountNumber = numberValue(discount);
  const shippingNumber = delivery ? numberValue(shipping) : 0;
  const receivedNumber = numberValue(received);
  const selectedPaymentCurrency = organization.supports_usd_pricing ? paymentCurrency : (organization.default_currency === 'USD' ? 'USD' : 'IQD');
  const exchangeRate = Math.max(1, Number(organization.usd_exchange_rate) || 1500);
  const currencyMultiplier = selectedPaymentCurrency === organization.default_currency ? 1 : organization.default_currency === 'IQD' ? exchangeRate : 1 / exchangeRate;
  const receivedInBaseCurrency = receivedNumber * currencyMultiplier;
  const normalizedDiscount = discountMode === 'percent'
    ? Math.min(100, Math.max(0, discountNumber))
    : Math.min(subtotal, Math.max(0, discountNumber));
  const discountValue = discountMode === 'percent' ? subtotal * normalizedDiscount / 100 : normalizedDiscount;
  const total = Math.max(0, subtotal - discountValue + shippingNumber);
  const due = Math.max(0, total - receivedInBaseCurrency);
  const change = Math.max(0, receivedInBaseCurrency - total);

  const addProduct = (product: Product) => {
    const line = cart.find(item => item.id === product.id);
    const available = availableQuantity(product);
    if (available <= 0) { soundEngine.playError(); return toast.error('هذا المنتج نافد من المخزون'); }
    if (line && line.qty >= available) { soundEngine.playError(); return toast.error('لا يمكن تجاوز الكمية المتوفرة'); }
    const price = Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0);
    setCart(line ? cart.map(item => item.id === product.id ? { ...item, qty: item.qty + 1 } : item) : [...cart, { ...product, qty: 1, price }]);
    soundEngine.playAddCart();
  };
  const updateQty = (id: string, nextQty: number) => {
    const line = cart.find(item => item.id === id);
    if (!line) return;
    const available = availableQuantity(line);
    const requested = Math.max(1, Math.floor(Number.isFinite(nextQty) ? nextQty : 1));
    if (requested > available) {
      soundEngine.playError();
      toast.error(`الكمية المطلوبة غير متوفرة، المتبقي في المخزن: ${available}`);
      return;
    }
    setCart(cart.map(item => item.id === id ? { ...item, qty: requested } : item));
    soundEngine.playToggle();
  };
  const changeQty = (id: string, delta: number) => {
    const line = cart.find(item => item.id === id);
    if (line) updateQty(id, line.qty + delta);
  };
  const updatePrice = (id: string, value: string) => setCart(cart.map(line => line.id === id ? { ...line, price: Math.max(0, numberValue(value)) } : line));
  const commitQtyDraft = (id: string, value: string) => { updateQty(id, numberValue(value)); setQuantityDrafts(({ [id]: _removed, ...rest }) => rest); };
  const commitPriceDraft = (id: string, value: string) => { updatePrice(id, value); setPriceDrafts(({ [id]: _removed, ...rest }) => rest); };

  const chooseCustomer = (candidate: Customer) => {
    setSelectedCustomer(candidate);
    setCustomer({ name: candidate.name, phone: candidate.phone || '', address: candidate.governorate || candidate.address || '' });
    setCustomerType(candidate.customer_type === 'online' || candidate.customer_channel === 'online' ? 'online' : 'in_store');
    setCustomerQuery(candidate.name);
    setCustomerFocused(false);
    setCustomerMenuOpen(false);
    setCustomerHighlight(0);
  };

  const saveCustomer = async () => {
    if (saving) return;
    if (!customer.name.trim()) return toast.error('اكتب اسم الزبون أولاً');
    const normalizedPhone = normalizeCustomerPhone(customer.phone);
    const existing = customers.find(candidate =>
      (normalizedPhone && normalizeCustomerPhone(candidate.phone) === normalizedPhone) ||
      (!normalizedPhone && normalizeCustomerText(candidate.name) === normalizeCustomerText(customer.name))
    );
    if (existing) return chooseCustomer(existing);
    const { data: { user } } = await supabase.auth.getUser();
    const { data, error } = await supabase.from('customers').insert([{ ...customer, phone: normalizedPhone || null, customer_type: customerType, organization_id: organizationId, user_id: user?.id || null }]).select().single();
    if (error) return toast.error(`تعذر حفظ الزبون: ${error.message}`);
    soundEngine.playSave();
    setCustomers([...(customers || []), data]);
    setSelectedCustomer(data);
    setCustomerQuery(data.name);
    setCustomerFocused(false);
    setCustomerMenuOpen(false);
    setCustomerType(data.customer_type === 'online' || data.customer_channel === 'online' ? 'online' : 'in_store');
    toast.success('تم حفظ الزبون');
  };

  const saveInvoice = async (print = false) => {
    if (saving) return;
    if (!cart.length) { soundEngine.playError(); return toast.error('أضف مادة واحدة على الأقل'); }
    if (payment === 'credit' && !selectedCustomer && !customer.name.trim()) return toast.error('اختر زبوناً للفاتورة الآجلة');
    setSaving(true);
    try {
      const normalizedPhone = normalizeCustomerPhone(customer.phone);
      if (!selectedCustomer && customer.name.trim()) {
        const existing = customers.find(candidate => (normalizedPhone && normalizeCustomerPhone(candidate.phone) === normalizedPhone) || normalizeCustomerText(candidate.name) === normalizeCustomerText(customer.name));
        if (existing) chooseCustomer(existing);
      }
      // Only an explicitly selected suggestion reuses a customer. A typed name/phone
      // that was not selected is intentionally treated as a new customer by the RPC.
      const matchingCustomer = selectedCustomer || customers.find(candidate => (normalizedPhone && normalizeCustomerPhone(candidate.phone) === normalizedPhone) || normalizeCustomerText(candidate.name) === normalizeCustomerText(customer.name)) || null;
      const payload: any = {
        invoice_number: invoiceNumber, customer_id: matchingCustomer?.id || null,
        customer_name: matchingCustomer?.name || customer.name || 'عميل نقدي', customer_phone: matchingCustomer?.phone || normalizedPhone || null,
        total_amount: total, payment_type: payment, payment_currency: selectedPaymentCurrency, exchange_rate: selectedPaymentCurrency === organization.default_currency ? 1 : exchangeRate, remaining_debt: payment === 'cash' ? 0 : due,
        received_amount: payment === 'cash' ? total : receivedInBaseCurrency,
        created_at: (() => {
          const selected = invoiceDate ? new Date(`${invoiceDate}T00:00:00+03:00`) : new Date();
          const current = new Date();
          if (invoiceDate === today()) selected.setHours(current.getHours(), current.getMinutes(), current.getSeconds(), current.getMilliseconds());
          return selected.toISOString();
        })(),
        notes,
        address: customer.address || null,
        warehouse_id: warehouseId,
        treasury_id: treasuryId || null,
        items: cart.map(line => ({ product_id: line.id, quantity: line.qty, price: line.price })),
      };
      payload.customer_type = customerType;
      payload.organization_id = organizationId;
      payload.subtotal_amount = subtotal;
      payload.discount_amount = discountValue;
      payload.discount_mode = discountMode;
      payload.shipping_amount = shippingNumber;
      if (!warehouseId) throw new Error('اختر المخزن قبل إتمام البيع');
      const { data: invoice, error } = await supabase.rpc('create_sale_atomic', { p_payload: payload });
      if (error) {
        console.error('Failed to create sale invoice:', error.message);
        throw error;
      }
      if (!invoice || typeof invoice !== 'object' || !('id' in invoice) || !(invoice as { id?: unknown }).id) {
        console.error('Sale RPC returned no persisted invoice identifier:', invoice);
        throw new Error('لم تُرجع قاعدة البيانات رقم الفاتورة المحفوظة؛ لم يتم تأكيد البيع');
      }
      const invoiceForPrint: InvoiceData = {
        invoiceNumber: String((invoice as { invoice_number?: string }).invoice_number || invoiceNumber),
        createdAt: payload.created_at,
        customerName: payload.customer_name,
        customerPhone: payload.customer_phone,
        customerAddress: customer.address || undefined,
        customerType,
        paymentType: payment,
        lines: cart.map(line => ({ name: line.name, qty: line.qty, price: line.price })),
        subtotal,
        discount: discountMode === 'percent' ? normalizedDiscount : discountValue,
        discountMode,
        shipping: shippingNumber,
        total,
        currency: organization.default_currency,
      };
      soundEngine.playSaleSuccess();
      void logAuditEvent({ action: 'create_sale', entityType: 'invoice', entityId: String((invoice as { id: string }).id), details: { invoice_number: invoiceNumber, customer: payload.customer_name, total: total, items: cart.length } });
      invalidateCache('customers');
      invalidateCache('products');
      invalidateCache('sales');
      invalidateCache('dashboard');
      toast.success('تم حفظ البيع وتحديث المخزون');
      setPostSaleInvoice(invoiceForPrint);
      if (print) {
        setShowPostSaleModal(false);
        soundEngine.playPrint();
        void printInvoicePDF(invoiceForPrint, organization);
      } else {
        setShowPostSaleModal(true);
      }
      setCart([]); setReceived(''); setDiscount(''); setShipping(''); setNotes(''); setShowNotes(false); setDelivery(false);
    } catch (error: any) {
      soundEngine.playError();
      const message = error?.code === 'PGRST202'
        ? 'قاعدة البيانات لا تحتوي الدالة الذرية لحفظ البيع. طبّق supabase/atomic_transactions.sql ثم أعد المحاولة.'
        : `فشل حفظ الفاتورة: ${error?.message || 'خطأ غير معروف'}`;
      toast.error(message);
    } finally { setSaving(false); }
  };

  const suspendInvoice = () => {
    if (!cart.length) return toast.error('السلة فارغة');
    const next = [...suspended, { id: `${invoiceNumber}-${Date.now()}`, invoiceNumber, cart, customer, selectedCustomer, customerType, payment, discount, discountMode, shipping, received, notes, warehouseId, treasuryId, priceMode, delivery, total, savedAt: new Date().toISOString() }];
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next));
    setSuspended(next); setCart([]); setShowSuspended(false); toast.success('تم تعليق الفاتورة');
  };

  const resumeInvoice = (item: any) => {
    setInvoiceNumber(item.invoiceNumber || newInvoiceNumber());
    setCart(item.cart || []); setCustomer(item.customer || { name: '', phone: '', address: '' });
    setSelectedCustomer(item.selectedCustomer || null); setCustomerType(item.customerType || 'in_store');
    setPayment(item.payment || 'cash'); setDiscount(item.discount || ''); setDiscountMode(item.discountMode || 'amount');
    setShipping(item.shipping || ''); setReceived(item.received || ''); setNotes(item.notes || '');
    if (item.warehouseId) setWarehouseId(item.warehouseId);
    if (item.treasuryId) setTreasuryId(item.treasuryId);
    if (item.priceMode) setPriceMode(item.priceMode);
    setDelivery(item.delivery ?? !!Number(item.shipping || 0)); setShowNotes(!!item.notes);
    const next = suspended.filter(entry => entry.id !== item.id);
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next)); setSuspended(next); setShowSuspended(false);
    toast.success('تم استئناف الفاتورة');
  };

  const deleteSuspended = (id: string) => {
    const next = suspended.filter(item => item.id !== id);
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next)); setSuspended(next);
  };

  return (
    <div className="min-h-full p-4 lg:p-6 text-slate-100 print:bg-[#111C2E] print:text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 print:hidden">
        <div><p className="text-sm text-slate-400">المبيعات / نقطة البيع</p><h1 className="text-2xl font-bold">نقطة البيع (POS)</h1></div>
        <div className="flex items-center gap-2 text-sm"><span className="text-slate-400">الفاتورة</span><b>{invoiceNumber}</b><CalendarDays className="w-4" /><input type="date" value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} className="bg-[#111C2E] border border-[#263752] rounded-lg px-2 py-2" /></div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_430px] gap-5 items-start" dir="rtl">
        <section className="space-y-4">
          <div className="bg-[#111C2E] border border-[#263752] rounded-2xl p-4 space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs text-slate-400">المخزن<select value={warehouseId} onChange={e => setWarehouseId(e.target.value)} className="mt-1 w-full bg-[#111C2E] border border-[#263752] rounded-lg px-3 py-2 text-sm"><option value="">اختر المخزن</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
              {treasuries.length > 1 && <label className="text-xs text-slate-400">القاصة / الخزينة<select value={treasuryId} onChange={e => setTreasuryId(e.target.value)} className="mt-1 w-full bg-[#111C2E] border border-[#263752] rounded-lg px-3 py-2 text-sm">{treasuries.map(t => <option key={t.id} value={t.id}>{t.name}{t.currency ? ` (${t.currency})` : ''}</option>)}</select></label>}
              <div className="text-xs text-slate-400">نوع السعر<div className="mt-1 flex bg-[#111C2E] border border-[#263752] rounded-lg p-1"><button onClick={() => setPriceMode('retail')} className={`flex-1 py-1 rounded ${priceMode === 'retail' ? 'bg-[#FF685B] text-white' : ''}`}>مفرد</button><button onClick={() => setPriceMode('wholesale')} className={`flex-1 py-1 rounded ${priceMode === 'wholesale' ? 'bg-[#FF685B] text-white' : ''}`}>جملة</button></div></div>
            </div>
            <div className="relative"><Search className="absolute right-3 top-3 w-4 text-slate-400" /><Input autoFocus value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && visibleProducts[0]) { addProduct(visibleProducts[0]); setQuery(''); } }} placeholder="ابحث بالاسم أو SKU أو امسح الباركود ثم Enter" className="pr-10 bg-[#111C2E] border-[#263752]" /></div>
            <div className="flex gap-2 overflow-x-auto pb-1">{categories.map(c => <button key={c} onClick={() => setCategory(c)} className={`px-3 py-1.5 rounded-full text-xs whitespace-nowrap border ${category === c ? 'bg-[#FF685B] border-[#FF685B]' : 'border-[#263752] text-slate-400'}`}>{c}</button>)}</div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
            {visibleProducts.map(product => { const qty = availableQuantity(product); const out = qty <= 0; const low = !out && qty <= 5; return <button key={product.id} disabled={out} onClick={() => addProduct(product)} className={`group relative text-right bg-[#111C2E] border rounded-xl p-4 transition ${out ? 'border-rose-500/40 opacity-60 cursor-not-allowed' : 'border-[#263752] hover:border-[#FF685B] hover:bg-[#18263D] hover:-translate-y-0.5 hover:shadow-lg hover:shadow-[#FF685B]/10'}`}>{!out && <span className="absolute left-3 top-3 flex h-6 w-6 items-center justify-center rounded-full bg-[#FF685B]/15 text-[#FF685B] opacity-60 transition group-hover:opacity-100 group-hover:bg-[#FF685B] group-hover:text-white"><Plus className="w-4" /></span>}<div className="font-bold text-slate-100 truncate pl-8">{product.name}</div><div className="text-[#FF685B] text-lg font-extrabold mt-2">{money(Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0))}</div><span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${out ? 'bg-rose-500/15 text-rose-300' : low ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{out ? 'نافد' : `المتوفر: ${qty}`}</span></button>; })}
          </div>
        </section>

        <aside className="bg-[#111C2E] border border-[#263752] rounded-2xl p-3 flex flex-col gap-2 overflow-hidden xl:sticky xl:top-4 xl:h-[calc(100vh-4rem)]">
          <div className="flex items-center justify-between gap-2"><h2 className="font-bold text-lg">الفاتورة</h2><button type="button" onClick={() => setShowSuspended(true)} className="rounded-lg bg-orange-500 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-orange-600">الفواتير المعلقة ({suspended.length})</button><span className="text-xs text-slate-400">{cart.length} مواد</span></div>
          <div ref={customerSearchRef} className="relative z-30 shrink-0 space-y-2">
            {selectedCustomer ? <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 p-2 text-sm"><div className="min-w-0"><p className="truncate font-bold text-emerald-200">{selectedCustomer.name}</p><p className="text-xs text-slate-400">{selectedCustomer.phone || 'بدون هاتف'}{Number(selectedCustomer.balance || 0) > 0 && <span className="mr-2 rounded-full bg-rose-500/15 px-2 py-0.5 font-bold text-rose-300">دين: {money(Number(selectedCustomer.balance))}</span>}</p></div><button type="button" aria-label="تغيير العميل" onClick={() => { setSelectedCustomer(null); setCustomerQuery(''); setCustomer({ name: '', phone: '', address: '' }); }} className="rounded p-1 text-emerald-300 hover:bg-emerald-500/20"><X className="w-4" /></button></div> : <><Search className="pointer-events-none absolute right-3 top-3 w-4 text-slate-400" /><Input value={customerQuery} onFocus={() => { setCustomerFocused(true); setCustomerMenuOpen(true); }} onChange={e => { const value = e.target.value; setCustomerQuery(value); setCustomer({ ...customer, name: value }); setSelectedCustomer(null); setCustomerFocused(true); setCustomerMenuOpen(true); setCustomerHighlight(0); }} onKeyDown={event => { if (event.key === 'Escape') { setCustomerFocused(false); setCustomerMenuOpen(false); return; } if (!customerMenuOpen) return; if (event.key === 'ArrowDown') { event.preventDefault(); setCustomerHighlight(index => Math.min(index + 1, Math.max(visibleCustomers.length - 1, 0))); } else if (event.key === 'ArrowUp') { event.preventDefault(); setCustomerHighlight(index => Math.max(index - 1, 0)); } else if (event.key === 'Enter' && visibleCustomers[customerHighlight]) { event.preventDefault(); chooseCustomer(visibleCustomers[customerHighlight]); } }} placeholder="عميل نقدي (عابر) — اكتب الاسم أو الهاتف للبحث" className="pr-10 bg-[#111C2E] border-[#263752]" />{customerFocused && customerMenuOpen && <div className="absolute inset-x-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-xl border border-[#263752] bg-[#111C2E] shadow-xl"><button type="button" onMouseDown={event => event.preventDefault()} onClick={() => { setCustomerQuery(''); setCustomer({ name: '', phone: '', address: '' }); setCustomerFocused(false); setCustomerMenuOpen(false); }} className="block w-full border-b border-[#263752] px-3 py-2.5 text-right text-sm text-slate-300 hover:bg-[#18263D]">عميل نقدي (عابر)</button>{visibleCustomers.map((c, index) => <button type="button" key={c.id} onMouseDown={event => event.preventDefault()} onClick={() => chooseCustomer(c)} className={`block w-full border-b border-[#263752] px-3 py-2.5 text-right text-sm ${index === customerHighlight ? 'bg-emerald-500/15' : 'hover:bg-[#18263D]'}`}><span className="flex items-center justify-between gap-2"><strong>{c.name}</strong>{Number(c.balance || 0) > 0 && <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-xs font-bold text-rose-300">دين: {money(Number(c.balance))}</span>}</span><span className="mt-1 block text-xs text-slate-400">{c.phone || 'بدون هاتف'}</span></button>)}{customerQueryHasText && !customers.some(c => normalizeCustomerText(c.name) === normalizedCustomerQuery) && <button type="button" onMouseDown={event => event.preventDefault()} className="flex w-full items-center gap-2 px-3 py-2.5 text-right text-sm text-orange-300 hover:bg-orange-500/15" onClick={() => void saveCustomer()}><UserPlus className="w-4" /> + استخدام "{customerQuery.trim()}" كعميل جديد</button>}</div>}</>}
          </div>
          <div className="shrink-0 space-y-2"><div className="grid grid-cols-2 gap-2"><Input placeholder="رقم الهاتف" value={customer.phone} onChange={e => { const value = e.target.value; const match = customers.find(candidate => normalizeCustomerPhone(candidate.phone) === normalizeCustomerPhone(value) && normalizeCustomerPhone(value).length > 0); setCustomer({ ...customer, phone: value }); if (match && !selectedCustomer) chooseCustomer(match); }} className="h-9 w-full bg-[#111C2E] border-[#263752]" /><Input placeholder="العنوان / المنطقة" value={customer.address} onChange={e => setCustomer({ ...customer, address: e.target.value })} className="h-9 w-full bg-[#111C2E] border-[#263752]" /></div><div className="flex items-center gap-2 text-xs"><div className="grid flex-1 grid-cols-2 gap-1 rounded-lg border border-[#263752] bg-[#111C2E] p-1">{([['in_store', 'داخل المحل'], ['online', 'أونلاين']] as const).map(([key, label]) => <button key={key} type="button" onClick={() => setCustomerType(key)} className={`rounded py-1.5 ${customerType === key ? 'bg-orange-500 text-white' : 'text-slate-400'}`}>{label}</button>)}</div><button type="button" aria-pressed={delivery} onClick={() => setDelivery(d => !d)} className={`rounded-full border px-4 py-2 font-bold ${delivery ? 'border-orange-500 bg-orange-500 text-white' : 'border-[#263752] text-slate-400'}`}>توصيل</button></div></div>
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 border-y border-[#263752] py-2">{cart.length === 0 && <div className="text-center text-sm text-slate-400 py-8">السلة فارغة</div>}{cart.map(line => <div key={line.id} className="rounded-lg border border-[#263752] bg-[#0D1626] p-2 space-y-2"><div className="flex items-center justify-between gap-2 text-sm font-bold"><span className="truncate">{line.name}</span><button type="button" aria-label="حذف" data-sound="custom" onClick={() => { soundEngine.playDelete(); setCart(cart.filter(x => x.id !== line.id)); }} className="shrink-0 rounded p-1 hover:bg-rose-500/15"><Trash2 className="w-4 text-red-400" /></button></div><div className="flex items-center justify-between gap-2"><Input type="text" inputMode="decimal" placeholder="0" value={priceDrafts[line.id] ?? String(line.price)} onChange={e => setPriceDrafts({ ...priceDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitPriceDraft(line.id, e.target.value)} className="h-7 w-20 bg-[#111C2E] border-[#263752] text-xs" /><div className="flex items-center gap-1"><button type="button" data-sound="custom" onClick={() => { soundEngine.playDelete(); changeQty(line.id, -1); }} className="p-1 bg-[#18263D] rounded"><Minus className="w-3" /></button><Input type="text" inputMode="decimal" value={quantityDrafts[line.id] ?? String(line.qty)} onChange={e => setQuantityDrafts({ ...quantityDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitQtyDraft(line.id, e.target.value)} className="h-7 w-12 bg-[#111C2E] border-[#263752] px-1 text-center text-xs" /><button type="button" data-sound="custom" onClick={() => { soundEngine.playAddCart(); changeQty(line.id, 1); }} className="p-1 bg-[#18263D] rounded"><Plus className="w-3" /></button></div><span className="min-w-20 text-left text-sm font-extrabold text-emerald-400">{money(line.price * line.qty)}</span></div></div>)}</div>
          <div className="shrink-0 space-y-2 text-sm"><div className="grid grid-cols-2 gap-2 text-xs">{([['cash', 'نقدي / مدفوع'], ['credit', 'آجل / دين']] as const).map(([key, label]) => <button type="button" key={key} onClick={() => setPayment(key)} className={`py-1.5 rounded border ${payment === key ? 'border-orange-500 bg-orange-500 text-white' : 'border-[#263752] text-slate-400'}`}>{label}</button>)}</div>
          <div className="grid grid-cols-4 gap-1.5 text-xs">{([['cash', 'كاش'], ['qi_card', 'كي كارد'], ['zain_cash', 'زين كاش'], ['balance', 'رصيد']] as const).map(([key, label]) => <button type="button" key={key} onClick={() => setPaymentMethod(key)} className={`py-1.5 rounded border ${paymentMethod === key ? 'border-orange-500 bg-orange-500 text-white' : 'border-[#263752] text-slate-400'}`}>{label}</button>)}</div>
          {organization.supports_usd_pricing && <div className="grid grid-cols-2 gap-2 text-xs">{([['IQD', 'دينار عراقي'], ['USD', 'دولار أمريكي']] as const).map(([code, label]) => <button type="button" key={code} onClick={() => setPaymentCurrency(code)} className={`rounded border py-1.5 ${selectedPaymentCurrency === code ? 'border-blue-600 bg-blue-600 text-white' : 'border-[#263752] text-slate-300'}`}>{label}</button>)}</div>}
          <div className="flex items-center justify-between gap-2"><span className="text-slate-400">المجموع الفرعي</span><b>{money(subtotal)}</b></div>
          {(can('apply_discounts') || delivery) && <div className="flex items-center gap-2">{can('apply_discounts') && <><span className="text-slate-400">الخصم</span><div className="flex rounded border border-[#263752] p-0.5"><button type="button" onClick={() => setDiscountMode('amount')} className={`px-2 py-0.5 text-xs rounded ${discountMode === 'amount' ? 'bg-orange-500 text-white' : ''}`}>{currencySymbol()}</button><button type="button" onClick={() => setDiscountMode('percent')} className={`px-2 py-0.5 text-xs rounded ${discountMode === 'percent' ? 'bg-orange-500 text-white' : ''}`}>%</button></div><CurrencyInput placeholder="0" value={discount} onValueChange={setDiscount} className="h-8 min-w-0 flex-1 bg-[#111C2E] border-[#263752]" /></>}{delivery && <><span className="text-slate-400">التوصيل</span><CurrencyInput placeholder="0" value={shipping} onValueChange={setShipping} className="h-8 w-24 bg-[#111C2E] border-[#263752]" /></>}</div>}
          <div className="flex items-center justify-between border-t border-[#263752] pt-2 font-bold"><span>الإجمالي</span><span className="text-2xl text-emerald-400">{money(total)}</span></div>
          {payment !== 'cash' && <div className="flex items-center gap-2"><span className="shrink-0 text-xs">المدفوع ({selectedPaymentCurrency === 'USD' ? '$' : 'د.ع'})</span><CurrencyInput placeholder="0" value={received} onValueChange={setReceived} className="h-8 min-w-0 flex-1 bg-[#111C2E] border-[#263752]" /><button type="button" onClick={() => setReceived(String(Math.round(total / currencyMultiplier * 100) / 100))} className="shrink-0 rounded border border-orange-500/40 px-2 py-1 text-xs text-orange-300 hover:bg-orange-500/15">كامل</button></div>}
          {payment !== 'cash' && <div className="text-xs text-amber-400">{due > 0 ? `المتبقي دين: ${money(due)}` : `الباقي للزبون: ${money(change)}`}</div>}
          {showNotes || notes ? <textarea autoFocus={!notes} value={notes} onChange={e => setNotes(e.target.value)} placeholder="ملاحظات الفاتورة" className="w-full h-12 bg-[#111C2E] border-[#263752] border rounded-lg p-2 text-sm resize-none" /> : <button type="button" onClick={() => setShowNotes(true)} className="text-xs text-orange-300 hover:underline">+ ملاحظة</button>}
          <div className="flex gap-2 print:hidden"><button type="button" disabled={saving} onClick={() => saveInvoice(false)} className="flex-[2] rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2.5 font-bold disabled:opacity-50">{saving ? 'جار الحفظ...' : 'إتمام البيع'}</button><button type="button" disabled={saving} onClick={() => saveInvoice(true)} className="flex-1 rounded-lg border border-[#263752] py-2 text-xs flex items-center justify-center gap-1 disabled:opacity-50"><Printer className="w-4" /> حفظ وطباعة</button><button type="button" onClick={suspendInvoice} className="flex-1 rounded-lg border border-[#263752] py-2 text-xs flex items-center justify-center gap-1"><ClipboardList className="w-4" /> تعليق</button></div></div>
          {showPostSaleModal && postSaleInvoice && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 print:hidden"><div className="w-full max-w-md rounded-2xl bg-[#111C2E] p-6 text-center shadow-2xl" dir="rtl"><CheckCircle2 className="mx-auto mb-3 h-14 w-14 text-emerald-500" /><h2 className="text-xl font-bold">تم إتمام البيع وحفظ الفاتورة بنجاح</h2><p className="mt-2 text-sm text-slate-400">رقم الفاتورة: <strong>{postSaleInvoice.invoiceNumber}</strong></p><p className="text-lg font-bold text-orange-300">{money(postSaleInvoice.total)}</p><p className="mt-4 font-semibold">هل تريد طباعة الفاتورة؟</p><div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2"><button type="button" data-sound="custom" onClick={() => { setShowPostSaleModal(false); soundEngine.playPrint(); if (postSaleInvoice) void printInvoicePDF(postSaleInvoice, organization); }} className="rounded-lg bg-orange-500 px-4 py-3 font-bold text-white">نعم، طباعة الفاتورة (PDF)</button><button type="button" data-sound="custom" onClick={() => { soundEngine.playPrint(); if (postSaleInvoice) shareInvoiceViaWhatsApp(postSaleInvoice, organization); }} className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 font-bold text-emerald-300 hover:bg-emerald-500/15">إرسال واتساب</button><button type="button" onClick={() => { setShowPostSaleModal(false); setPostSaleInvoice(null); }} className="rounded-lg border border-[#263752] px-4 py-3 font-bold text-slate-300">لا، بيع جديد</button></div></div></div>}
          {showSuspended && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 print:hidden" onClick={() => setShowSuspended(false)}><div className="w-full max-w-2xl rounded-2xl bg-[#111C2E] p-5 shadow-2xl" dir="rtl" onClick={event => event.stopPropagation()}><div className="flex items-center justify-between"><h2 className="text-xl font-bold">الفواتير المعلقة ({suspended.length})</h2><button type="button" onClick={() => setShowSuspended(false)}><X className="w-5" /></button></div>{suspended.length === 0 ? <p className="py-10 text-center text-slate-400">لا توجد فواتير معلقة</p> : <div className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto">{suspended.map(item => <div key={item.id} className="rounded-xl border border-[#263752] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-bold">{item.customer?.name || 'عميل نقدي'} · {item.invoiceNumber}</p><p className="text-xs text-slate-400">{item.cart?.length || 0} مواد · {money(Number(item.total || 0))} · {new Date(item.savedAt).toLocaleString('en-US')}</p></div><div className="flex gap-2"><button type="button" onClick={() => resumeInvoice(item)} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white">استئناف الفاتورة</button><button type="button" onClick={() => deleteSuspended(item.id)} className="rounded-lg border border-rose-500/40 px-3 py-2 text-xs font-bold text-rose-300">حذف</button></div></div></div>)}</div>}</div></div>}
        </aside>
      </div>
      <div className="mt-4 hidden items-center justify-center rounded-xl border border-[#263752] bg-[#111C2E] px-4 py-2 text-xs text-slate-400 lg:flex">F2 إتمام البيع • F4 البحث/الباركود • F8 تعليق • Esc إغلاق</div>
    </div>
  );
}
