'use client';
import { MessageCircle } from 'lucide-react';
import { formatMoney } from '@/lib/currency';
import { normalizeCustomerPhone } from '@/lib/customer-normalization';
import { planStatus } from '@/lib/installments';
import { baghdadDayKey } from '@/lib/month-selection';
import type { DebtInvoice, ReceivableCustomer } from '@/src/lib/debts';
import { Button } from '@/components/ui/button';
import { ShowMore, useShown } from '@/components/ui/ShowMore';

export type InstallmentRow = { customer: ReceivableCustomer; invoice: DebtInvoice; next: { due: string; left: number }; late: number; done: number; count: number };

/** One row per invoice that is still being paid in parts, the most overdue first. */
export function installmentRows(customers: ReceivableCustomer[], today = baghdadDayKey()): InstallmentRow[] {
  return customers.flatMap(customer => customer.invoices.flatMap(invoice => {
    const status = planStatus(invoice.installments, invoice.remainingDebt, today);
    return status?.next ? [{ customer, invoice, next: status.next, late: status.late, done: status.done, count: status.rows.length }] : [];
  })).sort((a, b) => a.next.due.localeCompare(b.next.due));
}

const days = (due: string, today: string) => Math.round((Date.parse(due) - Date.parse(today)) / 86_400_000);
const plural = (count: number) => count === 1 ? 'يوم واحد' : count === 2 ? 'يومين' : count <= 10 ? `${count} أيام` : `${count} يوم`;
const shownDate = (due: string) => due.replaceAll('-', '/');

export function InstallmentList({ rows, onPay }: { rows: InstallmentRow[]; onPay: (row: InstallmentRow) => void }) {
  const shown = useShown(30, 'installments');
  const today = baghdadDayKey();
  const late = rows.reduce((sum, row) => sum + row.late, 0);
  const soon = rows.reduce((sum, row) => { const left = days(row.next.due, today); return left >= 0 && left <= 7 ? sum + row.next.left : sum; }, 0);
  return <div>
    <p className="flex flex-wrap gap-x-6 gap-y-1 border-b border-white/[0.07] px-4 py-3 text-sm text-slate-400"><span>متأخر <b className={`tabular-nums ${late ? 'text-rose-300' : 'text-slate-100'}`}>{formatMoney(late)}</b></span><span>يستحق خلال أسبوع <b className="tabular-nums text-slate-100">{formatMoney(soon)}</b></span></p>
    <ul>{rows.slice(0, shown.count).map(row => {
      const left = days(row.next.due, today);
      const when = left < 0 ? `متأخر ${plural(-left)}` : left === 0 ? 'يستحق اليوم' : `بعد ${plural(left)}`;
      const ask = Math.max(row.late, row.next.left);
      const reminder = `أهلاً ${row.customer.name}، نذكّركم بأن قسط بمبلغ ${formatMoney(ask)} ${left < 0 ? 'استحق' : 'يستحق'} بتاريخ ${shownDate(row.next.due)}. شكراً لتعاملكم معنا.`;
      return <li key={row.invoice.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.05] px-4 py-4 last:border-0">
        <div className="min-w-0"><p className="font-bold">{row.customer.name}</p>
          <p className="mt-1 text-sm text-slate-300"><b className="tabular-nums">{formatMoney(ask)}</b> · <span className={left < 0 ? 'text-rose-300' : left <= 3 ? 'text-amber-300' : 'text-slate-400'}>{when}</span> <span className="tabular-nums text-slate-500">({shownDate(row.next.due)})</span></p>
          <p className="mt-0.5 text-xs text-slate-400">سدّد {row.done} من {row.count} · باقي <span className="tabular-nums">{formatMoney(row.invoice.remainingDebt)}</span> · فاتورة <bdi>{row.invoice.invoiceNumber || row.invoice.id.slice(0, 8)}</bdi></p></div>
        <div className="flex items-center gap-2">
          {row.customer.phone && <a href={`https://wa.me/${normalizeCustomerPhone(row.customer.phone).replace(/^0/, '964')}?text=${encodeURIComponent(reminder)}`} target="_blank" rel="noreferrer" aria-label={`تذكير واتساب ${row.customer.name}`} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-emerald-300 hover:bg-emerald-500/15"><MessageCircle className="h-4 w-4" /></a>}
          <Button type="button" size="sm" className="bg-emerald-600 text-white hover:bg-emerald-500" onClick={() => onPay(row)}>قبض القسط</Button>
        </div>
      </li>;
    })}</ul>
    <ShowMore total={rows.length} {...shown} />
  </div>;
}
