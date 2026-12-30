'use client';
import { formatBaghdadDateTime } from './date-format';
import { paperSize } from './receipt-paper';
import { paymentLogo } from './payment-logos';
import { paymentMethodLabel } from './payment-methods';
import { currencySymbol, formatMoney, rateLabel, unitsPer } from '@/lib/currency';
import { qtyLabel } from './quantity';
import { orderLabel } from './business-profiles';
import type { KitchenLine } from './kitchen';
import type { Installment } from './installments';

export type InvoiceLine = {
  name: string;
  qty: number;
  price: number;
  total?: number;
  /** sold by weight: the quantity is in kilograms */
  weight?: boolean;
};

export type InvoiceData = {
  invoiceNumber: string;
  createdAt: string;
  customerName: string;
  customerPhone?: string;
  customerAddress?: string;
  customerType: 'online' | 'in_store';
  /** a restaurant order: in the hall, takeaway or delivery */
  orderType?: string | null;
  tableNo?: string | null;
  paymentType: 'cash' | 'credit';
  lines: InvoiceLine[];
  subtotal: number;
  discount: number;
  discountMode: 'amount' | 'percent';
  shipping: number;
  total: number;
  currency: string;
  returnReason?: string;
  returnNote?: string;
  returnedAt?: string;
  paymentMethod?: string | null;
  paid?: number;
  /** what was paid by each method, for an invoice paid in several ways */
  payments?: Record<string, number> | null;
  installments?: Installment[] | null;
  cashTendered?:number;
  cashChange?:number;
  receiptStatus?:string;
  remaining?: number;
  notes?: string;
  paymentCurrency?: string | null;
  exchangeRate?: number | null;
  /** the store's second currency, for invoices paid in the base currency */
  rateCurrency?: string | null;
};

/** Today's rate and the total in the other currency, or null when the invoice has no rate. */
export const exchangeRows = (invoice: InvoiceData) => {
  const other = invoice.paymentCurrency && invoice.paymentCurrency !== invoice.currency ? invoice.paymentCurrency : invoice.rateCurrency;
  const rate = Number(invoice.exchangeRate);
  // rate 1 is what older invoices stored when no second currency was involved
  if (!other || other === invoice.currency || !(rate > 0) || rate === 1) return null;
  return {
    rate: rateLabel(invoice.currency, other, rate),
    label: `${invoice.paymentCurrency === other ? 'المدفوع' : 'الإجمالي'} بـ${currencySymbol(other)}`,
    amount: formatMoney(invoice.total / unitsPer(invoice.currency, other, rate), other),
  };
};

/** "كاش: 5,000" for each part of a split payment. */
export const paymentRows = (invoice: InvoiceData) => Object.entries(invoice.payments || {}).filter(([, amount]) => Number(amount) > 0)
  .map(([method, amount]) => ({ method, label: paymentMethodLabel(method), amount: Number(amount) }));

export { paymentMethodLabel } from './payment-methods';

function printedMethod(method?: string | null) {
  const logo = paymentLogo(method);
  const image = logo ? '<img alt="" style="width:28px;height:18px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-left:5px" src="' + escapeHtml(logo) + '">' : '';
  return image + escapeHtml(paymentMethodLabel(method));
}

export type InvoiceOrganization = {
  business_name?: string;
  logo_url?: string;
  business_phone?: string;
  business_address?: string;
};

export type ReportColumn = { label: string; key: string; align?: 'right' | 'center' | 'left' };
export type ReportRow = Record<string, unknown>;
export type ReportData = {
  title: string;
  period?: string;
  organization: InvoiceOrganization;
  columns: ReportColumn[];
  rows: ReportRow[];
  summary?: Array<{ label: string; value: string | number }>;
  totalLabel?: string;
  totalValue?: string | number;
};

export const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character] || character));

const numberFormatter = new Intl.NumberFormat('en-US');
export const formatPrintNumber = (value: unknown) => numberFormatter.format(Number(value || 0));
export const formatPrintMoney = (value: unknown, currency?: string) => formatMoney(Number(value || 0), currency || undefined);
const ltr = (value: unknown) => `<bdi dir="ltr">${escapeHtml(value)}</bdi>`;

