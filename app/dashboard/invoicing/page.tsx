'use client';

import { friendlyError } from '@/lib/friendly-error';
import { CURRENCIES, currencyDecimals, currencySymbol, formatMoney, rateLabel, strongWeak, unitsPer, useCurrencySubscription } from '@/lib/currency';
import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { CalendarDays, ClipboardList, Minus, Plus, Printer, ScanBarcode, Search, Trash2, UserPlus, X } from 'lucide-react';
import { soundEngine } from '@/lib/sound-engine';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { useOrganization } from '@/components/organization-provider';
import { printInvoicePDF, type InvoiceData } from '@/lib/print-invoice';
import { CheckCircle2 } from 'lucide-react';
import { shareInvoiceViaWhatsApp } from '@/lib/whatsapp-invoice';
import { logAuditEvent } from '@/lib/audit';
import { invalidateCache } from '@/src/lib/fast-cache';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { findOrCreateCustomer } from '@/lib/customers';
import { CustomerPicker, type CustomerDraft } from '@/components/invoices/CustomerPicker';
import { businessProfile } from '@/lib/business-profiles';
import { productImageUrl } from '@/lib/product-image';
import { useBarcodeScanner } from '@/lib/barcode-scanner';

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
  image_path?: string | null;
};
type WarehouseStock = { product_id: string; warehouse_id: string; quantity: number };
type Customer = { id: string; name: string; phone?: string | null; address?: string | null; governorate?: string | null; customer_type?: 'online' | 'in_store' | null; customer_channel?: 'online' | 'store' | null; balance?: number | null };
type CartLine = Product & { qty: number; price: number };

