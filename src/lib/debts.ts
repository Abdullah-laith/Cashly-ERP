import { catalogPages } from '@/lib/catalog-pages';
import { isOldDebt } from '@/lib/old-debt';
import { supabase } from '@/lib/supabase';
import type { Installment } from '@/lib/installments';

export type DebtInvoice = {
  id: string;
  invoiceNumber: string | null;
  isOld: boolean;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  totalAmount: number;
  remainingDebt: number;
  paymentType: string | null;
  installments: Installment[] | null;
  createdAt: string;
};

export type ReceivableCustomer = {
  id: string;
  customerId: string | null;
  name: string;
  phone: string | null;
  balance: number;
  invoiceCount: number;
  lastInvoiceDate: string | null;
  invoices: DebtInvoice[];
};

export type ReceivablesResult = {
  customers: ReceivableCustomer[];
  totalReceivables: number;
};

type CustomerRow = { id: string; name: string; phone: string | null; user_id: string | null; organization_id: string | null };
type InvoiceRow = {
  id: string;
  user_id: string | null;
  organization_id: string | null;
  invoice_number: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total_amount: number | string | null;
  remaining_debt: number | string | null;
  payment_type: string | null;
  installments: Installment[] | null;
  created_at: string;
  status: string | null;
};

const numeric = (value: unknown) => Number(value || 0);
const normalize = (value: string | null | undefined) => (value || '')
  .normalize('NFKC')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/\s+/g, '')
  .trim()
  .toLocaleLowerCase('ar');
const normalizePhone = (value: string | null | undefined) => (value || '')
  .normalize('NFKC')
  .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
  .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  .replace(/\s+/g, '')
  .trim();

export async function getReceivables(organizationId: string | null): Promise<ReceivablesResult> {
  // Only tells who is asking; row security decides what may be read.
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.user) throw new Error('يجب تسجيل الدخول أولاً');
  const tenant = organizationId ? `organization_id.eq.${organizationId},user_id.eq.${session.user.id}` : `user_id.eq.${session.user.id}`;
  const [{ data: invoiceData, error: invoiceError }, { data: customerData, error: customerError }] = await Promise.all([
    // Unpaid invoices only: reading every sale would lose old debts once a store passes the row limit.
    catalogPages<InvoiceRow>((start, end) => supabase.from('invoices')
      .select('id, user_id, organization_id, invoice_number, customer_id, customer_name, customer_phone, total_amount, remaining_debt, payment_type, installments, created_at, status')
      .is('deleted_at', null).neq('status', 'returned').or(tenant)
      .or('remaining_debt.gt.0,and(remaining_debt.is.null,payment_type.in.(credit,آجل,دين))')
      .order('created_at', { ascending: false }).order('id').range(start, end)),
    catalogPages<CustomerRow>((start, end) => supabase.from('customers').select('id, name, phone, user_id, organization_id').is('deleted_at', null).or(tenant).order('id').range(start, end)),
  ]);
  if (invoiceError) throw invoiceError;
  if (customerError) throw customerError;

  const customerMap = new Map((customerData || []).map(customer => [customer.id, customer]));
  const groups = new Map<string, ReceivableCustomer>();
  for (const row of invoiceData || []) {
    const remainingDebt = Math.max(0, row.remaining_debt != null ? numeric(row.remaining_debt) : (['credit', 'آجل', 'دين'].includes(row.payment_type || '') ? numeric(row.total_amount) : 0));
    if (remainingDebt <= 0) continue;
    const linkedCustomer = row.customer_id ? customerMap.get(row.customer_id) : undefined;
    const name = linkedCustomer?.name || row.customer_name?.trim() || 'زبون غير محدد';
    const phone = linkedCustomer?.phone || row.customer_phone || null;
    const identity = row.customer_id || `legacy:${normalizePhone(phone) || normalize(name) || 'unknown'}`;
    const existing = groups.get(identity);
    const invoice: DebtInvoice = {
      id: row.id,
      invoiceNumber: isOldDebt(row.invoice_number) ? 'دين سابق' : row.invoice_number,
      isOld: isOldDebt(row.invoice_number),
      customerId: row.customer_id,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      totalAmount: numeric(row.total_amount),
      remainingDebt,
      paymentType: row.payment_type,
      installments: row.installments,
      createdAt: row.created_at,
    };
    if (existing) {
      existing.balance += remainingDebt;
      existing.invoiceCount += 1;
      existing.invoices.push(invoice);
      if (!existing.lastInvoiceDate || new Date(row.created_at) > new Date(existing.lastInvoiceDate)) existing.lastInvoiceDate = row.created_at;
    } else {
      groups.set(identity, { id: row.customer_id || identity, customerId: row.customer_id, name, phone, balance: remainingDebt, invoiceCount: 1, lastInvoiceDate: row.created_at, invoices: [invoice] });
    }
  }
  const customers = [...groups.values()].sort((a, b) => b.balance - a.balance);
  return { customers, totalReceivables: customers.reduce((sum, customer) => sum + customer.balance, 0) };
}

export { normalize, normalizePhone };