const printStyles = `
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  html, body { margin: 0; padding: 0; background: #fff; color: #0F172A; font-family: Cairo, 'Segoe UI', Tahoma, Arial, sans-serif; }
  body { direction: rtl; text-align: right; }
  .page { padding: 14mm; position: relative; font-size: 13.5px; display: flex; flex-direction: column; min-height: 295mm; box-sizing: border-box; }
  .invoice-footer { margin-top: auto; padding-top: 24px; }
  table { width: 100%; border-collapse: collapse; }
  .topbar { height: 6px; margin: 0 0 10mm; background: #F97316; }
  .header-table td { vertical-align: top; padding: 0; }
  .company-cell { width: 58%; }
  .meta-cell { width: 42%; text-align: left; }
  .logo { width: 64px; height: 64px; object-fit: contain; border-radius: 10px; border: 1px solid #E2E8F0; padding: 3px; background: #fff; vertical-align: middle; }
  .logo-placeholder { display: inline-block; width: 64px; height: 64px; border-radius: 10px; background: #FFF7ED; color: #F97316; text-align: center; line-height: 64px; font-size: 28px; font-weight: 800; vertical-align: middle; }
  .company-copy { display: inline-block; margin-right: 10px; vertical-align: middle; }
  h1 { margin: 0 0 4px; font-size: 21px; }
  .muted { margin: 3px 0; color: #334155; font-size: 11px; }
  .title-badge { display: inline-block; padding: 7px 15px; border-radius: 8px; background: #F97316; color: #fff; font-size: 15px; font-weight: 800; }
  .meta-line { margin: 5px 0; color: #334155; font-size: 11px; }
  .meta-line strong { color: #0F172A; }
  .payment { display: inline-block; padding: 3px 10px; border-radius: 999px; color: #fff; font-weight: 700; background: #10B981; }
  .payment.credit { background: #F59E0B; }
  .payment.method { background: #0F172A; }
  
  .section-title { margin: 18px 0 8px; font-size: 12px; font-weight: 800; }
  .customer-box { padding: 0; border: 1px solid #94a3b8; border-radius: 10px; background: #F8FAFC; overflow: hidden; }
  .customer-table { table-layout: fixed; }
  .customer-cell { display: flex; align-items: center; justify-content: flex-start; gap: 5px; }
  .customer-label::after { content: ':'; }
  .customer-table td { width: 50%; padding: 6px 10px; font-size: 13.5px; border: 1px solid #94a3b8; }
  .customer-table tr:first-child td { border-top: 0; }
  .customer-table tr:last-child td { border-bottom: 0; }
  .customer-table td:first-child { border-right: 0; }
  .customer-table td:last-child { border-left: 0; }
  .customer-label { color: #1e293b; font-weight: 600; width: auto; }
  .customer-value { color: #000000; font-weight: 700; }
  .items-table { table-layout: fixed; margin-top: 18px; font-size: 13.5px; }
  .items-table th { padding: 10px 8px; background: #0F172A; color: #fff; font-weight: 700; }
  .items-table td { padding: 10px 8px; border: 1px solid #94a3b8; vertical-align: top; }
  .items-table th:nth-child(1), .items-table td:nth-child(1) { width: 7%; text-align: center; }
  .items-table th:nth-child(2), .items-table td:nth-child(2) { width: 43%; text-align: right; word-wrap: break-word; }
  .items-table th:nth-child(3), .items-table td:nth-child(3) { width: 12%; text-align: center; }
  .items-table th:nth-child(4), .items-table td:nth-child(4), .items-table th:nth-child(5), .items-table td:nth-child(5) { width: 19%; text-align: center; }
  .items-table tbody tr:nth-child(even) { background: #F8FAFC; }
  .summary-table { border-collapse: separate; border-spacing: 0; width: 50%; margin-top: 16px; margin-left: 0; font-size: 13.5px; }
  .summary-table td { padding: 7px 10px; border-bottom: 1px solid #cbd5e1; }
  .summary-table td:last-child { text-align: left; }
  .grand-total td { padding: 11px 10px; border-top: 2px solid #f97316; border-bottom: 2px solid #f97316; background: #FFF7ED; color: #C2410C; font-size: 16px; font-weight: 800; }
  .signature-table { margin-top: 0; table-layout: fixed; }
  .signature-table td { width: 50%; height: 85px; padding: 12px; border: 1.5px dashed #94a3b8; border-radius: 10px; color: #334155; font-size: 11px; vertical-align: top; }
  .signature-table td + td { border-right: 0; }
  .signature-table strong { color: #0F172A; }
  .thanks { margin: 14px 0 0; color: #1e293b; text-align: center; font-size: 13px; }
  .report-summary td { width: 25%; padding: 10px; border: 1px solid #E2E8F0; background: #F8FAFC; }
  .report-summary strong { display: block; margin-top: 4px; color: #0F172A; font-size: 14px; }
  .report-table { table-layout: fixed; margin-top: 18px; font-size: 11px; }
  .report-table th { padding: 9px 8px; background: #0F172A; color: #fff; }
  .report-table td { padding: 9px 8px; border: 1px solid #E2E8F0; word-wrap: break-word; }
  .report-table tbody tr:nth-child(even) { background: #F8FAFC; }
  .report-total { margin-top: 14px; padding: 11px 12px; border: 1px solid #F97316; background: #FFF7ED; color: #C2410C; font-weight: 800; }
  .footer { margin-top: 10mm; color: #334155; text-align: center; font-size: 9px; }
  .grand-total td:first-child { border-right: 2px solid #f97316; border-radius: 0 8px 8px 0; }
  .grand-total td:last-child { border-left: 2px solid #f97316; border-radius: 8px 0 0 8px; }
  .return-banner { margin: 14px 0; padding: 10px 12px; border: 1px solid #FDA4AF; border-radius: 9px; background: #FFF1F2; color: #BE123C; font-weight: 800; }
`;

