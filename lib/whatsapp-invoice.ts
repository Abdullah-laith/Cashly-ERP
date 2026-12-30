import { currencySymbol } from '@/lib/currency';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { qtyLabel } from '@/lib/quantity';
import { orderLabel } from '@/lib/business-profiles';
import { paymentMethodLabel, paymentRows, exchangeRows, type InvoiceData, type InvoiceOrganization } from '@/lib/print-engine';

export const normalizeIraqiPhone = (phone?: string) => {
  return normalizeCustomerPhone(phone).replace(/^0/, '964');
};

const money = (value: number) => `${Number(value || 0).toLocaleString('en-US')} ${currencySymbol()}`;

export function formatInvoiceWhatsApp(invoice: InvoiceData, organization?: InvoiceOrganization) {
  const date = new Date(invoice.createdAt).toLocaleString('ar-IQ-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' });
  const lines = invoice.lines.map((line, index) => `${index + 1}. ${line.name} × ${qtyLabel(line.qty, line.weight)} — ${money(line.total ?? line.price * line.qty)}`).join('\n');
  const discount = invoice.discountMode === 'percent' ? `${invoice.discount}% (${money(invoice.subtotal * invoice.discount / 100)})` : money(invoice.discount);
  return [
    `*${organization?.business_name || 'فاتورة مبيعات'}*`,
    `رقم الفاتورة: ${invoice.invoiceNumber}`,
    `التاريخ والوقت: ${date}`,
    orderLabel(invoice.orderType, invoice.tableNo) ? `نوع الطلب: ${orderLabel(invoice.orderType, invoice.tableNo)}` : '',
    '',
    '*الأصناف:*',
    lines || 'لا توجد أصناف',
    '',
    `المجموع الفرعي: ${money(invoice.subtotal)}`,
    `الخصم: ${discount}`,
    invoice.shipping ? `التوصيل: ${money(invoice.shipping)}` : '',
    `*الإجمالي الصافي: ${money(invoice.total)}*`,
    invoice.paymentMethod ? `طريقة الدفع: ${paymentRows(invoice).map(part => `${part.label} ${money(part.amount)}`).join(' + ') || paymentMethodLabel(invoice.paymentMethod)}` : '',
    invoice.remaining ? `*المتبقي دين: ${money(invoice.remaining)}*` : '',
    invoice.installments?.length ? ['', '*جدول الأقساط:*', ...invoice.installments.map((part, index) => `${index + 1}. ${part.due} — ${money(part.amount)}`)].join('\n') : '',
    exchangeRows(invoice) ? `سعر الصرف اليوم: ${exchangeRows(invoice)!.rate}
${exchangeRows(invoice)!.label}: ${exchangeRows(invoice)!.amount}` : '',
    '',
    'شكراً لتعاملكم معنا.',
  ].filter(Boolean).join('\n');
}

export function shareInvoiceViaWhatsApp(invoice: InvoiceData, organization?: InvoiceOrganization) {
  const message = encodeURIComponent(formatInvoiceWhatsApp(invoice, organization));
  const phone = normalizeIraqiPhone(invoice.customerPhone);
  const url = phone ? `https://wa.me/${phone}?text=${message}` : `https://wa.me/?text=${message}`;
  window.open(url, '_blank', 'noopener,noreferrer');
}
