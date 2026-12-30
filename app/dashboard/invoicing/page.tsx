'use client';
import HelpTip from '@/components/HelpTip';

import { friendlyError } from '@/lib/friendly-error';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { CURRENCIES, currencyDecimals, currencySymbol, formatMoney, rateLabel, strongWeak, unitsPer, useCurrencySubscription } from '@/lib/currency';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { CalendarDays, ChefHat, ClipboardList, Minus, Plus, Printer, Receipt, ScanBarcode, Search, ShoppingCart, StickyNote, Trash2, Truck, UserRound, Wallet, X } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'framer-motion';
import { soundEngine } from '@/lib/sound-engine';
import {PaperPicker,usePicks} from '@/components/PosTools';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { useOrganization } from '@/components/organization-provider';
import { printInvoicePDF, printKitchenTicket, type InvoiceData, type KitchenTicket } from '@/lib/print-engine';
import { kitchenNews, orderNotes, type KitchenLine, type KitchenOrder } from '@/lib/kitchen';
import { CheckCircle2 } from 'lucide-react';
import { shareInvoiceViaWhatsApp } from '@/lib/whatsapp-invoice';
import { invalidateCache } from '@/src/lib/fast-cache';
import { normalizeCustomerPhone, normalizeCustomerText } from '@/lib/customer-normalization';
import { findOrCreateCustomer } from '@/lib/customers';
import { CustomerPicker, type CustomerDraft } from '@/components/invoices/CustomerPicker';
import { PaymentPicker, PaymentMark } from '@/components/PaymentMethod';
import { InstallmentPicker, planRows, SplitPay, type PlanDraft } from '@/components/SplitPay';
import { allowedQty, lineTotal, pieces, qtyLabel, qtyStep, roundQty } from '@/lib/quantity';
import { readScaleBarcode } from '@/lib/scale-barcode';
import { settleParts } from '@/lib/split-payment';
import { methodKeys, type PaymentMethod } from '@/lib/payment-methods';
import { businessProfile, ORDER_TYPES, orderLabel, storeFeatures, storeWords, type OrderType } from '@/lib/business-profiles';
import { productImageUrl } from '@/lib/product-image';
import { useBarcodeScanner } from '@/lib/barcode-scanner';

import {catalogPages} from '@/lib/catalog-pages';
import {PackOptions, Expiry,type Packs} from '@/components/PackOptions';
type Product = Packs & {
  id: string;
  name: string;
  sku?: string;
  code?: string;
  category?: string;
  sell_price?: number;
  wholesale_price?: number;
  quantity?: number;
  min_stock?: number | null;
  image_path?: string | null;
  by_weight?: boolean | null;
  /** a dish or a service: always there to sell */
  no_stock?: boolean | null;
};
type WarehouseStock = { product_id: string; warehouse_id: string; quantity: number };
type Customer = { id: string; name: string; phone?: string | null; address?: string | null; governorate?: string | null; customer_type?: 'online' | 'in_store' | null; customer_channel?: 'online' | 'store' | null; balance?: number | null };
type CartLine = Product & { qty: number; price: number; note?: string };

const money = (value: number) => formatMoney(value);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const newInvoiceNumber = () => `INV-${Date.now().toString().slice(-8)}${Math.floor(Math.random() * 1000).toString().padStart(3, '0')}`;
const normalizeDigits = (value: string) => value.replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
const numberValue = (value: string) => Number(normalizeDigits(value).replace(/[٬،,\s]/g, '').replace('٫', '.')) || 0;