const waitForAssets = (iframe: HTMLIFrameElement, timeout = 1800) => new Promise<void>(resolve => {
  const document = iframe.contentDocument;
  if (!document) return resolve();
  const images = Array.from(document.images);
  const fonts = document.fonts?.ready || Promise.resolve();
  let settled = false;
  const finish = () => { if (!settled) { settled = true; resolve(); } };
  Promise.all([fonts, ...images.map(image => image.complete ? Promise.resolve() : new Promise<void>(done => { image.onload = () => done(); image.onerror = () => done(); }))]).then(finish);
  window.setTimeout(finish, timeout);
});

export const printHtml = async (html: string, title: string, width = "0") => {
  const iframe = document.createElement('iframe');
  iframe.title = title;
  Object.assign(iframe.style, { position: 'fixed', width, height: '0', border: '0', opacity: '0', pointerEvents: 'none', left: '-9999px', top: '-9999px' });
  document.body.appendChild(iframe);
  const frameDocument = iframe.contentDocument;
  if (!frameDocument) { iframe.remove(); return; }
  frameDocument.open(); frameDocument.write(html); frameDocument.close();
  try {
    await waitForAssets(iframe);
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    await new Promise<void>(resolve => {
      const timer = window.setTimeout(() => { iframe.remove(); resolve(); }, 1200);
      iframe.contentWindow?.addEventListener('afterprint', () => { window.clearTimeout(timer); iframe.remove(); resolve(); }, { once: true });
    });
  } catch { iframe.remove(); }
};

const organizationHeader = (organization: InvoiceOrganization, title: string, meta: string) => {
  const logo = organization.logo_url ? `<img class="logo" src="${escapeHtml(organization.logo_url)}" alt="شعار الشركة">` : '<span class="logo-placeholder">C</span>';
  return `<div class="topbar"></div><table class="header-table"><tr><td class="company-cell">${logo}<div class="company-copy"><h1>${escapeHtml(organization.business_name || 'Cashly')}</h1>${organization.business_phone ? `<p class="muted">${ltr(organization.business_phone)}</p>` : ''}${organization.business_address ? `<p class="muted">${escapeHtml(organization.business_address)}</p>` : ''}</div></td><td class="meta-cell"><span class="title-badge">${escapeHtml(title)}</span><div class="meta-line">${meta}</div><div class="meta-line">تاريخ الطباعة: ${ltr(formatBaghdadDateTime(new Date().toISOString()).date)}</div></td></tr></table>`;
};