const money = (value: number) => formatMoney(value);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const newInvoiceNumber = () => `INV-${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
const normalizeDigits = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
const numberValue = (value: string) => Number(normalizeDigits(value)) || 0;

export default function InvoicingPage() {
  useCurrencySubscription();
  const { organization, organizationId, can, refreshOrganization } = useOrganization();
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [warehouseStocks, setWarehouseStocks] = useState<WarehouseStock[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('الكل');
  const [customer, setCustomer] = useState<CustomerDraft>({ name: '', phone: '', address: '' });
  const phoneInputRef = useRef<HTMLInputElement>(null);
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
  const [paymentCurrency, setPaymentCurrency] = useState('');
  const [rateDraft, setRateDraft] = useState('');
  const [received, setReceived] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [suspended, setSuspended] = useState<any[]>([]);
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [priceDrafts, setPriceDrafts] = useState<Record<string, string>>({});
  const [showSuspended, setShowSuspended] = useState(false);
  const [delivery, setDelivery] = useState(false);
  const [showNotes, setShowNotes] = useState(false);
  const visualCatalog = businessProfile(organization.business_category).visual;
  const suspendedStorageKey = `cashly-suspended-invoices:${organization.id || 'default'}`;

  useEffect(() => {
    setInvoiceDate(today());
    setInvoiceNumber(newInvoiceNumber());
    try { setSuspended(JSON.parse(localStorage.getItem(suspendedStorageKey) || '[]')); } catch { setSuspended([]); }

    const load = async () => {
      let customersQuery = supabase.from('customers').select('id, name, phone, address, governorate, customer_type, customer_channel, balance').is('deleted_at', null).order('name');
      if (organizationId) customersQuery = customersQuery.eq('organization_id', organizationId);
      const [p, c, w, t, s] = await Promise.all([
        supabase.from('products').select('id, name, sku, code, category, sell_price, wholesale_price, quantity, min_quantity, image_path').is('deleted_at', null).order('name'),
        customersQuery,
        supabase.from('warehouses').select('id, name, is_default').order('name'),
        supabase.from('treasuries').select('id, name, currency, is_default').order('name'),
        supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity'),
      ]);
      setProducts(p.data || []);
      setCustomers(c.data || []);
      setWarehouses(w.data || []);
      setWarehouseStocks((s.data || []).map(stock => ({ ...stock, quantity: Number(stock.quantity || 0) })));
      setTreasuries(t.data || []);
      const defaultWarehouse = w.data?.find(warehouse => warehouse.is_default) || w.data?.[0];
      if (defaultWarehouse) setWarehouseId(defaultWarehouse.id);
      const defaultTreasury = t.data?.find(x => x.is_default) || t.data?.find(x => x.currency === organization.default_currency) || t.data?.find(x => x.currency === 'IQD') || t.data?.[0];
      if (defaultTreasury) setTreasuryId(defaultTreasury.id);
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- default_currency only picks the initial treasury; re-running would refetch and reset the cashier's choice
  }, [organizationId, suspendedStorageKey]);

  useEffect(() => {
    setCart([]);
  }, [warehouseId]);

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
  const visibleProducts = products.filter(p => {
    const matchesQuery = !query || `${p.name} ${p.sku || ''} ${p.code || ''}`.toLowerCase().includes(query.toLowerCase());
    return matchesQuery && (category === 'الكل' || p.category === category);
  });
  const subtotal = cart.reduce((sum, line) => sum + line.price * line.qty, 0);
  const discountNumber = numberValue(discount);
  const shippingNumber = delivery ? numberValue(shipping) : 0;
  const receivedNumber = numberValue(received);
  const baseCurrency = organization.default_currency || 'IQD';
  const savedRate = Number(organization.exchange_rate) || 0;
  const exchangeRate = numberValue(rateDraft) || savedRate;
  const secondCurrency = organization.secondary_currency && savedRate > 0 ? organization.secondary_currency : '';
  const [strongCurrency, weakCurrency] = secondCurrency ? strongWeak(baseCurrency, secondCurrency) : ['', ''];
  // Rates move daily: whatever the cashier types becomes the store's rate for every device.
  const commitRate = async () => {
    const next = numberValue(rateDraft);
    if (!rateDraft || next === savedRate) return setRateDraft('');
    if (!(next > 0)) { setRateDraft(''); return toast.error('سعر صرف غير صالح'); }
    const { error } = await supabase.rpc('set_exchange_rate', { p_rate: next });
    if (error) return toast.error(`تعذر حفظ سعر الصرف: ${friendlyError(error)}`);
    toast.success(`سعر الصرف اليوم: ${rateLabel(baseCurrency, secondCurrency, next)}`);
    await refreshOrganization(); setRateDraft('');
  };
  const selectedPaymentCurrency = secondCurrency && paymentCurrency === secondCurrency ? secondCurrency : baseCurrency;
  const paysInSecond = selectedPaymentCurrency !== baseCurrency;
  // base units per 1 unit of the currency the customer pays in
  const currencyMultiplier = unitsPer(baseCurrency, selectedPaymentCurrency, exchangeRate || 1);
  const inPaymentCurrency = (value: number) => { const factor = 10 ** currencyDecimals(selectedPaymentCurrency); return Math.round(value / currencyMultiplier * factor) / factor; };
  const receivedInBaseCurrency = receivedNumber * currencyMultiplier;
  const normalizedDiscount = discountMode === 'percent'
    ? Math.min(100, Math.max(0, discountNumber))
    : Math.min(subtotal, Math.max(0, discountNumber));
  const discountValue = discountMode === 'percent' ? subtotal * normalizedDiscount / 100 : normalizedDiscount;
  const total = Math.max(0, subtotal - discountValue + shippingNumber);
  const due = Math.max(0, total - receivedInBaseCurrency);
  const change = Math.max(0, receivedInBaseCurrency - total);
  // the smallest coin of the paying currency, so 66.67 $ counts as a full 100,000 د.ع
  const tolerance = currencyMultiplier * 10 ** -currencyDecimals(selectedPaymentCurrency);

  const addProduct = (product: Product) => {
    const line = cart.find(item => item.id === product.id);
    const available = availableQuantity(product);
    if (available <= 0) { soundEngine.playError(); return toast.error('هذا المنتج نافد من المخزون'); }
    if (line && line.qty >= available) { soundEngine.playError(); return toast.error('لا يمكن تجاوز الكمية المتوفرة'); }
    const price = Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0);
    setCart(line ? cart.map(item => item.id === product.id ? { ...item, qty: item.qty + 1 } : item) : [...cart, { ...product, qty: 1, price }]);
    soundEngine.playAddCart();
  };
  // Exact barcode match only: a partial match could ring up the wrong product.
  const findByBarcode = (raw: string) => { const code = normalizeDigits(raw).trim().toLowerCase(); return code ? products.find(p => [p.sku, p.code].some(value => value?.trim().toLowerCase() === code)) : undefined; };
  const scanProduct = (code: string) => {
    const product = findByBarcode(code);
    if (product) return addProduct(product);
    soundEngine.playError();
    toast.error(`الباركود ${code} غير مسجل لأي منتج`, { description: 'سجّله بحقل الباركود من صفحة المخزون' });
  };
  // Browsers cannot see a USB keyboard-type scanner being plugged in, so the first real scan in this tab is the proof it works.
  const [scannerSeen, setScannerSeen] = useState(false);
  useEffect(() => { if (sessionStorage.getItem('cashly-scanner-seen')) setScannerSeen(true); }, []);
  useBarcodeScanner(code => { if (!scannerSeen) { sessionStorage.setItem('cashly-scanner-seen', '1'); setScannerSeen(true); } scanProduct(code); });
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

  const saveInvoice = async (print = false) => {
    if (saving) return;
    if (!cart.length) { soundEngine.playError(); return toast.error('أضف مادة واحدة على الأقل'); }
    if (payment === 'cash' && paysInSecond && receivedNumber > 0 && due > tolerance) { soundEngine.playError(); return toast.error('المبلغ المستلم أقل من الإجمالي؛ كمّله أو خلي الفاتورة آجل'); }
    const typedName = customer.name.trim();
    const typedPhone = normalizeCustomerPhone(customer.phone);
    const typedAddress = customer.address.trim();
    if (payment === 'credit' && !typedName && !typedPhone) return toast.error('اكتب اسم أو هاتف الزبون للفاتورة الآجلة');
    setSaving(true);
    try {
      let matchingCustomer: Customer | null = null;
      if (typedName || typedPhone) {
        // The DB matches within this store by normalized phone/name, so a returning customer is never duplicated.
        const picked = customer.id ? customers.find(item => item.id === customer.id) : undefined;
        const { customer: found, created } = picked ? { customer: picked, created: false } : await findOrCreateCustomer({ name: typedName, phone: typedPhone, address: typedAddress, customer_type: customerType });
        matchingCustomer = found;
        if (created) setCustomers([...customers, found]);
        else if (typedAddress && typedAddress !== found.address) {
          const { error } = await supabase.from('customers').update({ address: typedAddress }).eq('id', found.id);
          if (error) throw error;
        }
      }
      const payload: any = {
        invoice_number: invoiceNumber, customer_id: matchingCustomer?.id || null,
        customer_name: matchingCustomer?.name || 'عميل نقدي', customer_phone: typedPhone || matchingCustomer?.phone || null,
        total_amount: total, payment_type: payment, payment_currency: selectedPaymentCurrency, exchange_rate: secondCurrency ? exchangeRate : 1, remaining_debt: payment === 'cash' || due <= tolerance ? 0 : due,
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
        // Only cash enters the drawer; Qi Card / Zain Cash / balance must not move the cash box balance.
        treasury_id: paymentMethod === 'cash' ? treasuryId || null : null,
        items: cart.map(line => ({ product_id: line.id, quantity: line.qty, price: line.price })),
      };
      payload.customer_type = customerType;
      payload.organization_id = organizationId;
      payload.subtotal_amount = subtotal;
      payload.discount_amount = discountValue;
      payload.discount_mode = discountMode;
      payload.shipping_amount = shippingNumber;
      if (!warehouseId) throw new Error('اختر المخزن قبل إتمام البيع');
      let { data: invoice, error } = await supabase.rpc('create_sale_atomic', { p_payload: payload });
      if (error?.code === '23505' && error.message.includes('invoice_number')) {
        payload.invoice_number = newInvoiceNumber();
        ({ data: invoice, error } = await supabase.rpc('create_sale_atomic', { p_payload: payload }));
      }
      if (error) {
        console.error('Failed to create sale invoice:', error.message);
        throw error;
      }
      if (!invoice || typeof invoice !== 'object' || !('id' in invoice) || !(invoice as { id?: unknown }).id) {
        console.error('Sale RPC returned no persisted invoice identifier:', invoice);
        throw new Error('لم تُرجع قاعدة البيانات رقم الفاتورة المحفوظة؛ لم يتم تأكيد البيع');
      }
      // RPC does not store the method; non-fatal if the column migration is not applied yet.
      await supabase.from('invoices').update({ payment_method: paymentMethod }).eq('id', (invoice as { id: string }).id);
      // Refresh "المتوفر" on the product cards; the initial load runs only once per page visit.
      const { data: freshStock } = await supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity');
      if (freshStock) setWarehouseStocks(freshStock.map(stock => ({ ...stock, quantity: Number(stock.quantity || 0) })));
      const invoiceForPrint: InvoiceData = {
        paymentMethod, paid: payload.received_amount, remaining: payload.remaining_debt, notes: notes || undefined,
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
        currency: baseCurrency, paymentCurrency: selectedPaymentCurrency, exchangeRate: payload.exchange_rate, rateCurrency: secondCurrency,
      };
      soundEngine.playSaleSuccess();
      void logAuditEvent({ action: 'create_sale', entityType: 'invoice', entityId: String((invoice as { id: string }).id), details: { invoice_number: payload.invoice_number, customer: payload.customer_name, total: total, items: cart.length } });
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
      setInvoiceNumber(newInvoiceNumber()); setCart([]); setCustomer({ name: '', phone: '', address: '' }); setReceived(''); setDiscount(''); setShipping(''); setNotes(''); setShowNotes(false); setDelivery(false);
    } catch (error: any) {
      soundEngine.playError();
      const message = error?.code === 'PGRST202'
        ? 'قاعدة البيانات لا تحتوي الدالة الذرية لحفظ البيع. طبّق supabase/atomic_transactions.sql ثم أعد المحاولة.'
        : `فشل حفظ الفاتورة: ${friendlyError(error, 'خطأ غير معروف')}`;
      toast.error(message);
    } finally { setSaving(false); }
  };

  const suspendInvoice = () => {
    if (!cart.length) return toast.error('السلة فارغة');
    const next = [...suspended, { id: `${invoiceNumber}-${Date.now()}`, invoiceNumber, cart, customer, customerType, payment, discount, discountMode, shipping, received, notes, warehouseId, treasuryId, priceMode, delivery, total, savedAt: new Date().toISOString() }];
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next));
    setSuspended(next); setCart([]); setShowSuspended(false); toast.success('تم تعليق الفاتورة');
  };

  const resumeInvoice = (item: any) => {
    setInvoiceNumber(item.invoiceNumber || newInvoiceNumber());
    setCart(item.cart || []); setCustomer(item.customer || { name: '', phone: '', address: '' });
    setCustomerType(item.customerType || 'in_store');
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
    <div className="min-h-full p-4 lg:p-6 text-slate-100 print:bg-[#141417] print:text-slate-100">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 print:hidden">
        <div><p className="text-sm text-slate-400">المبيعات / نقطة البيع</p><h1 className="text-2xl font-bold">نقطة البيع (POS)</h1></div>
        <div className="flex items-center gap-2 text-sm"><span className="text-slate-400">الفاتورة</span><b>{invoiceNumber}</b><CalendarDays className="w-4" /><input type="date" value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} className="bg-[#141417] border border-white/[0.07] rounded-lg px-2 py-2" /></div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_430px] gap-5 items-start" dir="rtl">
        <section className="space-y-4">
          <div className="bg-[#141417] border border-white/[0.07] rounded-2xl p-4 space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="text-xs text-slate-400">المخزن<select value={warehouseId} onChange={e => setWarehouseId(e.target.value)} className="mt-1 w-full bg-[#141417] border border-white/[0.07] rounded-lg px-3 py-2 text-sm"><option value="">اختر المخزن</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
              <div className="text-xs text-slate-400">نوع السعر<div className="mt-1 flex bg-[#141417] border border-white/[0.07] rounded-lg p-1"><button onClick={() => setPriceMode('retail')} className={`flex-1 py-1 rounded ${priceMode === 'retail' ? 'bg-[#FF685B] text-white' : ''}`}>مفرد</button><button onClick={() => setPriceMode('wholesale')} className={`flex-1 py-1 rounded ${priceMode === 'wholesale' ? 'bg-[#FF685B] text-white' : ''}`}>جملة</button></div></div>
            </div>
            <div className="relative"><Search className="absolute right-3 top-3 w-4 text-slate-400" /><Input autoFocus autoComplete="off" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { const typed = query.trim(); if (e.key !== 'Enter' || !typed) return; const exact = findByBarcode(typed); if (!exact && /^\d+$/.test(normalizeDigits(typed))) { scanProduct(typed); setQuery(''); return; } const pick = exact || visibleProducts[0]; if (pick) { addProduct(pick); setQuery(''); } }} placeholder="ابحث بالاسم أو SKU أو امسح الباركود ثم Enter" className="pr-10 pl-12 sm:pl-44 bg-[#141417] border-white/[0.07]" /><span role="status" title={scannerSeen ? 'جهاز الباركود يعمل في هذه الصفحة' : 'امسح أي منتج بجهاز الباركود للتأكد من ربطه'} className={`pointer-events-none absolute left-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-bold ${scannerSeen ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.04] text-slate-500'}`}><ScanBarcode className="h-4 w-4" /><span className="hidden sm:inline">{scannerSeen ? 'جهاز الباركود مرتبط' : 'امسح منتج لتفعيل الجهاز'}</span></span></div>
            <div className="flex gap-2 overflow-x-auto pb-1">{categories.map(c => <button key={c} onClick={() => setCategory(c)} className={`px-3 py-1.5 rounded-full text-xs whitespace-nowrap border ${category === c ? 'bg-[#FF685B] border-[#FF685B]' : 'border-white/[0.07] text-slate-400'}`}>{c}</button>)}</div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-3">
            {visibleProducts.map(product => { const qty = availableQuantity(product); const out = qty <= 0; const low = !out && qty <= 5; return <button key={product.id} disabled={out} onClick={() => addProduct(product)} className={`group relative text-right bg-[#141417] border rounded-xl p-4 transition ${out ? 'border-rose-500/40 opacity-60 cursor-not-allowed' : 'border-white/[0.07] hover:border-[#FF685B] hover:bg-[#18181B] hover:-translate-y-0.5 hover:shadow-lg hover:shadow-[#FF685B]/10'}`}>{!out && <span className="absolute left-3 top-3 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-[#FF685B]/15 text-[#FF685B] opacity-60 transition group-hover:opacity-100 group-hover:bg-[#FF685B] group-hover:text-white"><Plus className="w-4" /></span>}{visualCatalog && <div className="-mx-4 -mt-4 mb-3 aspect-[4/3] overflow-hidden rounded-t-xl bg-[#18181B]">{product.image_path ? <img src={productImageUrl(product.image_path)} alt="" loading="lazy" className="h-full w-full object-cover" /> : <div className="grid h-full place-items-center text-3xl font-bold text-slate-600">{product.name.trim().charAt(0)}</div>}</div>}<div className={`flex items-center gap-2 ${visualCatalog ? '' : 'pl-8'}`}>{!visualCatalog && product.image_path && <img src={productImageUrl(product.image_path)} alt="" loading="lazy" className="h-9 w-9 shrink-0 rounded-md object-cover" />}<div className={`min-w-0 font-bold text-slate-100 ${visualCatalog ? 'line-clamp-2 min-h-[2.5rem] leading-5' : 'truncate'}`} title={product.name}>{product.name}</div></div><div className="text-emerald-300 text-lg font-extrabold mt-2">{money(Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0))}</div><span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${out ? 'bg-rose-500/15 text-rose-300' : low ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{out ? 'نافد' : `المتوفر: ${qty}`}</span></button>; })}
          </div>
        </section>

        <aside className="bg-[#141417] border border-white/[0.07] rounded-2xl p-3 flex flex-col gap-2 overflow-hidden h-fit max-h-[calc(100vh-5.5rem)] xl:sticky xl:top-4">
          <div className="flex items-center justify-between gap-2"><h2 className="font-bold text-lg">الفاتورة</h2><button type="button" onClick={() => setShowSuspended(true)} className="rounded-lg bg-orange-500 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-orange-600">الفواتير المعلقة ({suspended.length})</button><span className="text-xs text-slate-400">{cart.length} مواد</span></div>
          <CustomerPicker className="shrink-0" customers={customers} value={customer} onChange={setCustomer} onAddNew={() => phoneInputRef.current?.focus()} />
          <div className="shrink-0 space-y-2"><div className="grid grid-cols-2 gap-2"><Input ref={phoneInputRef} autoComplete="off" placeholder="رقم الهاتف" value={customer.phone} onChange={e => setCustomer({ ...customer, id: undefined, phone: e.target.value })} className="h-9 w-full bg-[#141417] border-white/[0.07]" /><Input autoComplete="off" placeholder="العنوان / المنطقة" value={customer.address} onChange={e => setCustomer({ ...customer, address: e.target.value })} className="h-9 w-full bg-[#141417] border-white/[0.07]" /></div><div className="flex items-center gap-2 text-xs"><div className="grid flex-1 grid-cols-2 gap-1 rounded-lg border border-white/[0.07] bg-[#141417] p-1">{([['in_store', 'داخل المحل'], ['online', 'أونلاين']] as const).map(([key, label]) => <button key={key} type="button" onClick={() => setCustomerType(key)} className={`rounded py-1.5 ${customerType === key ? 'bg-orange-500 text-white' : 'text-slate-400'}`}>{label}</button>)}</div><button type="button" aria-pressed={delivery} onClick={() => setDelivery(d => !d)} className={`rounded-full border px-4 py-2 font-bold ${delivery ? 'border-orange-500 bg-orange-500 text-white' : 'border-white/[0.07] text-slate-400'}`}>توصيل</button></div></div>
          <div className="min-h-0 overflow-y-auto space-y-2 border-y border-white/[0.07] py-2">{cart.length === 0 && <div className="text-center text-sm text-slate-400 py-8">السلة فارغة</div>}{cart.map(line => <div key={line.id} className="rounded-lg border border-white/[0.07] bg-[#0D1626] p-2 space-y-2"><div className="flex items-center justify-between gap-2 text-sm font-bold"><span className="flex min-w-0 items-center gap-2">{line.image_path && <img src={productImageUrl(line.image_path)} alt="" className="h-7 w-7 shrink-0 rounded object-cover" />}<span className="truncate">{line.name}</span></span><button type="button" aria-label="حذف" data-sound="custom" onClick={() => { soundEngine.playDelete(); setCart(cart.filter(x => x.id !== line.id)); }} className="shrink-0 rounded p-1 hover:bg-rose-500/15"><Trash2 className="w-4 text-red-400" /></button></div><div className="flex items-center justify-between gap-2"><Input type="text" inputMode="decimal" placeholder="0" value={priceDrafts[line.id] ?? String(line.price)} onChange={e => setPriceDrafts({ ...priceDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitPriceDraft(line.id, e.target.value)} className="h-7 w-20 bg-[#141417] border-white/[0.07] text-xs" /><div className="flex items-center gap-1"><button type="button" data-sound="custom" onClick={() => { soundEngine.playDelete(); changeQty(line.id, -1); }} className="p-1 bg-[#18181B] rounded"><Minus className="w-3" /></button><Input type="text" inputMode="decimal" value={quantityDrafts[line.id] ?? String(line.qty)} onChange={e => setQuantityDrafts({ ...quantityDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitQtyDraft(line.id, e.target.value)} className="h-7 w-12 bg-[#141417] border-white/[0.07] px-1 text-center text-xs" /><button type="button" data-sound="custom" onClick={() => { soundEngine.playAddCart(); changeQty(line.id, 1); }} className="p-1 bg-[#18181B] rounded"><Plus className="w-3" /></button></div><span className="min-w-20 text-left text-sm font-extrabold text-emerald-400">{money(line.price * line.qty)}</span></div></div>)}</div>
          <div className="shrink-0 space-y-2 text-sm"><div className="grid grid-cols-2 gap-2 text-xs">{([['cash', 'نقدي / مدفوع'], ['credit', 'آجل / دين']] as const).map(([key, label]) => <button type="button" key={key} onClick={() => setPayment(key)} className={`py-1.5 rounded border ${payment === key ? 'border-orange-500 bg-orange-500 text-white' : 'border-white/[0.07] text-slate-400'}`}>{label}</button>)}</div>
          <div className="grid grid-cols-4 gap-1.5 text-xs">{([['cash', 'كاش'], ['qi_card', 'كي كارد'], ['zain_cash', 'زين كاش'], ['balance', 'رصيد']] as const).map(([key, label]) => <button type="button" key={key} onClick={() => setPaymentMethod(key)} className={`py-1.5 rounded border ${paymentMethod === key ? 'border-orange-500 bg-orange-500 text-white' : 'border-white/[0.07] text-slate-400'}`}>{label}</button>)}</div>
          {secondCurrency && <div className="grid grid-cols-2 gap-2 text-xs" role="group" aria-label="عملة الدفع">{[baseCurrency, secondCurrency].map(code => <button type="button" key={code} aria-pressed={selectedPaymentCurrency === code} onClick={() => { setPaymentCurrency(code); setReceived(''); }} className={`rounded border py-1.5 ${selectedPaymentCurrency === code ? 'border-orange-500 bg-orange-500 text-white' : 'border-white/[0.07] text-slate-300'}`}>{CURRENCIES.find(item => item.code === code)?.name || code} {currencySymbol(code)}</button>)}</div>}
          {secondCurrency && <label className="flex items-center gap-2 text-xs text-slate-300"><span className="shrink-0">سعر الصرف اليوم: 1 {currencySymbol(strongCurrency)} =</span><CurrencyInput aria-label="سعر الصرف اليوم" value={rateDraft || String(savedRate)} onValueChange={setRateDraft} onBlur={() => void commitRate()} onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }} className="h-8 min-w-0 flex-1 bg-[#141417] border-white/[0.07]" /><span className="shrink-0">{currencySymbol(weakCurrency)}</span></label>}
          <div className="flex items-center justify-between gap-2"><span className="text-slate-400">المجموع الفرعي</span><b>{money(subtotal)}</b></div>
          {(can('apply_discounts') || delivery) && <div className="flex items-center gap-2">{can('apply_discounts') && <><span className="text-slate-400">الخصم</span><div className="flex rounded border border-white/[0.07] p-0.5"><button type="button" onClick={() => setDiscountMode('amount')} className={`px-2 py-0.5 text-xs rounded ${discountMode === 'amount' ? 'bg-orange-500 text-white' : ''}`}>{currencySymbol()}</button><button type="button" onClick={() => setDiscountMode('percent')} className={`px-2 py-0.5 text-xs rounded ${discountMode === 'percent' ? 'bg-orange-500 text-white' : ''}`}>%</button></div><CurrencyInput placeholder="0" value={discount} onValueChange={setDiscount} className="h-8 min-w-0 flex-1 bg-[#141417] border-white/[0.07]" /></>}{delivery && <><span className="text-slate-400">التوصيل</span><CurrencyInput placeholder="0" value={shipping} onValueChange={setShipping} className="h-8 w-24 bg-[#141417] border-white/[0.07]" /></>}</div>}
          <div className="flex items-center justify-between border-t border-white/[0.07] pt-2 font-bold"><span>الإجمالي</span><span className="text-2xl text-emerald-400">{money(total)}</span></div>
          {paysInSecond && <div className="flex items-center justify-between gap-2 rounded-lg border border-orange-500/30 bg-orange-500/10 px-2 py-1.5"><span className="text-xs text-slate-300">المطلوب بـ{currencySymbol(selectedPaymentCurrency)}</span><b className="text-lg text-orange-300">{formatMoney(inPaymentCurrency(total), selectedPaymentCurrency)}</b></div>}
          {(payment !== 'cash' || paysInSecond) && <div className="flex items-center gap-2"><span className="shrink-0 text-xs">{payment === 'cash' ? 'المستلم' : 'المدفوع'} ({currencySymbol(selectedPaymentCurrency)})</span><CurrencyInput placeholder="0" value={received} onValueChange={setReceived} className="h-8 min-w-0 flex-1 bg-[#141417] border-white/[0.07]" /><button type="button" onClick={() => setReceived(String(inPaymentCurrency(total)))} className="shrink-0 rounded border border-orange-500/40 px-2 py-1 text-xs text-orange-300 hover:bg-orange-500/15">كامل</button></div>}
          {(payment !== 'cash' || (paysInSecond && receivedNumber > 0)) && <div className="text-xs text-amber-400">{due > tolerance ? `${payment === 'cash' ? 'المبلغ ناقص' : 'المتبقي دين'}: ${money(due)}` : `الباقي للزبون: ${money(change)}`}</div>}
          {showNotes || notes ? <textarea autoFocus={!notes} value={notes} onChange={e => setNotes(e.target.value)} placeholder="ملاحظات الفاتورة" className="w-full h-12 bg-[#141417] border-white/[0.07] border rounded-lg p-2 text-sm resize-none" /> : <button type="button" onClick={() => setShowNotes(true)} className="text-xs text-orange-300 hover:underline">+ ملاحظة</button>}
          <div className="flex gap-2 print:hidden"><button type="button" disabled={saving} onClick={() => saveInvoice(false)} className="flex-[2] rounded-lg bg-emerald-600 hover:bg-emerald-500 py-2.5 font-bold disabled:opacity-50">{saving ? 'جار الحفظ...' : 'إتمام البيع'}</button><button type="button" disabled={saving} onClick={() => saveInvoice(true)} className="flex-1 rounded-lg border border-white/[0.07] py-2 text-xs flex items-center justify-center gap-1 disabled:opacity-50"><Printer className="w-4" /> حفظ وطباعة</button><button type="button" onClick={suspendInvoice} className="flex-1 rounded-lg border border-white/[0.07] py-2 text-xs flex items-center justify-center gap-1"><ClipboardList className="w-4" /> تعليق</button></div></div>
          {showPostSaleModal && postSaleInvoice && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 print:hidden"><div className="w-full max-w-md rounded-2xl bg-[#141417] p-6 text-center shadow-2xl" dir="rtl"><CheckCircle2 className="mx-auto mb-3 h-14 w-14 text-emerald-500" /><h2 className="text-xl font-bold">تم إتمام البيع وحفظ الفاتورة بنجاح</h2><p className="mt-2 text-sm text-slate-400">رقم الفاتورة: <strong>{postSaleInvoice.invoiceNumber}</strong></p><p className="text-lg font-bold text-orange-300">{money(postSaleInvoice.total)}</p><p className="mt-4 font-semibold">هل تريد طباعة الفاتورة؟</p><div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2"><button type="button" data-sound="custom" onClick={() => { setShowPostSaleModal(false); soundEngine.playPrint(); if (postSaleInvoice) void printInvoicePDF(postSaleInvoice, organization); }} className="rounded-lg bg-orange-500 px-4 py-3 font-bold text-white">نعم، طباعة الفاتورة (PDF)</button><button type="button" data-sound="custom" onClick={() => { soundEngine.playPrint(); if (postSaleInvoice) shareInvoiceViaWhatsApp(postSaleInvoice, organization); }} className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 font-bold text-emerald-300 hover:bg-emerald-500/15">إرسال واتساب</button><button type="button" onClick={() => { setShowPostSaleModal(false); setPostSaleInvoice(null); }} className="rounded-lg border border-white/[0.07] px-4 py-3 font-bold text-slate-300">لا، بيع جديد</button></div></div></div>}
          {showSuspended && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4 print:hidden" onClick={() => setShowSuspended(false)}><div className="w-full max-w-2xl rounded-2xl bg-[#141417] p-5 shadow-2xl" dir="rtl" onClick={event => event.stopPropagation()}><div className="flex items-center justify-between"><h2 className="text-xl font-bold">الفواتير المعلقة ({suspended.length})</h2><button type="button" onClick={() => setShowSuspended(false)}><X className="w-5" /></button></div>{suspended.length === 0 ? <p className="py-10 text-center text-slate-400">لا توجد فواتير معلقة</p> : <div className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto">{suspended.map(item => <div key={item.id} className="rounded-xl border border-white/[0.07] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-bold">{item.customer?.name || 'عميل نقدي'} · {item.invoiceNumber}</p><p className="text-xs text-slate-400">{item.cart?.length || 0} مواد · {money(Number(item.total || 0))} · {new Date(item.savedAt).toLocaleString('en-US')}</p></div><div className="flex gap-2"><button type="button" onClick={() => resumeInvoice(item)} className="rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white">استئناف الفاتورة</button><button type="button" onClick={() => deleteSuspended(item.id)} className="rounded-lg border border-rose-500/40 px-3 py-2 text-xs font-bold text-rose-300">حذف</button></div></div></div>)}</div>}</div></div>}
        </aside>
      </div>
      <div className="mt-4 hidden items-center justify-center rounded-xl border border-white/[0.07] bg-[#141417] px-4 py-2 text-xs text-slate-400 lg:flex">F2 إتمام البيع • F4 البحث • F8 تعليق • Esc إغلاق • جهاز الباركود يضيف المنتج للفاتورة مباشرة</div>
    </div>
  );
}
