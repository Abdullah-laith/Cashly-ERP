'use client';
import HelpTip from '@/components/HelpTip';
import { SALES_ONLY } from '@/lib/old-debt';

import {Exchange} from '@/components/invoices/Exchange';
import {CorrectionDialog, ReviewQueue} from '@/components/invoices/Corrections';
import { friendlyError } from '@/lib/friendly-error';
import { currencyDecimals, formatMoney, getSystemCurrency, useCurrencySubscription } from '@/lib/currency';
import { useCallback, useState, useEffect, useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Trash2, Search, Download, FileText, Printer, RotateCcw, PackageCheck, Pencil, Plus, Minus, Eye, MoreVertical, MessageCircle } from 'lucide-react';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast-provider';
import { Badge } from '@/components/ui/badge';
import { useOrganization } from '@/components/organization-provider';
import { PaymentMark } from '@/components/PaymentMethod';
import { methodKeys } from '@/lib/payment-methods';
import { isDebtSale, type Parts } from '@/lib/split-payment';
import { lineTotal, qtyLabel, qtyStep, roundQty } from '@/lib/quantity';
import type { Installment } from '@/lib/installments';
import { printInvoicePDF, printReportPDF, paymentMethodLabel, type InvoiceData, type ReportData } from '@/lib/print-engine';
import { PeriodNavigator, localDateKey, periodRange } from '@/components/ui/PeriodNavigator';
import { formatBaghdadDateTime } from '@/lib/date-format';
import { EmptyState, TableSkeleton } from '@/components/ui/EmptyState';
import { shareInvoiceViaWhatsApp } from '@/lib/whatsapp-invoice';
import { soundEngine } from '@/lib/sound-engine';
import { exportToExcel } from '@/lib/export-excel';
import { CurrencyInput } from '@/components/ui/CurrencyInput';
import { invoiceAccess } from '@/lib/staff-access';
import { useUndoToast } from '@/components/ui/UndoToastProvider';
import { getCached, setCached, invalidateCache } from '@/src/lib/fast-cache';
import { isMonthKey, monthKeyToDate } from '@/lib/month-selection';
import { useSharedPeriod } from '@/lib/use-shared-period';
import { catalogPages, rowsOfInvoices } from '@/lib/catalog-pages';
import { orderLabel, storeWords } from '@/lib/business-profiles';


interface Product {
  productId?: string;
  name: string;
  quantity: number;
  qty?: number;
  price?: number;
  by_weight?: boolean;
}

interface Invoice {
  user_id?:string;
  payment_currency?: string | null; exchange_rate?: number | null;
  id: string;
  customer_name: string;
  customer_phone: string | null;
  total_amount: number;
  remaining_debt?: number | null;
  created_at: string;
  deleted_at: string | null;
  payment_type: 'نقدي' | 'آجل';
  payment_method?: string | null;
  payments?: Parts | null;
  installments?: Installment[] | null;
  notes?: string | null;
  items: Product[];
  invoice_number?: string | null;
  customer_type?: 'online' | 'in_store' | null;
  order_type?: string | null;
  table_no?: string | null;
  subtotal_amount?: number | null;
  discount_amount?: number | null;
  discount_mode?: 'amount' | 'percent' | null;
  shipping_amount?: number | null;
  status?: 'paid' | 'returned' | string | null;
  warehouse_id?: string | null;
  return_reason?: string | null;
  return_note?: string | null;
  returned_at?: string | null;
  stock_restored?: boolean | null;
  warehouse_name?: string | null;
  cost_total?: number;
  profit_total?: number;
}

const paid = (invoice: Invoice) => Math.max(0, Number(invoice.total_amount || 0) - Number(invoice.remaining_debt || 0));
/** What printing and WhatsApp need to show how it was paid. */
const howPaid = (invoice: Invoice) => ({ payments: invoice.payments || undefined, installments: invoice.installments || undefined, paid: paid(invoice), remaining: Number(invoice.remaining_debt || 0) });