export async function printInvoicePDF(invoice: InvoiceData, organization: InvoiceOrganization): Promise<void> {
  const date = new Date(invoice.createdAt);
  const discountLabel = invoice.discountMode === 'percent' ? `الخصم (${formatPrintNumber(invoice.discount)}%)` : 'الخصم';
  const lines = invoice.lines.length ? invoice.lines : [{ name: 'مبيعات عامة', qty: 1, price: invoice.total, total: invoice.total }];
  const paper=paperSize();
  if(paper!=='A4'){
    const esc=escapeHtml;
    const money=(n:number)=>ltr(formatPrintMoney(n,invoice.currency));
    const row=(label:string,n:number)=>'<div><span>'+esc(label)+'</span><b>'+money(n)+'</b></div>';
    const body=`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
    <title>${esc(invoice.invoiceNumber)}</title><style>
    @page{size:auto;margin:0}*{box-sizing:border-box}body{color:#000;background:white;width:${paper==='58'?48:72}mm;max-width:100%;margin:0 auto;padding:3mm 0;font:${paper==='58'?11:13}px/1.55 Tahoma,Arial,sans-serif;overflow-wrap:anywhere}
    h1{font-size:1.4em;margin:0}header,footer{text-align:center}hr{border:0;border-top:1px dashed black}div{display:flex;justify-content:space-between;flex-wrap:wrap;gap:2px}section,article,header,footer{break-inside:avoid}article{padding:4px 0;border-bottom:1px dotted #999}strong{font-size:1.25em}bdi{unicode-bidi:isolate}footer{padding:3mm 0}
    </style></head><body><header><h1>${esc(organization.business_name||'Cashly')}</h1>${ltr(organization.business_phone||'')} ${esc(organization.business_address||'')}<br>
    <b>${invoice.returnReason?'فاتورة مرتجعة':'فاتورة بيع'}</b><br>${orderLabel(invoice.orderType,invoice.tableNo)?`<b style="font-size:1.2em">${esc(orderLabel(invoice.orderType,invoice.tableNo))}</b><br>`:''}${ltr(invoice.invoiceNumber)}<br>${ltr(date.toLocaleString('en-GB',{timeZone:'Asia/Baghdad'}))}<br>${esc(invoice.receiptStatus||'')}</header><hr>
    الزبون · ${esc(invoice.customerName)} ${ltr(invoice.customerPhone||'')}<br>${esc(invoice.customerAddress||'')}
    <div><span>${invoice.paymentType==='credit'?'آجل':'مدفوع'}</span>${esc(paymentMethodLabel(invoice.paymentMethod))}</div><hr>
    ${lines.map(l=>`<article><b>${esc(l.name)}</b><div><span>${ltr(qtyLabel(l.qty,l.weight))} × ${money(l.price)}</span><b>${money(l.total??l.qty*l.price)}</b></div></article>`).join('')}
    <section>${row('المجموع',invoice.subtotal)}${invoice.discount>0?row('الخصم',Math.max(0,invoice.subtotal+invoice.shipping-invoice.total)):''}${invoice.shipping?row('توصيل',invoice.shipping):''}
    <strong>${row('الإجمالي',invoice.total)}</strong>${invoice.paid!=null?row('المدفوع',invoice.paid):''}${paymentRows(invoice).map(part=>row('— '+part.label,part.amount)).join('')}${invoice.remaining?row('المتبقي دين',invoice.remaining):''}
    ${invoice.installments?.length?'<hr><b>جدول الأقساط</b>'+invoice.installments.map(part=>`<div>${ltr(part.due)}<b>${money(part.amount)}</b></div>`).join(''):''}
    ${invoice.cashTendered!=null?row('المستلم',invoice.cashTendered)+row('الباقي',invoice.cashChange||0):''}
    ${exchangeRows(invoice)?esc(exchangeRows(invoice)!.label)+' '+esc(exchangeRows(invoice)!.amount):''}</section>
    <footer>${esc(invoice.returnReason||'')} ${esc(invoice.notes||'')}<hr>شكراً لتعاملكم معنا</footer></body></html>`;
    return printHtml(body,'طباعة الوصل',paper+'mm');
  }
  const rows = lines.map((line, index) => `<tr><td>${ltr(index + 1)}</td><td>${escapeHtml(line.name)}</td><td>${ltr(qtyLabel(line.qty, line.weight))}</td><td>${ltr(formatPrintMoney(line.price, invoice.currency))}</td><td>${ltr(formatPrintMoney(line.total ?? line.price * line.qty, invoice.currency))}</td></tr>`).join('');
  const returnBanner = invoice.returnReason ? `<div class="return-banner">طلب راجع · السبب: ${escapeHtml(invoice.returnReason)}${invoice.returnNote ? ` · ${escapeHtml(invoice.returnNote)}` : ''}${invoice.returnedAt ? ` · وقت الإرجاع: ${ltr(formatBaghdadDateTime(invoice.returnedAt).date)}` : ''}</div>` : '';
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(invoice.invoiceNumber)}</title><style>${printStyles}</style></head><body><main class="page">${organizationHeader(organization, invoice.returnReason ? 'طلب راجع' : 'فاتورة بيع', `<div>رقم الفاتورة: ${ltr(invoice.invoiceNumber)}</div><div>تاريخ الفاتورة: ${ltr(date.toLocaleString('en-US'))}</div>`)}${returnBanner}<h2 class="section-title">بيانات الزبون والدفع</h2><section class="customer-box"><table class="customer-table"><tr><td><div class="customer-cell"><span class="customer-label">اسم الزبون</span><strong class="customer-value">${escapeHtml(invoice.customerName || 'عميل نقدي')}</strong></div></td><td><div class="customer-cell"><span class="customer-label">رقم الهاتف</span><strong class="customer-value">${ltr(invoice.customerPhone || '—')}</strong></div></td></tr><tr><td><div class="customer-cell"><span class="customer-label">العنوان</span><strong class="customer-value">${escapeHtml(invoice.customerAddress || '—')}</strong></div></td><td><div class="customer-cell"><span class="customer-label">نوع الطلب</span><strong class="customer-value">${escapeHtml(orderLabel(invoice.orderType, invoice.tableNo) || `${invoice.customerType === 'online' ? 'أونلاين' : 'داخل المحل'}${invoice.shipping > 0 ? ' + توصيل' : ''}`)}</strong></div></td></tr><tr><td><div class="customer-cell"><span class="customer-label">نوع الدفع</span><strong class="payment ${invoice.paymentType === 'credit' ? 'credit' : ''}">${invoice.paymentType === 'credit' ? 'آجل' : 'مدفوع'}</strong></div></td><td><div class="customer-cell"><span class="customer-label">طريقة الدفع</span><strong class="payment method">${printedMethod(invoice.paymentMethod)}</strong></div></td></tr></table></section><table class="items-table"><thead><tr><th>ت</th><th>المنتج</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><table class="summary-table"><tr><td>المجموع الفرعي</td><td>${ltr(formatPrintMoney(invoice.subtotal, invoice.currency))}</td></tr>${invoice.discount > 0 ? `<tr><td>${escapeHtml(discountLabel)}</td><td>${ltr(formatPrintMoney(invoice.discountMode === 'percent' ? invoice.subtotal * invoice.discount / 100 : invoice.discount, invoice.currency))}</td></tr>` : ''}${invoice.shipping > 0 ? `<tr><td>أجور التوصيل</td><td>${ltr(formatPrintMoney(invoice.shipping, invoice.currency))}</td></tr>` : ''}<tr class="grand-total"><td>الإجمالي النهائي الصافي</td><td>${ltr(formatPrintMoney(invoice.total, invoice.currency))}</td></tr>${invoice.cashTendered!=null?`<tr><td>المستلم</td><td>${ltr(formatPrintMoney(invoice.cashTendered,invoice.currency))}</td></tr><tr><td>الباقي للزبون</td><td>${ltr(formatPrintMoney(invoice.cashChange||0,invoice.currency))}</td></tr>`:''}${exchangeRows(invoice) ? `<tr><td>سعر الصرف اليوم</td><td>${ltr(exchangeRows(invoice)!.rate)}</td></tr><tr><td>${escapeHtml(exchangeRows(invoice)!.label)}</td><td>${ltr(exchangeRows(invoice)!.amount)}</td></tr>` : ''}${invoice.paid !== undefined ? `<tr><td>المبلغ المدفوع</td><td>${ltr(formatPrintMoney(invoice.paid, invoice.currency))}</td></tr>` : ''}${paymentRows(invoice).map(part => `<tr><td>— ${printedMethod(part.method)}</td><td>${ltr(formatPrintMoney(part.amount, invoice.currency))}</td></tr>`).join('')}${invoice.paymentType === 'credit' && invoice.remaining !== undefined ? `<tr><td>المتبقي</td><td>${ltr(formatPrintMoney(invoice.remaining, invoice.currency))}</td></tr>` : ''}</table>${invoice.installments?.length ? `<h2 class="section-title">جدول الأقساط</h2><table class="report-table" style="margin-top:0;width:50%"><thead><tr><th style="width:15%">ت</th><th>تاريخ الاستحقاق</th><th>المبلغ</th></tr></thead><tbody>${invoice.installments.map((part, index) => `<tr style="text-align:center"><td>${ltr(index + 1)}</td><td>${ltr(part.due)}</td><td>${ltr(formatPrintMoney(part.amount, invoice.currency))}</td></tr>`).join('')}</tbody></table>` : ''}${invoice.notes ? `<p class="meta-line" style="margin-top:10px">ملاحظات: <strong>${escapeHtml(invoice.notes)}</strong></p>` : ''}<div class="invoice-footer"><table class="signature-table"><tr><td><strong>ختم وتوقيع الشركة</strong></td><td><strong>توقيع المستلم / الزبون</strong></td></tr></table><p class="thanks">شكراً لتعاملكم معنا، نتمنى لكم تجربة تسوق سعيدة.</p></div></main></body></html>`;
  await printHtml(html, 'طباعة الفاتورة');
}

export type KitchenTicket = { number: string; order: string; customer?: string; lines: KitchenLine[]; notes?: string; /** the kitchen already has this one */ again?: boolean };

/** What the kitchen needs and nothing else: no prices, big enough to read from the grill. */
export async function printKitchenTicket(ticket: KitchenTicket) {
  const esc = escapeHtml; const width = paperSize() === '58' ? 48 : 72;
  const lines = ticket.lines.map(line => `<article${line.off ? ' class="off"' : ''}><b>${line.changed ? 'تعديل' : ltr(`${line.off ? '−' : ''}${qtyLabel(line.qty, line.weight)} ×`)}</b><span>${line.off ? 'ملغى: ' : ''}${esc(line.name)}${line.note ? `<i>${esc(line.note)}</i>` : ''}</span></article>`).join('');
  await printHtml(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>ورقة المطبخ</title><style>@page{size:auto;margin:0}*{box-sizing:border-box}body{color:#000;background:#fff;width:${width}mm;max-width:100%;margin:0 auto;padding:3mm 0;font:${width === 48 ? 14 : 17}px/1.45 Tahoma,Arial,sans-serif;overflow-wrap:anywhere}header{text-align:center;border-bottom:2px solid #000;padding-bottom:2mm}h1{font-size:1.5em;margin:0}article{display:flex;gap:2.5mm;padding:2mm 0;border-bottom:1px dashed #000;break-inside:avoid}article>b{min-width:11mm;font-size:1.15em}article>span{flex:1;font-weight:700}i{display:block;font-style:normal;font-weight:700;border:1px solid #000;padding:0 1.5mm;margin-top:1mm}.off>span{text-decoration:line-through}footer{padding-top:2mm;font-weight:700}</style></head><body><header><h1>${esc(ticket.order)}</h1>طلب ${ltr(ticket.number)} · ${ltr(formatBaghdadDateTime(new Date().toISOString()).time)}${ticket.customer ? `<br>${esc(ticket.customer)}` : ''}${ticket.again ? '<br><b>نسخة ثانية</b>' : ''}</header>${lines}${ticket.notes ? `<footer>${esc(ticket.notes)}</footer>` : ''}</body></html>`, 'ورقة المطبخ', width + 'mm');
}