export default function InvoicingPage() {
  useCurrencySubscription();
  const { organization, organizationId, user, role, can, refreshOrganization } = useOrganization();
  const [products, setProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [warehouses, setWarehouses] = useState<any[]>([]);
  const [warehouseStocks, setWarehouseStocks] = useState<WarehouseStock[]>([]);
  const [treasuries, setTreasuries] = useState<any[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState('');
  const {rank,star,record}=usePicks(organizationId,user?.id);
  const [catalogLimit, showMore] = useState(100);
  const [category, setCategory] = useState('الكل');
  const [customer, setCustomer] = useState<CustomerDraft>({ name: '', phone: '', address: '' });
  const phoneInputRef = useRef<HTMLInputElement>(null);
  const [customerType, setCustomerType] = useState<'online' | 'in_store'>('in_store');
  const [postSaleInvoice, setPostSaleInvoice] = useState<InvoiceData | null>(null);
  const [showPostSaleModal, setShowPostSaleModal] = useState(false);
  const [pickedDate, setPickedDate] = useState(''); // empty = now, so a page left open overnight never dates sales to yesterday
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [treasuryId, setTreasuryId] = useState('');
  const [priceMode, setPriceMode] = useState<'retail' | 'wholesale'>('retail');
  const [discount, setDiscount] = useState('');
  const [discountMode, setDiscountMode] = useState<'amount' | 'percent'>('amount');
  const [shipping, setShipping] = useState('');
  const [payment, setPayment] = useState<'cash' | 'credit' | 'split'>('cash');
  const [splitDraft, setSplitDraft] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<PlanDraft | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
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
  const profile = businessProfile(organization.business_category);
  const features = storeFeatures(organization);
  const words = storeWords(organization);
  const visualCatalog = profile.visual;
  // A page that only sells online starts every order as an online delivery.
  const onlineOnly = organization.sales_channel === 'online' && !features.orders;
  useEffect(() => { if (onlineOnly) { setCustomerType('online'); setDelivery(true); } }, [onlineOnly]);
  const [orderType, setOrderType] = useState<OrderType>('dine_in');
  const [tableNo, setTableNo] = useState('');
  // What the kitchen already has of this order, so the next ticket carries only what changed.
  const [sent, setSent] = useState<KitchenOrder>({});
  const [postSaleKitchen, setPostSaleKitchen] = useState<KitchenTicket | null>(null);
  const delivers = features.orders ? orderType === 'delivery' : delivery;
  const soldAs = features.orders ? (delivers ? 'online' : 'in_store') : customerType;
  const order = features.orders ? { type: orderType, table: orderType === 'dine_in' ? tableNo.trim() : '' } : null;
  const suspendedStorageKey = `cashly-suspended-invoices:${organization.id || 'default'}`;
  // Read again before writing: another tab may have suspended or resumed an invoice meanwhile.
  const readSuspended = (): any[] => { try { return JSON.parse(localStorage.getItem(suspendedStorageKey) || '[]'); } catch { return []; } };

  useEffect(() => {
    setInvoiceNumber(newInvoiceNumber());
    // Held invoices carry names and phones: a week is long enough on a shared computer.
    const held = readSuspended(); const recent = held.filter(item => !(Date.now() - Date.parse(item?.savedAt) > 7 * 86400000));
    if (recent.length !== held.length) localStorage.setItem(suspendedStorageKey, JSON.stringify(recent));
    setSuspended(recent);

    const load = async () => {
      const [p, c, w, t, s, shift] = await Promise.all([
        catalogPages((a,b)=>supabase.from('products').select('id, name, sku, code, category, sell_price, wholesale_price, quantity, min_stock, image_path, dozen_enabled, carton_size, expiry_date, by_weight, no_stock').is('deleted_at', null).order('name').order('id').range(a,b)),
        catalogPages((a,b)=>{const rows=supabase.from('customers').select('id, name, phone, address, governorate, customer_type, customer_channel, balance').is('deleted_at', null);return (organizationId?rows.eq('organization_id',organizationId):rows).order('name').order('id').range(a,b)}),
        supabase.from('warehouses').select('id, name, is_default').order('name'),
        supabase.from('treasuries').select('id, name, currency, is_default').order('name'),
        catalogPages((a,b)=>supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity').order('product_id').order('warehouse_id').range(a,b)),
        organizationId && user?.id ? supabase.from('drawer_shifts').select('drawer').eq('organization_id',organizationId).eq('actor',user.id).is('closed_at',null).maybeSingle() : {data:null},
      ]);
      if(p.error||s.error)toast.error('تعذر تحميل المنتجات أو المخزون، حدّث الصفحة قبل البيع');
      setProducts(p.data || []);
      setCustomers(c.data || []);
      setWarehouses(w.data || []);
      setWarehouseStocks((s.data || []).map(stock => ({ ...stock, quantity: Number(stock.quantity || 0) })));
      setTreasuries(t.data || []);
      const defaultWarehouse = w.data?.find(warehouse => warehouse.is_default) || w.data?.[0];
      if (defaultWarehouse) setWarehouseId(defaultWarehouse.id);
      const defaultTreasury = t.data?.find(x=>x.id===shift.data?.drawer) || t.data?.find(x => x.is_default) || t.data?.find(x => x.currency === organization.default_currency) || t.data?.find(x => x.currency === 'IQD') || t.data?.[0];
      if (defaultTreasury) setTreasuryId(defaultTreasury.id);
    };
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- default_currency only picks the initial treasury; re-running would refetch and reset the cashier's choice
  }, [organizationId, user?.id, suspendedStorageKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || saving) return;
      if (event.key!=='Escape' && (showPostSaleModal || showSuspended || document.querySelector('dialog[open],[role="dialog"]'))) return;
      const target = event.target as HTMLElement;
      // After a scan the focus stays in the empty search box; the shortcuts must work from there too.
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) && !(target.id === 'pos-search' && !query.trim());
      if(event.key==='F7' && can('apply_discounts')){event.preventDefault();const field=document.querySelector<HTMLInputElement>('#pos-discount');field?.focus();field?.select();return}
      if (event.key === 'F9' || event.key === 'F2') {
        event.preventDefault();
        if (!typing || target.tagName==='SELECT' || target.id==='cash-received' || target.id==='pos-discount' || target.closest('.split-pay')) void saveInvoice(event.key==='F9');
      }
      else if (event.key === 'F4') { event.preventDefault(); const input = document.querySelector<HTMLInputElement>('#pos-search'); input?.focus(); input?.select(); }
      else if (event.key === 'F8') { event.preventDefault(); if (!typing) suspendInvoice(); }
      else if (event.key === 'Escape') { setShowPostSaleModal(false); setShowSuspended(false); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const quantities = useMemo(() => new Map(warehouseStocks
    .filter(row => row.warehouse_id === warehouseId)
    .map(row => [row.product_id, row.quantity])), [warehouseStocks, warehouseId]);
  const availableQuantity = (product: Product) => product.no_stock ? Infinity : quantities.get(product.id) ?? 0;
  const categories = useMemo(() => ['الكل', ...Array.from(new Set(products.map(p => p.category).filter(Boolean))) as string[]], [products]);
  const searchText = useMemo(() => new Map(products.map(p => [p.id, normalizeCustomerText(`${p.name} ${p.sku || ''} ${p.code || ''}`)])), [products]);
  const visibleProducts = useMemo(() => products.filter(p => {
    const matchesQuery = !query || searchText.get(p.id)?.includes(normalizeCustomerText(query));
    return matchesQuery && (category === 'الكل' || p.category === category);
  }).sort((a, b) => Number(!a.no_stock && (quantities.get(a.id) ?? 0) <= 0) - Number(!b.no_stock && (quantities.get(b.id) ?? 0) <= 0) || rank(b.id)-rank(a.id)),
    [products, searchText, category, query, quantities,rank]);
  const decimals = currencyDecimals(organization.default_currency || 'IQD');
  const amountOf = (line: CartLine) => lineTotal(line.price, line.qty, decimals);
  const subtotal = cart.reduce((sum, line) => sum + amountOf(line), 0);
  const allowDiscount = can('apply_discounts');
  const discountNumber = allowDiscount ? numberValue(discount) : 0;
  const shippingNumber = delivers ? numberValue(shipping) : 0;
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
  const selectedPaymentCurrency = secondCurrency && payment !== 'split' && paymentCurrency === secondCurrency ? secondCurrency : baseCurrency;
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
  const tolerance = paysInSecond ? currencyMultiplier * 10 ** -currencyDecimals(selectedPaymentCurrency) : 1e-8;
  const countCash = payment === 'cash' && paymentMethod === 'cash';
  const split = payment === 'split' ? settleParts(Object.fromEntries(Object.entries(splitDraft).map(([key, value]) => [key, numberValue(value)])), total) : null;
  const debt = split ? split.debt : payment === 'credit' && due > tolerance ? due : 0;
  const installments = planRows(plan, debt, decimals);

  /** qty: what a scale sticker says. A tap adds one piece or one kilo, then the cashier types the real weight. */
  const addProduct = (product: Product, qty?: number) => {
    if (saving) { soundEngine.playError(); return toast.error('انتظر حفظ الفاتورة الحالية ثم أعد المسح'); }
    const line = cart.find(item => item.id === product.id);
    const available = availableQuantity(product);
    if (available <= 0) { soundEngine.playError(); return toast.error('هذا المنتج نافد من المخزون'); }
    const inLine = line?.qty || 0;
    const adds = qty ?? (product.by_weight ? Math.min(1, roundQty(available - inLine)) : 1);
    if (!(adds > 0) || roundQty(inLine + adds) > available) { soundEngine.playError(); return toast.error('لا يمكن تجاوز الكمية المتوفرة'); }
    if (features.expiry && product.expiry_date && product.expiry_date < today()) toast.warning(`${product.name} منتهي الصلاحية من ${product.expiry_date}`);
    const price = Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0);
    setCart(line ? cart.map(item => item.id === product.id ? { ...item, qty: roundQty(item.qty + adds) } : item) : [...cart, { ...product, qty: adds, price }]);
    setQuantityDrafts(({ [product.id]: _removed, ...rest }) => rest);
    if (product.by_weight && qty === undefined) setWeighing(product.id);
    soundEngine.playAddCart(); setBump({ id: product.id, n: Date.now() });
  };
  // Exact barcode match only: a partial match could ring up the wrong product.
  const findByBarcode = (raw: string) => { const code = normalizeDigits(raw).trim().toLowerCase(); return code ? products.find(p => [p.sku, p.code].some(value => value?.trim().toLowerCase() === code)) : undefined; };
  const scanProduct = (code: string) => {
    const product = findByBarcode(code);
    if (product) return addProduct(product);
    const weighed = organization.sells_by_weight ? readScaleBarcode(normalizeDigits(code), products, organization.scale_value === 'price' ? 'price' : 'weight', decimals, unitPrice) : null;
    if (weighed?.qty) return addProduct(weighed.product, weighed.qty);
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
    const requested = allowedQty(nextQty, line);
    if (requested > available) {
      soundEngine.playError();
      toast.error(`الكمية المطلوبة غير متوفرة، المتبقي في المخزن: ${qtyLabel(available, line.by_weight)}`);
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
  const commitPriceDraft = (id: string, value: string) => { if (!allowDiscount) return; updatePrice(id, value); setPriceDrafts(({ [id]: _removed, ...rest }) => rest); };
  const unitPrice = (product: Product) => Number(priceMode === 'wholesale' ? product.wholesale_price || product.sell_price || 0 : product.sell_price || 0);
  const inCart = new Map(cart.map(line => [line.id, line.qty]));
  const units = pieces(cart);
  // A weighed product lands in the cart as one kilo with its box open, ready for the number on the scale.
  const [weighing, setWeighing] = useState('');
  useEffect(() => { if (!weighing) return; const box = document.querySelector<HTMLInputElement>(`#cart-line-${weighing} .pos-stepper input`); box?.focus(); box?.select(); setWeighing(''); }, [weighing]);
  // Brief highlight on the card and cart line of whatever was just added, so the cashier sees the add land.
  const [bump, setBump] = useState<{ id: string; n: number } | null>(null);
  useEffect(() => { if (bump) document.getElementById(`cart-line-${bump.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [bump]);
  const removeLine = (line: CartLine) => {
    soundEngine.playDelete();
    const index = cart.findIndex(item => item.id === line.id);
    setCart(current => current.filter(item => item.id !== line.id));
    toast(`تم حذف ${line.name}`, { action: { label: 'تراجع', onClick: () => setCart(current => current.some(item => item.id === line.id) ? current : [...current.slice(0, index), line, ...current.slice(index)]) } });
  };
  const clearCart = () => {
    const snapshot = cart;
    soundEngine.playDelete(); setCart([]);
    toast('تم تفريغ السلة', { action: { label: 'تراجع', onClick: () => setCart(snapshot) } });
  };

  const resetSale = () => {
    setInvoiceNumber(newInvoiceNumber()); setPickedDate(''); setCart([]); setCustomer({ name: '', phone: '', address: '' }); setReceived('');
    setDiscount(''); setShipping(''); setNotes(''); setShowNotes(false); setDelivery(onlineOnly); setPayment('cash'); setSplitDraft({}); setPlan(null); setTableNo(''); setSent({});
  };
  const kitchenLine = (line: CartLine): KitchenLine => ({ name: line.name, qty: line.qty, weight: !!line.by_weight, note: line.note?.trim() || '' });
  const kitchenOrder = () => Object.fromEntries(cart.map(line => [line.id, kitchenLine(line)]));
  const news = features.orders ? kitchenNews(kitchenOrder(), sent) : [];
  const kitchenTicket = (lines: KitchenLine[], again = false): KitchenTicket => ({ number: invoiceNumber.slice(-4), order: orderLabel(orderType, tableNo.trim()), customer: customer.name.trim(), lines, notes: notes.trim(), again });
  const sendToKitchen = () => {
    if (!cart.length && !news.length) { soundEngine.playError(); return toast.error('أضف مادة واحدة على الأقل'); }
    soundEngine.playPrint();
    void printKitchenTicket(news.length ? kitchenTicket(news) : kitchenTicket(cart.map(kitchenLine), true));
    setSent(kitchenOrder());
  };
  // Lines still at the list price follow the switch; a price typed by hand stays.
  const switchPriceMode = (next: 'retail' | 'wholesale') => {
    const list = (line: CartLine, mode: 'retail' | 'wholesale') => Number(mode === 'wholesale' ? line.wholesale_price || line.sell_price || 0 : line.sell_price || 0);
    setCart(lines => lines.map(line => line.price === list(line, priceMode) ? { ...line, price: list(line, next) } : line));
    setPriceMode(next);
  };

  const saveInvoice = async (print = false) => {
    if (saving) return;
    if (!cart.length) { soundEngine.playError(); return toast.error('أضف مادة واحدة على الأقل'); }
    if (payment === 'cash' && (paysInSecond||countCash) && received!=='' && (!Number.isFinite(Number(received))||due > tolerance)) { soundEngine.playError(); return toast.error('المبلغ المستلم أقل من الإجمالي؛ كمّله أو خلي الفاتورة آجل'); }
    const typedName = customer.name.trim();
    const typedPhone = normalizeCustomerPhone(customer.phone);
    const typedAddress = customer.address.trim();
    if (split?.over) { soundEngine.playError(); return toast.error('مجموع الدفعات أكثر من الفاتورة'); }
    if ((payment === 'credit' || debt > 0) && !typedName && !typedPhone) return toast.error('اكتب اسم أو هاتف الزبون حتى ينحفظ الدين عليه');
    if (plan && debt > 0 && !installments.length) return toast.error('راجع عدد دفعات التقسيط وتاريخ أول دفعة');
    const allNotes = orderNotes(notes, cart);
    const forKitchen = news.length ? kitchenTicket(news) : null;
    setSaving(true);
    try {
      let matchingCustomer: Customer | null = null;
      if (typedName || typedPhone) {
        // The DB matches within this store by normalized phone/name, so a returning customer is never duplicated.
        const picked = customer.id ? customers.find(item => item.id === customer.id) : undefined;
        const { customer: found, created } = picked ? { customer: picked, created: false } : await findOrCreateCustomer({ name: typedName, phone: typedPhone, address: typedAddress, customer_type: soldAs });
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
        total_amount: total, payment_type: split ? split.type : payment, payment_currency: selectedPaymentCurrency, exchange_rate: secondCurrency ? exchangeRate : 1, remaining_debt: debt,
        received_amount: split ? (split.payments || split.debt ? split.received : total) : payment === 'cash' ? total : receivedInBaseCurrency,
        created_at: (pickedDate && pickedDate !== today() ? new Date(`${pickedDate}T00:00:00+03:00`) : new Date()).toISOString(),
        notes: allNotes,
        ...(order ? { order_type: order.type, table_no: order.table || undefined } : {}),
        address: customer.address || null,
        warehouse_id: warehouseId,
        // Only cash enters the drawer; Qi Card / Zain Cash / balance must not move the cash box balance.
        treasury_id: (split ? split.hasCash : paymentMethod === 'cash') ? treasuryId || null : null,
        payment_method: split ? split.method : paymentMethod,
        payments: split?.payments,
        installments: installments.length ? installments : undefined,
        items: cart.map(line => ({ product_id: line.id, quantity: line.qty, price: line.price })),
      };
      payload.customer_type = soldAs;
      payload.organization_id = organizationId;
      payload.subtotal_amount = subtotal;
      payload.discount_amount = discountValue;
      payload.discount_mode = discountMode;
      payload.shipping_amount = shippingNumber;
      if (!warehouseId) throw new Error('اختر المخزن قبل إتمام البيع');
      let { data: invoice, error } = await supabase.rpc('create_sale_atomic', { p_payload: payload });
      if (error?.code === '23505' && error.message.includes('invoice_number')) {
        // The number is random, so "already exists" nearly always means the first try was saved and only its answer was lost.
        const { data: saved, error: lookupError } = await supabase.from('invoices').select('id, invoice_number, total_amount, user_id').eq('organization_id', organizationId).eq('invoice_number', payload.invoice_number).maybeSingle();
        if (lookupError) throw lookupError;
        if (saved?.user_id === user?.id && Math.abs(Number(saved?.total_amount) - total) < 0.01) { invoice = saved; error = null; }
        else if (saved?.user_id === user?.id) {
          setInvoiceNumber(newInvoiceNumber());
          throw new Error(`الفاتورة ${payload.invoice_number} محفوظة مسبقاً بمبلغ ${money(Number(saved?.total_amount))}. راجعها بسجل المبيعات قبل البيع مرة ثانية`);
        } else {
          payload.invoice_number = newInvoiceNumber();
          ({ data: invoice, error } = await supabase.rpc('create_sale_atomic', { p_payload: payload }));
        }
      }
      if (error?.message.includes('اطلب موافقة قبل البيع')) {
        const approval=await supabase.rpc('request_sale_exception',{p_payload:payload});
        toast.error(approval.error ? friendlyError(approval.error) : approval.data || 'أعد إتمام البيع');
        return;
      }
      if (error) {
        console.error('Failed to create sale invoice:', error.message);
        throw error;
      }
      if (!invoice || typeof invoice !== 'object' || !('id' in invoice) || !(invoice as { id?: unknown }).id) {
        console.error('Sale RPC returned no persisted invoice identifier:', invoice);
        throw new Error('لم تُرجع قاعدة البيانات رقم الفاتورة المحفوظة؛ لم يتم تأكيد البيع');
      }
      // Refresh "المتوفر" for what was sold, in the background: the cashier must not wait for it.
      const soldIds = cart.map(line => line.id);
      void supabase.from('product_warehouse_stock').select('product_id, warehouse_id, quantity').in('product_id', soldIds).then(({ data }) => {
        if (data) setWarehouseStocks(rows => [...rows.filter(row => !soldIds.includes(row.product_id)), ...data.map(stock => ({ ...stock, quantity: Number(stock.quantity || 0) }))]);
      });
      const invoiceForPrint: InvoiceData = {
        ...(countCash && !paysInSecond && received!=='' ? {cashTendered:receivedNumber,cashChange:change}:{}),
        paymentMethod: split?.payments ? 'split' : payload.payment_method, payments: split?.payments, installments: payload.installments, paid: payload.received_amount, remaining: payload.remaining_debt, notes: allNotes || undefined, orderType: order?.type, tableNo: order?.table,
        invoiceNumber: String((invoice as { invoice_number?: string }).invoice_number || invoiceNumber),
        createdAt: payload.created_at,
        customerName: payload.customer_name,
        customerPhone: payload.customer_phone,
        customerAddress: customer.address || undefined,
        customerType: soldAs,
        paymentType: debt > 0 || payment === 'credit' ? 'credit' : 'cash',
        lines: cart.map(line => ({ name: line.name, qty: line.qty, price: line.price, total: amountOf(line), weight: !!line.by_weight })),
        subtotal,
        discount: discountMode === 'percent' ? normalizedDiscount : discountValue,
        discountMode,
        shipping: shippingNumber,
        total,
        currency: baseCurrency, paymentCurrency: selectedPaymentCurrency, exchangeRate: payload.exchange_rate, rateCurrency: secondCurrency,
      };
      record(cart.map(line=>line.id));
      soundEngine.playSaleSuccess();
      invalidateCache('customers');
      invalidateCache('products');
      invalidateCache('sales');
      invalidateCache('dashboard');
      toast.success('تم حفظ البيع وتحديث المخزون');
      setPostSaleInvoice(invoiceForPrint); setPostSaleKitchen(forKitchen);
      if (print) {
        setShowPostSaleModal(false);
        soundEngine.playPrint();
        void printInvoicePDF(invoiceForPrint, organization).then(() => { if (forKitchen) return printKitchenTicket(forKitchen); });
      } else {
        setShowPostSaleModal(true);
      }
      resetSale();
    } catch (error: any) {
      soundEngine.playError();
      const message = error?.code === 'PGRST202'
        ? 'خدمة حفظ البيع غير متوفرة حالياً. تواصل مع الدعم.'
        : `فشل حفظ الفاتورة: ${friendlyError(error, 'خطأ غير معروف')}`;
      toast.error(message);
    } finally { setSaving(false); }
  };

  const suspendInvoice = () => {
    if (saving) return;
    if (!cart.length) return toast.error('السلة فارغة');
    if (openTable) return resumeInvoice(openTable, cart, true);
    const next = [...readSuspended(), { id: `${invoiceNumber}-${Date.now()}`, invoiceNumber, cart, customer, customerType, payment, paymentMethod, paymentCurrency, splitDraft, plan, discount, discountMode, shipping, received, notes, warehouseId, treasuryId, priceMode, delivery, orderType, tableNo: tableNo.trim(), sent, total, savedAt: new Date().toISOString() }];
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next));
    setSuspended(next); resetSale(); setShowSuspended(false); toast.success(order ? `${orderLabel(order.type, order.table)} بقى مفتوح` : 'تم تعليق الفاتورة');
  };

  /** added: dishes typed before noticing the table is already open. They join its order. */
  const resumeInvoice = (item: any, added: CartLine[] = [], hold = false) => {
    if (cart.length && !added.length) return toast.error('علّق السلة الحالية أو فرّغها أولاً');
    if (!allowDiscount && (numberValue(item.discount || '') > 0 || item.cart?.some((line: CartLine) => {
      const product = products.find(p => p.id === line.id);
      return !product || (line.price !== Number(product.sell_price) && line.price !== Number(product.wholesale_price || product.sell_price));
    }))) {
      toast.error('الفاتورة المعلّقة فيها خصم أو سعر مختلف. اطلب مراجعة المسؤول قبل استعادتها.');
      return;
    }
    const joined: CartLine[] = [...(item.cart || [])];
    for (const line of added) {
      const at = joined.findIndex(old => old.id === line.id);
      if (at < 0) joined.push(line); else joined[at] = { ...joined[at], qty: roundQty(joined[at].qty + line.qty), note: [joined[at].note, line.note].filter(Boolean).join('، ') };
    }
    if (hold) {
      const next = readSuspended().map(entry => entry.id === item.id ? { ...entry, cart: joined, total: Number(entry.total || 0) + added.reduce((sum, line) => sum + amountOf(line), 0), savedAt: new Date().toISOString() } : entry);
      localStorage.setItem(suspendedStorageKey, JSON.stringify(next));
      setSuspended(next); resetSale(); return void toast.success(`انضافت على ${orderLabel(item.orderType, item.tableNo)}`);
    }
    setInvoiceNumber(item.invoiceNumber || newInvoiceNumber());
    if (item.orderType) setOrderType(item.orderType);
    setTableNo(item.tableNo || ''); setSent(item.sent || {});
    setCart(joined); setCustomer(item.customer || { name: '', phone: '', address: '' });
    setCustomerType(item.customerType || 'in_store');
    setPaymentMethod(methodKeys.includes(item.paymentMethod) ? item.paymentMethod : 'cash');
    setPaymentCurrency(item.paymentCurrency || '');
    setPayment(item.payment || 'cash'); setSplitDraft(item.splitDraft || {}); setPlan(item.plan || null); setDiscount(allowDiscount ? item.discount || '' : ''); setDiscountMode(item.discountMode || 'amount');
    setShipping(item.shipping || ''); setReceived(item.received || ''); setNotes(item.notes || '');
    if (item.warehouseId) setWarehouseId(item.warehouseId);
    if (item.treasuryId) setTreasuryId(item.treasuryId);
    if (item.priceMode) setPriceMode(item.priceMode);
    setDelivery(item.delivery ?? !!Number(item.shipping || 0)); setShowNotes(!!item.notes);
    const next = readSuspended().filter(entry => entry.id !== item.id);
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next)); setSuspended(next); setShowSuspended(false);
    toast.success(features.orders ? `فتحت ${orderLabel(item.orderType, item.tableNo) || 'الطلب'}` : 'تم استئناف الفاتورة');
  };
  // The table typed for a new order may already have one open.
  const openTable = order?.table ? suspended.find(item => item.orderType === 'dine_in' && item.tableNo === order.table) : undefined;

  const deleteSuspended = (id: string) => {
    const next = readSuspended().filter(item => item.id !== id);
    localStorage.setItem(suspendedStorageKey, JSON.stringify(next)); setSuspended(next);
  };

  return (
    <MotionConfig reducedMotion="user">
    <div className="min-h-full p-4 lg:p-6 text-slate-100 print:bg-[#141417] print:text-slate-100">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1"><h1 className="text-xl font-bold">نقطة البيع</h1><HelpTip title="نقطة البيع">اختر المخزن ثم أضف المنتج بالضغط عليه أو بمسح الباركود. اختر طريقة الدفع الفعلية وراجع الإجمالي. تعليق الفاتورة يحفظها لإكمالها لاحقاً ولا يسجّل بيعاً.</HelpTip></div>
          {role === 'cashier' && <span className="pos-chip-static">كاشير</span>}
          {!allowDiscount && <span className="text-xs text-slate-400">الأسعار حسب قائمة المتجر</span>}
          {cart.length > 0 && <span aria-live="polite" className="rounded-lg bg-orange-500/10 px-2 py-1 text-xs text-orange-300">عدد القطع · {units}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="pos-chip-static"><Receipt className="h-4 w-4 text-[var(--accent-ink)]" /><span className="text-slate-400">الفاتورة</span><b dir="ltr" className="tabular-nums">{invoiceNumber}</b></span>
          <label className="pos-chip-static"><CalendarDays className="h-4 w-4 text-slate-400" /><input type="date" aria-label="تاريخ الفاتورة" value={pickedDate || (invoiceNumber && today())} max={invoiceNumber && today()} disabled={!can('manage_finance')} title={can('manage_finance') ? undefined : 'تاريخ البيع يتغير من المسؤول فقط'} onChange={e => setPickedDate(e.target.value === today() ? '' : e.target.value)} className="bg-transparent outline-none [color-scheme:dark]" /></label>
        </div>
      </div>

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_440px]" dir="rtl">
        <section className="min-w-0 space-y-4">
          <div className="pos-panel space-y-3 p-4">
            {features.orders && suspended.length > 0 && <div className="pos-tables" role="group" aria-label={words.held}>{suspended.map(item => <button key={item.id} type="button" onClick={() => { if (cart.length) return toast.error('خلّي الطلب الحالي مفتوح أول، بعدها افتح الثاني'); resumeInvoice(item); }}><b>{orderLabel(item.orderType, item.tableNo) || item.customer?.name || 'طلب'}</b><span className="tabular-nums">{money(Number(item.total || 0))}</span></button>)}</div>}
            {(features.wholesale || warehouses.length !== 1) && <div className="flex flex-wrap items-end gap-3">
              <label className="min-w-[11rem] text-xs font-semibold text-slate-400">المخزن<select value={warehouseId} onChange={e => { setWarehouseId(e.target.value); setCart([]); }} className="pos-field mt-1 block w-full px-3 py-2 text-sm"><option value="">اختر المخزن</option>{warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
              {features.wholesale && <div className="min-w-[11rem] text-xs font-semibold text-slate-400">نوع السعر<div className="pos-segment mt-1 text-sm"><button type="button" aria-pressed={priceMode === 'retail'} onClick={() => switchPriceMode('retail')}>مفرد</button><button type="button" aria-pressed={priceMode === 'wholesale'} onClick={() => switchPriceMode('wholesale')}>جملة</button></div></div>}
            </div>}
            <div className="relative"><Search className="absolute right-3 top-3 w-4 text-slate-400" /><Input id="pos-search" aria-label="بحث المنتجات" autoFocus autoComplete="off" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { const typed = query.trim(); if (e.key !== 'Enter' || !typed) return; const exact = findByBarcode(typed); if (!exact && /^\d+$/.test(normalizeDigits(typed))) { scanProduct(typed); setQuery(''); return; } const pick = exact || visibleProducts[0]; if (pick) { addProduct(pick); setQuery(''); } }} placeholder="ابحث بالاسم أو SKU أو امسح الباركود ثم Enter" className="pos-field h-11 pr-10 pl-12 sm:pl-44" /><span role="status" title={scannerSeen ? 'جهاز الباركود يعمل في هذه الصفحة' : 'امسح أي منتج بجهاز الباركود للتأكد من ربطه'} className={`pointer-events-none absolute left-2 top-1/2 flex -translate-y-1/2 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-bold ${scannerSeen ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/[0.04] text-slate-500'}`}><ScanBarcode className="h-4 w-4" /><span className="hidden sm:inline">{scannerSeen ? 'جهاز الباركود مرتبط' : 'امسح منتج لتفعيل الجهاز'}</span></span></div>
            <div className="flex gap-2 overflow-x-auto pb-1">{categories.map(c => <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)} className="pos-chip">{c}</button>)}</div>
          </div>
          {products.length > 0 && visibleProducts.length === 0 && <div className="pos-panel p-8 text-center text-sm text-slate-400">لا يوجد منتج بهذا الاسم أو الباركود</div>}
          <div className={`pos-catalog is-${profile.catalog}`}>
            {visibleProducts.slice(0,catalogLimit).map(product => { const qty = availableQuantity(product); const out = qty <= 0; const low = !out && qty <= Number(product.min_stock ?? 5); const count = inCart.get(product.id) || 0; return <div key={product.id} className="relative grid"><button type="button" disabled={out} onClick={() => addProduct(product)} className={`pos-product group ${out ? 'is-out' : ''} ${count ? 'is-in-cart' : ''}`}>{bump?.id === product.id && <span key={bump.n} className="pos-flash" aria-hidden="true" />}{!out && (count ? <span key={count} dir="ltr" className="pos-count" aria-label={`في الفاتورة: ${qtyLabel(count, product.by_weight)}`}>×{count}</span> : <span className="pos-plus" aria-hidden="true"><Plus className="h-4 w-4" /></span>)}{profile.catalog === 'menu' && (product.image_path ? <img src={productImageUrl(product.image_path)} alt="" loading="lazy" className="pos-dish" /> : <span className="pos-dish" aria-hidden="true">{product.name.trim().charAt(0)}</span>)}<div className={profile.catalog === 'menu' ? 'flex items-center gap-2' : 'flex items-center gap-2 pl-8'}>
              {profile.catalog !== 'menu' && product.image_path && <img src={productImageUrl(product.image_path)} alt="" loading="lazy" className={visualCatalog ? 'pos-thumb' : 'pos-thumb compact'} />}
              <div className="min-w-0 font-bold text-slate-100 line-clamp-2 leading-5" title={product.name}>{product.name}</div></div><Expiry date={product.expiry_date}/><div className="mt-2 text-lg font-extrabold tabular-nums text-emerald-300">{money(unitPrice(product))}{product.by_weight && <span className="text-xs font-bold text-slate-400"> / كغم</span>}</div>{!product.no_stock && <span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs font-bold ${out ? 'bg-rose-500/15 text-rose-300' : low ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'}`}>{out ? 'نافد' : `المتوفر: ${qtyLabel(qty, product.by_weight)}`}</span>}</button>{star(product.id,product.name)}</div>; })}
          </div>
          {visibleProducts.length>catalogLimit&&<button type="button" className="w-full rounded-xl border border-white/10 p-3 text-sm" onClick={()=>showMore(n=>n+100)}>عرض المزيد من المنتجات</button>}
        </section>

        <aside className="pos-panel flex h-fit max-h-[calc(100dvh-5.5rem)] xl:max-h-[calc(100dvh-11rem)] flex-col gap-3 overflow-hidden p-3 xl:sticky xl:top-4">
          <div className="flex shrink-0 items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2"><ShoppingCart className="h-5 w-5 shrink-0 text-[var(--accent-ink)]" /><h2 className="text-lg font-bold">{words.cart}</h2>{cart.length > 0 && <span className="pos-pill hidden whitespace-nowrap sm:inline-flex">{cart.length} مواد · {units} قطعة</span>}</div>
            <div className="flex shrink-0 items-center gap-1.5">{cart.length > 0 && <button type="button" data-sound="custom" onClick={clearCart} title="تفريغ السلة" aria-label="تفريغ السلة" className="pos-icon-btn"><Trash2 className="h-4 w-4" /></button>}<button type="button" onClick={() => setShowSuspended(true)} className="pos-ghost whitespace-nowrap px-3 py-1.5 text-xs font-bold"><ClipboardList className="h-4 w-4" />{words.held}{suspended.length > 0 && <span className="pos-dot">{suspended.length}</span>}</button></div>
          </div>

          <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-3 pos-scroll overflow-y-auto overscroll-contain px-1">
          {features.orders && <div className="pos-section shrink-0 space-y-2">
            <div className="flex items-center gap-2"><div className="pos-segment flex-1 text-sm" role="group" aria-label="نوع الطلب">{ORDER_TYPES.map(([key, label]) => <button key={key} type="button" aria-pressed={orderType === key} onClick={() => setOrderType(key)}>{label}</button>)}</div>{orderType === 'dine_in' && <Input inputMode="numeric" autoComplete="off" maxLength={20} aria-label="رقم الطاولة" placeholder="الطاولة" value={tableNo} onChange={e => setTableNo(normalizeDigits(e.target.value))} className="pos-field h-10 w-24 text-center font-bold" />}</div>
            {openTable && <button type="button" onClick={() => resumeInvoice(openTable, cart)} className="w-full rounded-lg bg-amber-500/10 px-3 py-2 text-xs font-bold text-amber-300">طاولة {openTable.tableNo} عليها طلب مفتوح · {cart.length ? 'أضف عليه' : 'افتحه'}</button>}
          </div>}
          <div className="pos-section shrink-0 space-y-2">
            <p className="pos-label"><UserRound className="h-3.5 w-3.5" />الزبون</p>
            <CustomerPicker className="shrink-0" customers={customers} value={customer} onChange={setCustomer} onAddNew={() => phoneInputRef.current?.focus()} />
            {/* Someone eating in rarely gives a phone; the fields come back for delivery, a debt or a typed name. */}
            {(!features.orders || delivers || payment !== 'cash' || customer.name || customer.phone || customer.address) && <div className="grid grid-cols-2 gap-2"><Input ref={phoneInputRef} autoComplete="off" placeholder="رقم الهاتف" value={customer.phone} onChange={e => setCustomer({ ...customer, id: undefined, phone: e.target.value })} className="pos-field h-9 w-full" /><Input autoComplete="off" placeholder="العنوان / المنطقة" value={customer.address} onChange={e => setCustomer({ ...customer, address: e.target.value })} className="pos-field h-9 w-full" /></div>}
            {!features.orders && <div className="flex items-center gap-2 text-xs"><div className="pos-segment flex-1">{([['in_store', 'داخل المحل'], ['online', 'أونلاين']] as const).map(([key, label]) => <button key={key} type="button" aria-pressed={customerType === key} onClick={() => setCustomerType(key)}>{label}</button>)}</div><button type="button" aria-pressed={delivery} onClick={() => setDelivery(d => !d)} className="pos-toggle"><Truck className="h-4 w-4" />توصيل</button></div>}
          </div>

          <div className="relative shrink-0">
            {cart.length === 0 ? <div className="pos-empty"><ScanBarcode className="h-8 w-8 text-slate-600" /><p className="font-bold text-slate-300">السلة فارغة</p><p className="text-xs">اضغط على منتج أو امسح الباركود لإضافته</p></div> : <div className="flex flex-col gap-2"><AnimatePresence initial={false} mode="popLayout">{cart.map(line => <motion.div layout key={line.id} id={`cart-line-${line.id}`} initial={{ opacity: 0, y: -10, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, x: -48, transition: { duration: 0.16 } }} transition={{ type: 'spring', stiffness: 520, damping: 38 }} className="pos-line">
              {bump?.id === line.id && <span key={bump.n} className="pos-flash" aria-hidden="true" />}
              <div className="flex items-start gap-2">{line.image_path ? <img src={productImageUrl(line.image_path)} alt="" className="h-10 w-10 shrink-0 rounded-lg object-contain" /> : <span className="pos-initial">{line.name.trim().charAt(0)}</span>}<div className="min-w-0 flex-1"><p className="truncate text-sm font-bold" title={line.name}>{line.name}</p><label className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-400">{line.by_weight ? 'سعر الكيلو' : 'سعر القطعة'}<input type="text" inputMode="decimal" placeholder="0" readOnly={!allowDiscount} title={allowDiscount ? "سعر الوحدة" : "السعر حسب قائمة المتجر"} value={priceDrafts[line.id] ?? String(line.price)} onChange={e => setPriceDrafts({ ...priceDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitPriceDraft(line.id, e.target.value)} className="pos-mini-input w-24 tabular-nums" /></label></div><button type="button" aria-label={`حذف ${line.name}`} data-sound="custom" onClick={() => removeLine(line)} className="pos-icon-btn"><X className="h-4 w-4" /></button></div>
              {features.orders && <input type="text" autoComplete="off" maxLength={120} aria-label={`ملاحظة ${line.name}`} placeholder="ملاحظة للمطبخ: بدون بصل" value={line.note || ''} onChange={e => setCart(cart.map(item => item.id === line.id ? { ...item, note: e.target.value } : item))} className="pos-mini-input mt-2 w-full" />}
              <PackOptions product={line.by_weight ? undefined : products.find(p=>p.id===line.id)} qty={line.qty} price={line.price} money={money} change={delta=>changeQty(line.id,delta)}/>
              <div className="mt-2 flex items-center justify-between gap-2"><div className="pos-stepper"><button type="button" data-sound="custom" aria-label={line.qty <= qtyStep(line) ? `حذف ${line.name}` : 'إنقاص الكمية'} onClick={() => { if (line.qty <= qtyStep(line)) return removeLine(line); soundEngine.playDelete(); changeQty(line.id, -qtyStep(line)); }}>{line.qty <= qtyStep(line) ? <Trash2 className="h-3.5 w-3.5 text-rose-300" /> : <Minus className="h-3.5 w-3.5" />}</button><input type="text" inputMode="decimal" aria-label={line.by_weight ? 'الوزن بالكيلو' : 'الكمية'} value={quantityDrafts[line.id] ?? String(line.qty)} onChange={e => setQuantityDrafts({ ...quantityDrafts, [line.id]: normalizeDigits(e.target.value) })} onBlur={e => commitQtyDraft(line.id, e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.currentTarget.blur(); document.querySelector<HTMLInputElement>('#pos-search')?.focus(); } }} className={line.by_weight ? 'is-weight tabular-nums' : 'tabular-nums'} />{line.by_weight && <span className="text-xs text-slate-400">كغم</span>}<button type="button" data-sound="custom" aria-label="زيادة الكمية" onClick={() => { soundEngine.playAddCart(); changeQty(line.id, qtyStep(line)); }}><Plus className="h-3.5 w-3.5" /></button></div><span className="text-base font-extrabold tabular-nums text-emerald-300">{money(amountOf(line))}</span></div>
            </motion.div>)}</AnimatePresence></div>}
          </div>

          <div className="shrink-0 space-y-2 text-sm">
            <div className="pos-section space-y-2">
              <p className="pos-label"><Wallet className="h-3.5 w-3.5" />الدفع</p>
              <div className="grid gap-2"><div className="pos-segment text-xs">{([['cash', 'مدفوع'], ['credit', 'آجل / دين'], ['split', 'تقسيم الدفع']] as const).map(([key, label]) => <button type="button" key={key} aria-pressed={payment === key} onClick={() => {setPayment(key);if(key==='cash')setPlan(null);if(key!==payment)setReceived("")}} className="px-2.5">{label}</button>)}</div>
              {(split ? split.hasCash : paymentMethod==='cash') && treasuries.length>1 && <select aria-label="صندوق الوردية" className="pos-field h-9" value={treasuryId} onChange={event=>setTreasuryId(event.target.value)}>{treasuries.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select>}
              {split ? <SplitPay total={total} value={splitDraft} onChange={setSplitDraft} money={money} /> : <PaymentPicker value={paymentMethod} onChange={key=>{setPaymentMethod(key);if(key!==paymentMethod)setReceived("")}} />}
              {payment !== 'cash' && <InstallmentPicker debt={debt} plan={plan} onChange={setPlan} today={invoiceNumber && today()} decimals={decimals} money={money} />}</div>
              {secondCurrency && !split && <div className="pos-segment text-xs" role="group" aria-label="عملة الدفع">{[baseCurrency, secondCurrency].map(code => <button type="button" key={code} aria-pressed={selectedPaymentCurrency === code} onClick={() => { setPaymentCurrency(code); setReceived(''); }}>{CURRENCIES.find(item => item.code === code)?.name || code} {currencySymbol(code)}</button>)}</div>}
              {secondCurrency && <label className="flex items-center gap-2 text-xs text-slate-300"><span className="shrink-0">سعر الصرف اليوم: 1 {currencySymbol(strongCurrency)} =</span><CurrencyInput aria-label="سعر الصرف اليوم" value={rateDraft || String(savedRate)} onValueChange={setRateDraft} onBlur={() => void commitRate()} onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }} className="pos-field h-8 min-w-0 flex-1" /><span className="shrink-0">{currencySymbol(weakCurrency)}</span></label>}
            </div>
            <div className="space-y-2 px-1">
              <div className="flex items-center justify-between gap-2"><span className="text-slate-400">المجموع الفرعي</span><b className="tabular-nums">{money(subtotal)}</b></div>
              {(can('apply_discounts') || delivers) && <div className="flex items-center gap-2">{can('apply_discounts') && <><span className="text-slate-400">الخصم</span><div className="pos-segment text-xs"><button type="button" aria-pressed={discountMode === 'amount'} onClick={() => setDiscountMode('amount')}>{currencySymbol()}</button><button type="button" aria-pressed={discountMode === 'percent'} onClick={() => setDiscountMode('percent')}>%</button></div><CurrencyInput id="pos-discount" aria-label="الخصم" placeholder="0" value={discount} onValueChange={setDiscount} className="pos-field h-8 min-w-0 flex-1" /></>}{delivers && <><span className="text-slate-400">التوصيل</span><CurrencyInput placeholder="0" value={shipping} onValueChange={setShipping} className="pos-field h-8 w-24" /></>}</div>}
            </div>
            {showNotes || notes ? <textarea autoFocus={!notes} value={notes} onChange={e => setNotes(e.target.value)} placeholder={features.orders ? 'ملاحظات الطلب' : 'ملاحظات الفاتورة'} className="pos-field h-12 w-full resize-none p-2 text-sm" /> : <button type="button" onClick={() => setShowNotes(true)} className="flex items-center gap-1 px-1 text-xs text-[var(--accent-ink)] hover:underline"><StickyNote className="h-3.5 w-3.5" />إضافة ملاحظة</button>}
          </div>
          </div>

          <div className="shrink-0 space-y-2 border-t border-[var(--border)] pt-3 text-sm">
            <div className="pos-total flex items-center justify-between"><span className="font-bold text-slate-300">الإجمالي</span><span className="text-2xl font-extrabold tabular-nums text-emerald-300">{money(total)}</span></div>
            {paysInSecond && <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--accent-line)] bg-[var(--accent-soft)] px-3 py-1.5"><span className="text-xs text-slate-300">المطلوب بـ{currencySymbol(selectedPaymentCurrency)}</span><b className="text-lg tabular-nums text-[var(--accent-ink)]">{formatMoney(inPaymentCurrency(total), selectedPaymentCurrency)}</b></div>}
            {!split && (payment !== 'cash' || paysInSecond || countCash) && <div className="flex items-center gap-2"><span className="shrink-0 text-xs">{payment === 'cash' ? 'المستلم' : 'المدفوع'} ({currencySymbol(selectedPaymentCurrency)})</span><CurrencyInput id="cash-received" aria-label="المبلغ المستلم" placeholder={countCash?'اختياري':'0'} value={received} onValueChange={setReceived} className="pos-field h-8 min-w-0 flex-1" /><button type="button" onClick={() => setReceived(String(inPaymentCurrency(total)))} className="pos-ghost shrink-0 px-2.5 py-1 text-xs text-[var(--accent-ink)]">كامل</button></div>}
            {!split && (payment !== 'cash' || ((paysInSecond||countCash) && received!=='')) && <div className={`rounded-lg px-2 py-1 text-xs font-bold ${due > tolerance ? 'bg-amber-500/10 text-amber-300' : 'bg-emerald-500/10 text-emerald-300'}`}>{due > tolerance ? `${payment === 'cash' ? 'المبلغ ناقص' : 'المتبقي دين'}: ${money(due)}` : `الباقي للزبون: ${money(change)}`}</div>}
            <div className="space-y-2 print:hidden">
              <PaperPicker />
              <button type="button" aria-label="إتمام البيع" disabled={saving} onClick={() => saveInvoice(false)} className="pos-checkout w-full py-3 text-base">{saving ? 'جار الحفظ...' : <><span>إتمام البيع</span>{cart.length > 0 && <span className="tabular-nums opacity-80">· {money(total)}</span>}<span className="pos-kbd">F2</span></>}</button>
              <div className={features.orders ? 'grid grid-cols-3 gap-2' : 'grid grid-cols-2 gap-2'}><button type="button" disabled={saving} onClick={() => saveInvoice(true)} className="pos-ghost py-2 text-xs font-bold"><Printer className="h-4 w-4" />حفظ وطباعة</button>{features.orders && <button type="button" disabled={saving} onClick={sendToKitchen} className="pos-ghost py-2 text-xs font-bold"><ChefHat className="h-4 w-4" />للمطبخ{news.length > 0 && <span className="pos-dot">{news.length}</span>}</button>}<button type="button" disabled={saving} onClick={suspendInvoice} className="pos-ghost py-2 text-xs font-bold"><ClipboardList className="h-4 w-4" />{words.hold}{!features.orders && <span className="pos-kbd-dark">F8</span>}</button></div>
            </div>
          </div>
          {showPostSaleModal && postSaleInvoice && createPortal(<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm print:hidden"><motion.div role="dialog" aria-modal="true" initial={{ opacity: 0, scale: 0.94, y: 8 }} animate={{ opacity: 1, scale: 1, y: 0 }} className="w-full max-w-md rounded-2xl p-6 text-center" dir="rtl"><CheckCircle2 className="mx-auto mb-3 h-14 w-14 text-emerald-500" /><h2 className="text-xl font-bold">تم إتمام البيع وحفظ الفاتورة بنجاح</h2><p className="mt-2 text-sm text-slate-400">رقم الفاتورة: <strong>{postSaleInvoice.invoiceNumber}</strong></p><PaymentMark method={postSaleInvoice.paymentMethod} /><p className="text-lg font-bold text-orange-300">{money(postSaleInvoice.total)}</p>{postSaleInvoice.cashChange!=null&&<b className="text-emerald-300">الباقي للزبون {money(postSaleInvoice.cashChange)}</b>}<PaperPicker/><p className="mt-4 font-semibold">هل تريد طباعة الفاتورة؟</p><div className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2"><button type="button" data-sound="custom" onClick={() => { setShowPostSaleModal(false); soundEngine.playPrint(); if (postSaleInvoice) void printInvoicePDF(postSaleInvoice, organization); }} className="pos-checkout px-4 py-3">طباعة الفاتورة</button><button type="button" data-sound="custom" onClick={() => { soundEngine.playPrint(); if (postSaleInvoice) shareInvoiceViaWhatsApp(postSaleInvoice, organization); }} className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-4 py-3 font-bold text-emerald-300 transition hover:bg-emerald-500/25">إرسال واتساب</button>{postSaleKitchen && <button type="button" data-sound="custom" onClick={() => { soundEngine.playPrint(); void printKitchenTicket(postSaleKitchen); setPostSaleKitchen(null); }} className="pos-ghost px-4 py-3 font-bold sm:col-span-2"><ChefHat className="h-4 w-4" />ورقة المطبخ</button>}<button type="button" onClick={() => { setShowPostSaleModal(false); setPostSaleInvoice(null); }} className="pos-ghost px-4 py-3 font-bold sm:col-span-2">لا، بيع جديد</button></div></motion.div></div>, document.body)}
          {showSuspended && createPortal(<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm print:hidden" onClick={() => setShowSuspended(false)}><div role="dialog" aria-modal="true" className="w-full max-w-2xl rounded-2xl p-5" dir="rtl" onClick={event => event.stopPropagation()}><div className="flex items-center justify-between"><h2 className="text-xl font-bold">{words.held} ({suspended.length})</h2><button type="button" aria-label="إغلاق" onClick={() => setShowSuspended(false)} className="pos-icon-btn"><X className="w-5" /></button></div>{suspended.length === 0 ? <p className="py-10 text-center text-slate-400">{features.orders ? 'ماكو طلبات مفتوحة' : 'لا توجد فواتير معلقة'}</p> : <div className="mt-4 max-h-[60vh] space-y-3 overflow-y-auto">{suspended.map(item => <div key={item.id} className="pos-line"><div className="flex flex-wrap items-center justify-between gap-2"><div><p className="font-bold">{(features.orders && orderLabel(item.orderType, item.tableNo)) || item.customer?.name || 'عميل نقدي'} · {item.invoiceNumber}</p><p className="text-xs text-slate-400">{item.cart?.length || 0} مواد · {money(Number(item.total || 0))} · {`${formatBaghdadDateTime(item.savedAt).date} · ${formatBaghdadDateTime(item.savedAt).time}`}</p></div><div className="flex gap-2"><button type="button" onClick={() => resumeInvoice(item)} className="pos-checkout px-3 py-2 text-xs">{features.orders ? 'فتح الطلب' : 'استئناف الفاتورة'}</button><button type="button" onClick={() => deleteSuspended(item.id)} className="pos-ghost px-3 py-2 text-xs font-bold text-rose-300">حذف</button></div></div></div>)}</div>}</div></div>, document.body)}
        </aside>
      </div>
      <div className="mt-4 hidden flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs text-slate-500 lg:flex"><span><kbd className="pos-kbd-dark">F2</kbd> إتمام البيع</span><span><kbd className="pos-kbd-dark">F4</kbd> البحث</span><span><kbd className="pos-kbd-dark">F8</kbd> {words.hold}</span>{allowDiscount&&<span><kbd className="pos-kbd-dark">F7</kbd> الخصم</span>}<span><kbd className="pos-kbd-dark">F9</kbd> حفظ وطباعة</span><span><kbd className="pos-kbd-dark">Esc</kbd> إغلاق</span><span>جهاز الباركود يضيف المنتج للفاتورة مباشرة</span></div>
    </div>
    </MotionConfig>
  );
}