export default function SalesHistoryPage() {
  useCurrencySubscription();
  const { showToast, toast } = useToast();
  const { organization, organizationId, user, profile, can } = useOrganization();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [methodFilter, setMethodFilter] = useState('all');
  const [previewInvoice, setPreviewInvoice] = useState<Invoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [exchange,swap]=useState<Invoice|null>(null);
  const [confirmReturn, setConfirmReturn] = useState<string | null>(null);
  const [returning, setReturning] = useState(false);
  const [returnReady, setReturnReady] = useState(false);
  const [returnReason, setReturnReason] = useState('الزبون لم يرد / مغلق');
  const [returnNote, setReturnNote] = useState('');
  const [restoreStock, setRestoreStock] = useState(true);
  const [returnItems, setReturnItems] = useState<Array<{ id: string; name: string; quantity: number; price: number; returnQty: number; by_weight: boolean }>>([]);
  const [editingInvoice, setEditingInvoice] = useState<Invoice | null>(null);
  const [editItems, setEditItems] = useState<Product[]>([]);
  // The server recomputes the subtotal from the stored line prices; show the same number here.
  const decimals = currencyDecimals();
  const editSubtotal = editItems.reduce((sum, item) => sum + lineTotal(Number(item.price || 0), item.quantity, decimals), 0);
  const [editForm, setEditForm] = useState({ customer_name: '', customer_phone: '', customer_type: 'in_store', notes: '', subtotal_amount: '0', discount_amount: '0', discount_mode: 'amount', shipping_amount: '0', payment_type: 'cash' });
  const [savingEdit, setSavingEdit] = useState(false);
  const [periodSelection, setPeriodSelection] = useSharedPeriod();
  const [correction,correct]=useState<Invoice|null>(null);
  const { full: fullEdit, direct, canCorrect } = invoiceAccess(profile, user?.id);
  const correctionAllowed = !!correction && canCorrect(correction);
  useEffect(() => {
    if (!fullEdit) setEditingInvoice(null);
    if (!correctionAllowed) correct(null);
  }, [fullEdit, correctionAllowed, user?.id]);
  // Deleting an invoice never grants edit access.
  const canDelete = can('delete_records');
  const canReturn = can('manage_returns');
  const canViewCosts = can('view_cost_prices');
  const canViewProfits = can('view_dashboard_profits');
  const { showUndo } = useUndoToast();
  const searchParams = useSearchParams();

  useEffect(() => {
    const q0 = searchParams.get('q');
    if (q0) setSearchTerm(q0);
    const period = searchParams.get('period');
    const month = searchParams.get('month');
    const date = searchParams.get('date');
    const from = searchParams.get('from');
    const to = searchParams.get('to');
    if (period === 'today') {
      const selectedDate = date || localDateKey();
      setPeriodSelection(current => ({ ...current, mode: 'daily', date: selectedDate, startDate: selectedDate, endDate: selectedDate }));
    } else if (period === 'custom' && from && to) setPeriodSelection(current => ({ ...current, mode: 'custom', startDate: from, endDate: to }));
    else if (month && isMonthKey(month)) setPeriodSelection(current => ({ ...current, mode: 'monthly', month, date: `${month}-01`, startDate: `${month}-01`, endDate: `${monthKeyToDate(month).getFullYear()}-${String(monthKeyToDate(month).getMonth() + 1).padStart(2, '0')}-${new Date(monthKeyToDate(month).getFullYear(), monthKeyToDate(month).getMonth() + 1, 0).getDate()}` }));
    else if (period === 'all') setPeriodSelection(current => ({ ...current, mode: 'all' }));
  }, [searchParams, setPeriodSelection]);

  const range = useMemo(() => periodRange(periodSelection), [periodSelection]);
  const startDateIso = range?.start.toISOString() ?? '';
  const endDateIso = range?.end.toISOString() ?? '';

  const fetchSeq = useRef(0);
  const fetchInvoices = useCallback(async () => {
    const seq = ++fetchSeq.current;
    const cacheKey = `sales:${organizationId}:${user?.id}:${canViewCosts}:${canViewProfits}:${startDateIso}:${endDateIso}`;
    const cached = getCached<Invoice[]>(cacheKey);
    if (cached && cached.every(row => 'warehouse_name' in row && 'cost_total' in row)) { setInvoices(cached); setLoading(false); }
    else setLoading(true);
    setFailed(false);
    try {
      const { data, error } = await catalogPages<any>((a, b) => {
        const query = supabase.from('invoices').select('*').is('deleted_at', null).or(SALES_ONLY);
        return (startDateIso && endDateIso ? query.gte('created_at', startDateIso).lte('created_at', endDateIso) : query).order('created_at', { ascending: false }).order('id').range(a, b);
      });
      if (seq !== fetchSeq.current) return;

      if (error) {
        console.error('Failed to fetch sales invoices:', error.message);
        setFailed(true);
        showToast(`تعذر تحميل سجل المبيعات: ${friendlyError(error)}`);
      } else if (data) {
        // create_sale_atomic stores 'cash' / 'credit'; this page compares against the Arabic labels.
        const rows = (data as Array<Omit<Invoice, 'payment_type'> & { payment_type: string }>).map(row => ({ ...row, payment_type: isDebtSale(row) ? 'آجل' : 'نقدي' })) as Invoice[];
        const warehouseIds = Array.from(new Set(rows.map(row => row.warehouse_id).filter(Boolean)));
        const [{ data: warehouses }, { data: itemRows, error: itemError }] = await Promise.all([
          warehouseIds.length ? supabase.from('warehouses').select('id, name').in('id', warehouseIds) : { data: [] },
          canViewCosts || canViewProfits ? rowsOfInvoices<{ invoice_id: string; quantity: number; cost_price: number | null }>(rows.map(row => row.id), (ids, a, b) => supabase.from('invoice_items_costed').select('id, invoice_id, quantity, cost_price').in('invoice_id', ids).order('id').range(a, b)) : { data: [], error: null },
        ]);
        // A missing cost would show as extra profit, so stop instead.
        if (itemError) throw itemError;
        const warehouseNames = new Map((warehouses || []).map((warehouse: { id: string; name: string }) => [warehouse.id, warehouse.name]));
        const costs = new Map<string, number>();
        for (const item of itemRows || []) costs.set(item.invoice_id, (costs.get(item.invoice_id) || 0) + Number(item.cost_price || 0) * Number(item.quantity || 0));
        // Same rule as the reports: the posted total already has the discount, and delivery is not goods.
        const profitOf = (row: Invoice) => Math.max(0, Number(row.total_amount || 0) - Number(row.shipping_amount || 0)) - (costs.get(row.id) || 0);
        const enriched = rows.map(row => ({ ...row, warehouse_name: row.warehouse_id ? warehouseNames.get(row.warehouse_id) || 'مخزن غير معروف' : 'غير محدد', cost_total: canViewCosts ? costs.get(row.id) || 0 : undefined, profit_total: canViewProfits ? profitOf(row) : undefined }));
        // A newer period selection started its own load; drop this stale result.
        if (seq !== fetchSeq.current) return;
        setCached(cacheKey, enriched);
        setInvoices(enriched);
      }
    } catch (error) {
      console.error('Unexpected error fetching sales invoices:', error);
      if (seq === fetchSeq.current) { setFailed(true); showToast(`تعذر تحميل سجل المبيعات: ${friendlyError(error)}`); }
    } finally {
      if (seq === fetchSeq.current) setLoading(false);
    }
  }, [startDateIso, endDateIso, showToast, organizationId, user?.id, canViewCosts, canViewProfits]);

  useEffect(() => {
    void fetchInvoices();
  }, [fetchInvoices]);

  const loadReturnItems = async (id: string) => {
    setReturnItems([]); setReturnReady(false);
    const { data, error } = await supabase.from('invoice_items').select('id, quantity, price, products(name, by_weight)').eq('invoice_id', id);
    if (error) { toast.error(`تعذر تحميل أصناف الفاتورة: ${friendlyError(error)}`); return; }
    setReturnReady(true);
    setReturnItems(((data || []) as unknown as Array<{ id: string; quantity: number; price: number; products: { name?: string | null; by_weight?: boolean | null } | null }>).map(row => ({ id: row.id, by_weight: Boolean(row.products?.by_weight) || !Number.isInteger(Number(row.quantity || 0)), name: row.products?.name || 'منتج', quantity: Number(row.quantity || 0), price: Number(row.price || 0), returnQty: Number(row.quantity || 0) })));
  };
  const returnTarget = invoices.find(invoice => invoice.id === confirmReturn);
  const refundDue = returnTarget ? paid(returnTarget) : 0;
  const partialReturn = returnItems.length > 0 && returnItems.some(item => item.returnQty < item.quantity);

  const returnInvoice = async (id: string) => {
    if (returning) return;
    const reason = `${returnReason}${returnNote ? ` — ${returnNote}` : ''}`;
    const chosen = returnItems.filter(item => item.returnQty > 0);
    if (partialReturn && chosen.length === 0) { toast.error('اختر كمية واحدة على الأقل للإرجاع'); return; }
    setReturning(true);
    // Some quantities only: the database refunds them (debt first, then cash) and keeps the invoice open.
    const { error } = partialReturn
      ? await supabase.rpc('return_invoice_items_atomic', { p_invoice_id: id, p_items: chosen.map(item => ({ item_id: item.id, quantity: item.returnQty, was: item.quantity })), p_reason: reason, p_restore_stock: restoreStock })
      : await supabase.rpc('return_invoice_atomic', { p_invoice_id: id, p_reason: reason, p_restore_stock: restoreStock });
    if (!error && partialReturn) {
      showToast('تم الإرجاع الجزئي وتعديل الفاتورة');
      soundEngine.playDelete();
      invalidateCache('sales'); invalidateCache('products'); invalidateCache('dashboard');
      setConfirmReturn(null); setReturnNote(''); setRestoreStock(true); setReturning(false);
      await fetchInvoices();
      return;
    }
    if (error) {
      soundEngine.playError();
      toast.error(`فشل إرجاع الفاتورة: ${friendlyError(error)}`);
    }
    else {
      showToast(restoreStock ? 'تم إرجاع الطلب وإعادة الكميات للمخزن' : 'تم تسجيل الطلب الراجع دون إعادة المخزون');
      soundEngine.playDelete();
      invalidateCache('sales');
      invalidateCache('returns');
      invalidateCache('products');
      invalidateCache('dashboard');
      setInvoices(prev => prev.map(invoice => invoice.id === id ? { ...invoice, status: 'returned', remaining_debt: 0, return_reason: returnReason, return_note: returnNote || null, returned_at: new Date().toISOString(), stock_restored: restoreStock } : invoice));
      setConfirmReturn(null);
      setReturnNote('');
      setRestoreStock(true);
    }
    setReturning(false);
  };

  const deleteInvoice = async (id: string) => {
    try {
      const response = await supabase.rpc('soft_delete_invoice_atomic', { p_invoice_id: id });

      if (response.error) {
        toast.error(`فشل الحذف: ${friendlyError(response.error)}`);
      } else if (!response.data) {
        toast.error('لم يتم الحذف: لا توجد صلاحية أو الفاتورة محذوفة مسبقاً');
      } else {
        const deleted = invoices.find(invoice => invoice.id === id);
        showToast('تم نقل الفاتورة إلى سلة المحذوفات');
        invalidateCache('sales');
        invalidateCache('dashboard');
        setInvoices(prev => prev.filter(inv => inv.id !== id));
        showUndo(`تم نقل الفاتورة ${deleted?.invoice_number || id.slice(0, 8)} إلى سلة المحذوفات`, async () => {
          const { error } = await supabase.rpc('restore_invoice_atomic', { p_invoice_id: id });
          if (error) { showToast(`فشل التراجع: ${friendlyError(error)}`); return; }
          await fetchInvoices();
        });
      }
    } catch (err) {
      toast.error(friendlyError(err));
    } finally {
      setConfirmDelete(null);
    }
  };

  const filteredInvoices = useMemo(() => {
    const rawSearch = searchTerm.trim().toLowerCase();
    const numericSearch = rawSearch.replace(/^inv[-\s#]*/i, '').replace(/^0+/, '');
    return invoices.filter(inv => {
      if (methodFilter !== 'all' && (inv.payment_method || 'cash') !== methodFilter && !inv.payments?.[methodFilter]) return false;
      const invoiceNumber = (inv.invoice_number || '').toLowerCase();
      const invoiceDigits = invoiceNumber.replace(/^inv[-\s#]*/i, '').replace(/^0+/, '');
      return (inv.customer_name || '').toLowerCase().includes(rawSearch) ||
        Boolean(inv.customer_phone?.includes(searchTerm.trim())) ||
        invoiceNumber.includes(rawSearch) ||
        (numericSearch.length > 0 && invoiceDigits === numericSearch);
    });
  }, [invoices, searchTerm, methodFilter]);
  const pageSize = 30;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(filteredInvoices.length / pageSize));
  const paginatedInvoices = filteredInvoices.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPage(1); }, [searchTerm, methodFilter, startDateIso, endDateIso]);

  // Returned invoices stay listed (badge «مرتجعة») but are not sales, matching the dashboard and reports.
  const activeInvoices = filteredInvoices.filter(inv => inv.status !== 'returned');
  const exportSales = () => {
    soundEngine.playPrint();
    const sum = (pick: (inv: Invoice) => number) => activeInvoices.reduce((total, inv) => total + pick(inv), 0);
    const columns = [{ header: 'رقم الفاتورة', key: 'invoice' }, { header: 'التاريخ والوقت', key: 'date' }, { header: 'العميل', key: 'customer' }, { header: 'رقم الهاتف', key: 'phone' }, { header: 'نوع الدفع', key: 'type' }, { header: 'طريقة الدفع', key: 'method' }, { header: 'الحالة', key: 'status' }, ...(canViewCosts ? [{ header: 'التكلفة', key: 'cost', numeric: true }] : []), ...(canViewProfits ? [{ header: 'ربح الفاتورة', key: 'profit', numeric: true }] : []), { header: 'الإجمالي', key: 'total', numeric: true }];
    const rows = filteredInvoices.map(inv => ({ invoice: inv.invoice_number || inv.id, date: new Date(inv.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Baghdad' }), customer: inv.customer_name || 'عميل نقدي', phone: inv.customer_phone || '', type: inv.payment_type === 'آجل' ? 'آجل' : 'نقدي', method: paymentMethodLabel(inv.payment_method), status: inv.status === 'returned' ? 'مرتجعة' : inv.payment_type === 'آجل' ? 'آجل' : 'مدفوعة', cost: Number(inv.cost_total || 0), profit: Number(inv.profit_total || 0), total: Number(inv.total_amount || 0) }));
    void exportToExcel({ fileName: 'sales_report.xlsx', sheetName: 'سجل المبيعات', title: 'تقرير سجل المبيعات', storeName: organization.business_name, columns, rows, summaryRow: { invoice: 'الإجمالي', cost: sum(inv => Number(inv.cost_total || 0)), profit: sum(inv => Number(inv.profit_total || 0)), total: sum(inv => Number(inv.total_amount || 0)) } });
  };

  const loadInvoiceLines = async (invoice: Invoice) => {
    const { data } = await supabase.from('invoice_items').select('product_id, quantity, price, products(name, by_weight)').eq('invoice_id', invoice.id);
    return (data || []).map((item: any) => {
      const product = Array.isArray(item.products) ? item.products[0] : item.products;
      return { productId: item.product_id, name: product?.name || 'مبيعات عامة', quantity: Number(item.quantity || 0), qty: Number(item.quantity || 0), price: Number(item.price || 0), weight: Boolean(product?.by_weight), total: lineTotal(Number(item.price || 0), Number(item.quantity || 0), decimals) };
    });
  };

  const openEdit = async (invoice: Invoice) => {
    if (!fullEdit || invoice.status === 'returned') return;
    const { data, error } = await supabase.from('invoice_items').select('product_id, quantity, price, products(name, by_weight)').eq('invoice_id', invoice.id);
    if (error) { showToast(`تعذر فتح الفاتورة: ${friendlyError(error)}`); return; }
    const items = (data || []).map((item: any) => ({ productId: item.product_id, name: Array.isArray(item.products) ? item.products[0]?.name || 'مبيعات عامة' : item.products?.name || 'مبيعات عامة', quantity: Number(item.quantity || 0), price: Number(item.price || 0), by_weight: Boolean((Array.isArray(item.products) ? item.products[0] : item.products)?.by_weight) || !Number.isInteger(Number(item.quantity || 0)) }));
    setEditingInvoice(invoice); setEditItems(items); setEditForm({ customer_name: invoice.customer_name || '', customer_phone: invoice.customer_phone || '', customer_type: invoice.customer_type || 'in_store', notes: invoice.notes||'', subtotal_amount: String(invoice.subtotal_amount ?? invoice.total_amount ?? 0), discount_amount: String(invoice.discount_amount || 0), discount_mode: invoice.discount_mode || 'amount', shipping_amount: String(invoice.shipping_amount || 0), payment_type: invoice.payments || invoice.payment_type === 'آجل' ? 'credit' : 'cash' });
  };

  const saveEdit = async () => {
    if (!fullEdit || !editingInvoice || savingEdit || editItems.some(item => !item.productId || item.quantity <= 0)) return;
    setSavingEdit(true);
    const payload = { ...editForm, subtotal_amount: editSubtotal, discount_amount: Number(editForm.discount_amount) || 0, shipping_amount: Number(editForm.shipping_amount) || 0, items: editItems.map(item => ({ product_id: item.productId, quantity: item.quantity, price: item.price })) };
    const { data, error } = await supabase.rpc('edit_invoice_atomic', { p_invoice_id: editingInvoice.id, p_payload: payload });
    if (error) { showToast(`فشل تعديل الفاتورة: ${friendlyError(error)}`); soundEngine.playError(); setSavingEdit(false); return; }
    setInvoices(current => current.map(invoice => invoice.id === editingInvoice.id ? { ...invoice, ...(data as Partial<Invoice>), payment_type: isDebtSale(data) ? 'آجل' : 'نقدي' } : invoice));
    setEditingInvoice(null); setSavingEdit(false); soundEngine.playSave(); showToast('تم تعديل الفاتورة بنجاح');
  };

  const printSingleInvoice = async (invoice: Invoice) => {
    const subtotal = Number(invoice.subtotal_amount ?? invoice.total_amount ?? 0);
    const discount = Number(invoice.discount_amount ?? 0);
    const lines = await loadInvoiceLines(invoice);
    const invoiceForPrint: InvoiceData = {
      invoiceNumber: invoice.invoice_number || invoice.id.slice(0, 8), createdAt: invoice.created_at,
      customerName: invoice.customer_name || 'عميل نقدي', customerPhone: invoice.customer_phone || undefined,
      customerType: invoice.customer_type || 'in_store', orderType: invoice.order_type, tableNo: invoice.table_no, paymentType: invoice.payment_type === 'آجل' ? 'credit' : 'cash',
      paymentMethod: invoice.payment_method, notes: invoice.notes || undefined, ...howPaid(invoice),
      lines: lines.length ? lines : (invoice.items || []).map(item => ({ name: item.name, qty: Number(item.quantity || 0), price: Number(item.quantity ? item.price || 0 : 0) })),
      returnReason: invoice.status === 'returned' ? invoice.return_reason || 'غير محدد' : undefined,
      returnNote: invoice.status === 'returned' ? invoice.return_note || undefined : undefined,
      returnedAt: invoice.status === 'returned' ? invoice.returned_at || undefined : undefined,
      subtotal, discount: invoice.discount_mode === 'percent' && subtotal > 0 ? (discount / subtotal) * 100 : discount,
      discountMode: invoice.discount_mode || 'amount', shipping: Number(invoice.shipping_amount || 0), total: Number(invoice.total_amount || 0), currency: getSystemCurrency(), paymentCurrency: invoice.payment_currency, exchangeRate: invoice.exchange_rate, rateCurrency: organization.secondary_currency,
    };
    await printInvoicePDF(invoiceForPrint, organization);
  };

  const exportToPDF = async () => {
    const total = filteredInvoices.filter(invoice => invoice.status !== 'returned').reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
    const report: ReportData = {
      title: 'تقرير المبيعات', period: periodSelection.mode === 'all' ? 'كل الفترات' : periodSelection.mode === 'daily' ? periodSelection.date : periodSelection.mode === 'monthly' ? periodSelection.month : periodSelection.mode === 'yearly' ? String(periodSelection.year) : `${periodSelection.startDate} — ${periodSelection.endDate}`, organization,
      columns: [{ label: 'التاريخ', key: 'date' }, { label: 'العميل', key: 'customer' }, { label: 'الإجمالي', key: 'total', align: 'left' }],
      rows: filteredInvoices.filter(invoice => invoice.status !== 'returned').map(invoice => ({ date: formatBaghdadDateTime(invoice.created_at).date, customer: invoice.customer_name || '-', total: `${formatMoney(Number(invoice.total_amount || 0))}` })),
      totalLabel: 'المجموع الكلي', totalValue: `${formatMoney(total)}`,
    };
    await printReportPDF(report);
  };


  return (
    <div className="w-full min-h-screen space-y-6 bg-transparent p-4 text-slate-100 md:p-6 lg:p-8">
      <ReviewQueue saved={fetchInvoices}/>
      {correctionAllowed && correction && <CorrectionDialog key={String(direct)} invoice={correction} direct={direct} close={()=>correct(null)} saved={fetchInvoices}/>}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div><div className="flex items-center gap-1"><h1 className="text-2xl font-bold text-slate-100">{storeWords(organization).sales}</h1><HelpTip title="سجل المبيعات">افتح قائمة الفاتورة لاختيار التعديل أو الاستبدال أو الإرجاع حسب صلاحيتك. إذا تطلّب التعديل موافقة، تبقى الفاتورة الأصلية كما هي لحين اعتماد الطلب.</HelpTip></div><p className="mt-1 text-sm text-slate-400">كل الفواتير والحركات في شاشة واحدة واسعة.</p></div>
        <div className="flex flex-wrap items-center gap-2"><Button variant="outline" onClick={exportSales}><Download className="w-4 h-4" /> تصدير Excel</Button><Button variant="outline" onClick={exportToPDF}><FileText className="w-4 h-4" /> تحميل PDF</Button></div>
        <select value={methodFilter} onChange={e => setMethodFilter(e.target.value)} aria-label="طريقة الدفع" className="h-9 rounded-xl border border-white/[0.07] bg-[#141417] px-3 text-sm text-slate-200"><option value="all">طريقة الدفع: الكل</option>{methodKeys.map(key => <option key={key} value={key}>{paymentMethodLabel(key)}</option>)}<option value="split">{paymentMethodLabel('split')}</option></select>
        <div className="relative w-full sm:w-72">

          <Search className="absolute right-3 top-3 w-4 h-4 text-slate-400" />
          <Input
            placeholder="بحث برقم الفاتورة أو العميل أو الهاتف..."
            className="pl-4 pr-10 bg-[#141417] border-white/[0.07]"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4"><Card><CardContent className="p-4"><p className="text-xs text-slate-400">إجمالي المبيعات</p><p className="mt-1 tabular-nums text-lg font-bold text-orange-300">{formatMoney(activeInvoices.reduce((sum, inv) => sum + Number(inv.total_amount || 0), 0))}</p></CardContent></Card>{canViewProfits && <Card><CardContent className="p-4"><p className="text-xs text-slate-400">إجمالي الأرباح</p><p className="mt-1 tabular-nums text-lg font-bold text-emerald-300">{formatMoney(activeInvoices.reduce((sum, inv) => sum + Number(inv.profit_total || 0), 0))}</p></CardContent></Card>}<Card><CardContent className="p-4"><p className="text-xs text-slate-400">عدد الفواتير</p><p className="mt-1 tabular-nums text-lg font-bold">{filteredInvoices.length.toLocaleString('en-US')}</p></CardContent></Card><Card><CardContent className="p-4"><p className="text-xs text-slate-400">الفواتير الآجلة</p><p className="mt-1 tabular-nums text-lg font-bold text-amber-300">{filteredInvoices.filter(inv => inv.payment_type === 'آجل').length.toLocaleString('en-US')}</p></CardContent></Card></div>
      <PeriodNavigator value={periodSelection} onChange={setPeriodSelection} />

      <Card className="bg-[#141417] border border-white/[0.07] rounded-2xl overflow-hidden shadow-xl">
        <CardContent className="p-0">
          {loading ? (
            <TableSkeleton />
          ) : failed && !invoices.length ? (
            <EmptyState title="تعذر تحميل المبيعات" description="تحقق من الإنترنت ثم أعد المحاولة. فواتيرك محفوظة." actionLabel="إعادة المحاولة" onAction={() => void fetchInvoices()} />
          ) : filteredInvoices.length === 0 ? (
            <EmptyState title="لا توجد مبيعات بعد" description="ستظهر الفواتير هنا بعد إتمام أول عملية بيع." actionLabel="إنشاء أول فاتورة" onAction={() => { window.location.href = '/dashboard/invoicing'; }} />
          ) : (
            <div className="overflow-x-auto"><Table className="w-full min-w-[1180px] table-auto tabular-nums">
              <TableHeader>
                <TableRow className="border-white/[0.07] hover:bg-transparent">
                  <TableHead className="text-right px-4 py-4 text-slate-400">التاريخ والوقت</TableHead>
                  <TableHead className="text-right px-4 py-4 text-slate-400">رقم الفاتورة</TableHead>
                  <TableHead className="text-right px-4 py-4 text-slate-400">العميل</TableHead>
                  <TableHead className="text-right px-4 py-4 text-slate-400">المخزن</TableHead>
                  <TableHead className="text-right px-4 py-4 text-slate-400">الدفع / الحالة</TableHead>
                  {canViewCosts && <TableHead className="text-right px-4 py-4 text-slate-400">التكلفة</TableHead>}
                  {canViewProfits && <TableHead className="text-right px-4 py-4 text-slate-400">ربح الفاتورة</TableHead>}
                  <TableHead className="text-right px-4 py-4 text-slate-400">الإجمالي</TableHead>
                  <TableHead className="text-right px-4 py-4 text-slate-400">إجراءات</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paginatedInvoices.map((inv) => (
                  <TableRow key={inv.id} className={`border-white/[0.07] ${inv.status === 'returned' ? 'border-r-4 border-rose-500 bg-rose-500/15 hover:bg-rose-500/15' : 'hover:bg-[#18181B]'}`}>
                    <TableCell className="text-right px-4 py-4 text-sm"><span className="block">{formatBaghdadDateTime(inv.created_at).date}</span><span className="mt-1 block text-xs text-slate-400">{formatBaghdadDateTime(inv.created_at).time}</span></TableCell>
                    <TableCell className="text-right px-4 py-4 font-bold text-orange-300">{inv.invoice_number || inv.id.slice(0, 8)}{inv.order_type && <span className="mt-1 block text-xs font-normal text-slate-400">{orderLabel(inv.order_type, inv.table_no)}</span>}</TableCell>
                    <TableCell className="text-right px-4 py-4 font-medium">{inv.customer_name || 'عميل نقدي'}<span className="mt-1 block text-xs text-slate-400">{inv.customer_phone || 'بدون هاتف'}</span></TableCell>
                    <TableCell className="text-right px-4 py-4"><Badge variant="secondary">{inv.warehouse_name || 'غير محدد'}</Badge></TableCell>
                    <TableCell className="text-right px-4 py-4"><div className="inline-flex items-center gap-1.5 whitespace-nowrap">{inv.status === 'returned' ? <span className="rounded-md border border-rose-500/25 bg-rose-500/15 px-2 py-0.5 text-xs text-rose-400">مرتجعة</span> : inv.payment_type === 'آجل' ? <span className="rounded-md border border-orange-500/25 bg-orange-500/15 px-2 py-0.5 text-xs text-orange-400">آجل</span> : <span className="rounded-md border border-emerald-500/25 bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-400">مدفوعة</span>}<PaymentMark method={inv.payment_method} /></div></TableCell>
                    {canViewCosts && <TableCell className="text-right px-4 py-4 font-semibold text-slate-300">{formatMoney(Number(inv.cost_total || 0))}</TableCell>}
                    {canViewProfits && <TableCell className={`text-right px-4 py-4 font-bold ${Number(inv.profit_total || 0) >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{formatMoney(Number(inv.profit_total || 0))}</TableCell>}
                    <TableCell className={`text-right px-4 py-4 font-bold ${inv.status === 'returned' ? 'text-rose-300 line-through decoration-rose-300' : 'text-[#10B981]'}`}>{formatMoney(Number(inv.total_amount))}</TableCell>
                    <TableCell className="text-right px-4 py-4"><div className="flex items-center gap-1.5">
                      <Button variant="ghost" size="sm" onClick={() => setPreviewInvoice(inv)} className="h-8 w-8 border border-white/[0.07] bg-[#09090B]/60 p-0 text-slate-300 hover:bg-[#18181B] hover:text-orange-300" title="معاينة التفاصيل" aria-label="معاينة التفاصيل"><Eye className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="sm" onClick={() => printSingleInvoice(inv)} className="h-8 w-8 border border-white/[0.07] bg-[#09090B]/60 p-0 text-slate-300 hover:bg-[#18181B] hover:text-orange-300" title="طباعة الفاتورة" aria-label="طباعة الفاتورة"><Printer className="h-4 w-4" /></Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="h-8 w-8 border border-white/[0.07] bg-[#09090B]/60 p-0 text-slate-300 hover:bg-[#18181B] hover:text-orange-300" title="المزيد" aria-label="المزيد" />}><MoreVertical className="h-4 w-4" /></DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52 border border-white/[0.07] bg-[#141417] text-slate-200" dir="rtl">
                          <DropdownMenuItem onClick={async () => { const lines = await loadInvoiceLines(inv); shareInvoiceViaWhatsApp({ invoiceNumber: inv.invoice_number || inv.id.slice(0, 8), createdAt: inv.created_at, customerName: inv.customer_name || 'عميل نقدي', customerPhone: inv.customer_phone || undefined, customerType: inv.customer_type || 'in_store', orderType: inv.order_type, tableNo: inv.table_no, paymentMethod: inv.payment_method, paymentType: inv.payment_type === 'آجل' ? 'credit' : 'cash', ...howPaid(inv), lines: lines.length ? lines : (inv.items || []).map(item => ({ name: item.name, qty: Number(item.quantity || 0), price: Number(item.price || 0) })), subtotal: Number(inv.subtotal_amount ?? inv.total_amount ?? 0), discount: Number(inv.discount_amount || 0), discountMode: inv.discount_mode || 'amount', shipping: Number(inv.shipping_amount || 0), total: Number(inv.total_amount || 0), currency: getSystemCurrency(), paymentCurrency: inv.payment_currency, exchangeRate: inv.exchange_rate, rateCurrency: organization.secondary_currency }, organization); }}><MessageCircle className="h-4 w-4" /> إرسال واتساب</DropdownMenuItem>
                          {canCorrect(inv) && <DropdownMenuItem onClick={()=>correct(inv)}><Pencil className="h-4 w-4" /> {direct?'تعديل فاتورتي':'طلب تصحيح'}</DropdownMenuItem>}
                          {fullEdit && inv.status !== 'returned' && <DropdownMenuItem onClick={() => void openEdit(inv)}><Pencil className="h-4 w-4" /> تعديل الفاتورة</DropdownMenuItem>}
                          {canReturn && can('pos_sell') && inv.payment_type==='نقدي' && !inv.payments && !Number(inv.remaining_debt) && inv.status!=='returned' && inv.warehouse_id && <DropdownMenuItem onClick={()=>swap(inv)}><RotateCcw className="h-4 w-4"/> استبدال منتج</DropdownMenuItem>}
                          {canReturn && inv.status !== 'returned' && <DropdownMenuItem onClick={() => { setConfirmReturn(inv.id); setReturnReason('الزبون لم يرد / مغلق'); setRestoreStock(true); void loadReturnItems(inv.id); }}><RotateCcw className="h-4 w-4" /> إرجاع الفاتورة</DropdownMenuItem>}
                          {canDelete && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(inv.id)} className="text-rose-300"><Trash2 className="h-4 w-4" /> حذف الفاتورة</DropdownMenuItem></>}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          )}
          {filteredInvoices.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] px-4 py-3 text-sm text-slate-400"><span>عرض {Math.min(page * pageSize, filteredInvoices.length)} من أصل {filteredInvoices.length}</span><div className="flex items-center gap-2"><Button variant="outline" size="sm" data-pagination disabled={page <= 1} onClick={() => setPage(current => current - 1)}>السابق</Button><span>صفحة {page} من {pageCount}</span><Button variant="outline" size="sm" data-pagination disabled={page >= pageCount} onClick={() => setPage(current => current + 1)}>التالي</Button></div></div>}
        </CardContent>
      </Card>

      {fullEdit && editingInvoice && <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#18181B]/30 p-4 backdrop-blur-sm"><Card className="max-h-[90vh] w-full max-w-3xl overflow-y-auto bg-[#141417] p-6" dir="rtl"><div className="flex items-center justify-between"><h3 className="text-lg font-bold">تعديل الفاتورة {editingInvoice.invoice_number || ''}</h3><Button variant="ghost" onClick={() => setEditingInvoice(null)}>إلغاء</Button></div><div className="mt-4 grid gap-3 md:grid-cols-2"><Input value={editForm.customer_name} onChange={e => setEditForm({ ...editForm, customer_name: e.target.value })} placeholder="اسم الزبون" /><Input value={editForm.customer_phone} onChange={e => setEditForm({ ...editForm, customer_phone: e.target.value })} placeholder="رقم الهاتف" /><select className="h-9 rounded-xl border border-white/[0.07] px-3" value={editForm.customer_type} onChange={e => setEditForm({ ...editForm, customer_type: e.target.value })}><option value="in_store">زيارة للمحل</option><option value="online">أونلاين</option></select><select className="h-9 rounded-xl border border-white/[0.07] px-3" aria-label="نوع الدفع" disabled={!!editingInvoice.payments} value={editForm.payment_type} onChange={e => setEditForm({ ...editForm, payment_type: e.target.value })}><option value="cash">نقدي</option><option value="credit">{editingInvoice.payments ? 'دفع مقسّم' : 'آجل'}</option></select></div><div className="mt-5 space-y-2"><p className="font-semibold">الأصناف</p>{editItems.map((item, index) => <div key={`${item.productId}-${index}`} className="flex items-center gap-2 rounded-xl bg-[#18181B] p-2"><span className="min-w-0 flex-1 truncate">{item.name}</span><Button type="button" variant="outline" size="icon" aria-label={`إنقاص ${item.name}`} onClick={() => setEditItems(items => items.map((current, i) => i === index ? { ...current, quantity: roundQty(current.quantity - qtyStep(current)) } : current).filter(current => current.quantity > 0))}><Minus className="h-4 w-4" /></Button>{item.by_weight ? <Input type="number" step="0.001" min="0.001" aria-label={`وزن ${item.name} (كغم)`} className="w-24 text-center" value={item.quantity || ''} onChange={e => { const quantity = roundQty(Number(e.target.value) || 0); setEditItems(items => items.map((current, i) => i === index ? { ...current, quantity } : current)); }} /> : <span className="w-10 text-center">{item.quantity}</span>}<Button type="button" variant="outline" size="icon" aria-label={`زيادة ${item.name}`} onClick={() => setEditItems(items => items.map((current, i) => i === index ? { ...current, quantity: roundQty(current.quantity + qtyStep(current)) } : current))}><Plus className="h-4 w-4" /></Button><span className="w-28 text-left">{formatMoney(lineTotal(Number(item.price || 0), item.quantity, decimals))}</span></div>)}</div><div className="mt-5 grid gap-3 md:grid-cols-3"><div className="flex h-10 items-center rounded-md border border-white/[0.07] px-3 text-sm text-slate-300">المجموع الفرعي: {formatMoney(editSubtotal)}</div><CurrencyInput value={editForm.discount_amount} onValueChange={value => setEditForm({ ...editForm, discount_amount: value })} placeholder="الخصم" /><select className="h-9 rounded-xl border border-white/[0.07] px-3" value={editForm.discount_mode} onChange={e => setEditForm({ ...editForm, discount_mode: e.target.value })}><option value="amount">الخصم بالدينار</option><option value="percent">الخصم بالنسبة</option></select><CurrencyInput value={editForm.shipping_amount} onValueChange={value => setEditForm({ ...editForm, shipping_amount: value })} placeholder="أجور التوصيل" /></div><textarea className="mt-3 w-full rounded-xl border border-white/[0.07] p-3" value={editForm.notes} onChange={e => setEditForm({ ...editForm, notes: e.target.value })} placeholder="ملاحظات" /><div className="mt-5 flex justify-end"><Button disabled={savingEdit} onClick={() => void saveEdit()} className="bg-orange-500 text-white hover:bg-orange-600">{savingEdit ? 'جارٍ الحفظ...' : 'حفظ التعديل'}</Button></div></Card></div>}

      {previewInvoice && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => setPreviewInvoice(null)}><Card className="w-full max-w-md bg-[#141417] p-6" dir="rtl" onClick={e => e.stopPropagation()}><h3 className="mb-4 text-lg font-bold">فاتورة {previewInvoice.invoice_number || previewInvoice.id.slice(0, 8)}</h3><dl className="space-y-2 text-sm tabular-nums">{([['العميل', previewInvoice.customer_name || 'عميل نقدي'], ['الهاتف', previewInvoice.customer_phone || '—'], ['التاريخ', `${formatBaghdadDateTime(previewInvoice.created_at).date} ${formatBaghdadDateTime(previewInvoice.created_at).time}`], ['نوع الدفع', previewInvoice.payment_type === 'آجل' ? 'آجل' : 'نقدي'], ['طريقة الدفع', <PaymentMark key="method" method={previewInvoice.payment_method} />], ...(previewInvoice.payments ? Object.entries(previewInvoice.payments).map(([key, value]) => [`منها ${paymentMethodLabel(key)}`, `${formatMoney(Number(value))}`] as const) : []), ...(previewInvoice.installments?.length ? [['الأقساط', `${previewInvoice.installments.length} دفعات، أولها ${previewInvoice.installments[0].due.replaceAll('-', '/')}`] as const] : []), ...(previewInvoice.order_type ? [['نوع الطلب', orderLabel(previewInvoice.order_type, previewInvoice.table_no)] as const] : []), ['المخزن', previewInvoice.warehouse_name || 'غير محدد'], ['المتبقي', `${formatMoney(Number(previewInvoice.remaining_debt || 0))}`], ['الإجمالي', `${formatMoney(Number(previewInvoice.total_amount || 0))}`]] as (readonly [string, React.ReactNode])[]).map(([k, v]) => <div key={k} className="flex justify-between border-b border-white/[0.07] pb-1"><dt className="text-slate-400">{k}</dt><dd className="font-semibold">{v}</dd></div>)}</dl><div className="mt-5 flex justify-end gap-2"><Button variant="outline" onClick={() => void printSingleInvoice(previewInvoice)}><Printer className="h-4 w-4" /> طباعة</Button><Button variant="ghost" onClick={() => setPreviewInvoice(null)}>إغلاق</Button></div></Card></div>}

      {exchange&&canReturn&&can('pos_sell')&&<Exchange invoice={exchange} close={()=>swap(null)} saved={message=>{
        swap(null); showToast(message);
        for(const key of ['sales','products','dashboard','customers'])invalidateCache(key);
        window.dispatchEvent(new Event('cashly-data-changed'));
        void fetchInvoices();
      }}/>}
      {confirmReturn && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#18181B]/30 p-4 backdrop-blur-sm">
          <Card className="w-full max-w-lg border-rose-100 bg-[#141417] p-6 shadow-2xl" dir="rtl">
            <div className="mb-5 flex items-start justify-between gap-3"><div><h3 className="text-lg font-bold text-slate-100">تأشير الطلب كـ راجع</h3><p className="mt-1 text-sm text-slate-400">اختر السبب وحدد طريقة التعامل مع الكميات.</p></div><RotateCcw className="h-6 w-6 text-rose-500" /></div>
            <div className="grid gap-2 sm:grid-cols-2">{['الزبون لم يرد / مغلق', 'رفض الاستلام', 'تغيير رأي', 'عنوان غير واضح', 'تلف / خطأ بالمنتج'].map(reason => <button key={reason} type="button" onClick={() => { setReturnReason(reason); if (reason === 'تلف / خطأ بالمنتج') setRestoreStock(false); }} className={`rounded-xl border px-3 py-2 text-right text-sm transition ${returnReason === reason ? 'border-rose-400 bg-rose-500/15 font-bold text-rose-300' : 'border-white/[0.07] text-slate-300 hover:border-rose-500/40'}`}>{reason}</button>)}</div>
            {!returnReady && <p className="mt-4 text-sm text-slate-400">جاري تحميل أصناف الفاتورة...</p>}{returnItems.length > 0 && <div className="mt-4 space-y-2"><p className="text-sm font-semibold text-slate-300">الكميات المرتجعة {partialReturn && <span className="text-xs font-normal text-orange-300">(إرجاع جزئي)</span>}</p>{returnItems.map((item, index) => <div key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-2"><span className="min-w-0 truncate text-sm text-slate-200">{item.name} <span className="text-xs text-slate-400">· {qtyLabel(item.quantity, item.by_weight)} × {item.price.toLocaleString('en-US')}</span></span>{item.by_weight ? <label className="flex shrink-0 items-center gap-2 text-xs text-slate-400"><Input type="number" step="0.001" min="0" max={item.quantity} aria-label={`الوزن المرتجع من ${item.name}`} className="w-24 text-center text-slate-100" value={item.returnQty} onChange={event => { const returnQty = Math.min(item.quantity, Math.max(0, roundQty(Number(event.target.value) || 0))); setReturnItems(list => list.map((row, i) => i === index ? { ...row, returnQty } : row)); }} />كغم</label> : <span className="flex items-center gap-2"><button type="button" aria-label={`إنقاص ${item.name}`} disabled={item.returnQty <= 0} onClick={() => setReturnItems(list => list.map((row, i) => i === index ? { ...row, returnQty: row.returnQty - 1 } : row))} className="h-7 w-7 rounded-lg border border-white/10 text-slate-200 disabled:opacity-40">−</button><span className="w-6 text-center text-sm font-bold tabular-nums">{item.returnQty}</span><button type="button" aria-label={`زيادة ${item.name}`} disabled={item.returnQty >= item.quantity} onClick={() => setReturnItems(list => list.map((row, i) => i === index ? { ...row, returnQty: row.returnQty + 1 } : row))} className="h-7 w-7 rounded-lg border border-white/10 text-slate-200 disabled:opacity-40">+</button></span>}</div>)}</div>}
            <label className="mt-4 block text-sm font-semibold text-slate-300">ملاحظة اختيارية<textarea value={returnNote} onChange={event => setReturnNote(event.target.value)} rows={3} className="mt-1 w-full rounded-xl border border-white/[0.07] p-3 text-sm outline-none focus:border-rose-400" placeholder="أضف تفاصيل تساعدك لاحقاً..." /></label>
            <label className="mt-4 flex cursor-pointer items-center justify-between rounded-xl border border-white/[0.07] bg-[#18181B] px-3 py-3"><span className="flex items-center gap-2 text-sm font-semibold text-slate-300"><PackageCheck className="h-4 w-4 text-emerald-500" /> إعادة الكميات للمخزن تلقائياً</span><input type="checkbox" checked={restoreStock} onChange={event => setRestoreStock(event.target.checked)} className="h-5 w-5 accent-rose-500" /></label>
            {!partialReturn && refundDue > 0 && <p className="mt-4 rounded-xl border border-orange-500/30 bg-orange-500/10 p-3 text-sm text-orange-200">المبلغ الذي يرجع للزبون: <strong className="tabular-nums">{formatMoney(refundDue)}</strong></p>}
            <div className="mt-6 flex justify-end gap-3"><Button variant="ghost" onClick={() => setConfirmReturn(null)}>إلغاء</Button><Button disabled={returning || !returnReady} className="bg-rose-600 text-white hover:bg-rose-700" onClick={() => void returnInvoice(confirmReturn)}>{returning ? 'جارٍ الحفظ...' : 'تأكيد الإرجاع'}</Button></div>
          </Card>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
          <Card className="bg-[#141417] border-white/[0.07] p-6 w-96 shadow-2xl">
            <h3 className="font-bold text-lg mb-2">تأكيد الحذف</h3>
            <p className="text-slate-400 mb-6">ستُنقل الفاتورة إلى سلة المحذوفات ويمكنك استعادتها لاحقاً.</p>
            <div className="flex gap-3 justify-end">
              <Button variant="ghost" onClick={() => setConfirmDelete(null)}>إلغاء</Button>
              <Button className="bg-red-600 hover:bg-red-700" onClick={() => deleteInvoice(confirmDelete)}>نقل إلى المحذوفات</Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