export async function printReportPDF(report: ReportData): Promise<void> {
  const columns = report.columns;
  const summary = report.summary?.length ? `<table class="report-summary"><tr>${report.summary.map(item => `<td><span>${escapeHtml(item.label)}</span><strong>${escapeHtml(item.value)}</strong></td>`).join('')}</tr></table>` : '';
  const rows = report.rows.length ? report.rows.map(row => `<tr>${columns.map(column => `<td style="text-align:${column.align || 'right'}">${escapeHtml(row[column.key])}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${columns.length}" style="text-align:center">لا توجد بيانات</td></tr>`;
  const total = report.totalLabel && report.totalValue !== undefined ? `<div class="report-total">${escapeHtml(report.totalLabel)}: ${escapeHtml(report.totalValue)}</div>` : '';
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${escapeHtml(report.title)}</title><style>${printStyles}</style></head><body><main class="page">${organizationHeader(report.organization, report.title, escapeHtml(report.period || ''))}${summary}<table class="report-table"><thead><tr>${columns.map(column => `<th style="text-align:${column.align || 'right'}">${escapeHtml(column.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>${total}<div class="footer">${escapeHtml(report.organization.business_name || 'Cashly')} · ${ltr(formatBaghdadDateTime(new Date().toISOString()).date)}</div></main></body></html>`;
  await printHtml(html, 'طباعة التقرير');
}

export type BarcodeLabel = { name: string; barcode: string; price: string; copies: number };
export type LabelSize = 'thermal' | 'a4';

/** Barcode stickers: one 50×30mm label per page for thermal printers, or a 3×8 grid on A4 sticker sheets. */
export async function printBarcodeLabels(labels: BarcodeLabel[], size: LabelSize, storeName: string) {
  const { default: JsBarcode } = await import('jsbarcode');
  const svgFor = (code: string) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    JsBarcode(svg, code, { format: 'CODE128', height: 40, width: 2, margin: 0, fontSize: 14, textMargin: 1 });
    svg.removeAttribute('width'); svg.removeAttribute('height'); // viewBox stays, so CSS scales it to the label
    return svg.outerHTML;
  };
  const cells = labels.flatMap(label => {
    const cell = `<div class="label"><div class="store">${escapeHtml(storeName)}</div><div class="name">${escapeHtml(label.name)}</div><div class="code">${svgFor(label.barcode)}</div><div class="price">${escapeHtml(label.price)}</div></div>`;
    return Array.from({ length: label.copies }, () => cell);
  }).join('');
  const page = size === 'thermal'
    ? '@page{size:50mm 30mm;margin:0}.sheet{display:block}.label{width:50mm;height:30mm;padding:1.5mm 2mm;break-after:page}'
    : '@page{size:A4;margin:10mm 6mm}.sheet{display:grid;grid-template-columns:repeat(3,1fr);grid-auto-rows:34mm}.label{padding:2mm 3mm;border:0.2mm dashed #ccc}';
  await printHtml(`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>ملصقات باركود</title><style>*{box-sizing:border-box;margin:0}body{font-family:Cairo,'Segoe UI',Tahoma,Arial,sans-serif;color:#000;background:#fff}${page}.label{display:flex;flex-direction:column;align-items:center;overflow:hidden;break-inside:avoid;text-align:center}.store{font-size:7pt;color:#444;white-space:nowrap;overflow:hidden;max-width:100%}.name{font-size:8.5pt;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}.code{flex:1;min-height:0;width:100%;display:flex;justify-content:center}.code svg{height:100%;max-width:100%}.price{font-size:10pt;font-weight:700}</style></head><body><div class="sheet">${cells}</div></body></html>`, 'ملصقات باركود');
}
