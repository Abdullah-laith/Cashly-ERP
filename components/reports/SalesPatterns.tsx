'use client';
import { useMemo, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { formatMoney } from '@/lib/currency';
import { busyHours, hourLabel } from '@/lib/report-chart';
import type { ReportInvoice, ReportSeller } from '@/lib/reports';

const count = (value: number) => value.toLocaleString('en-US');
const invoices = (value: number) => value === 1 ? 'فاتورة وحدة' : value === 2 ? 'فاتورتين' : value <= 10 ? `${count(value)} فواتير` : `${count(value)} فاتورة`;

/** Who sold how much. A shop with one account has nothing to compare, so the caller hides it there. */
export function SellersCard({ rows, canViewProfit }: { rows: ReportSeller[]; canViewProfit: boolean }) {
  const top = rows[0]?.sales || 1;
  return <Card><CardContent className="p-0">
    <h2 className="px-5 pb-4 pt-1 text-base font-bold text-slate-100">مبيعات الموظفين</h2>
    <ul>{rows.map(row => <li key={row.id} className="border-t border-white/[0.05] px-5 py-3">
      <div className="flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate font-semibold text-slate-100">{row.name}</span><span className="whitespace-nowrap font-semibold tabular-nums text-slate-100">{formatMoney(Math.round(row.sales))}</span></div>
      <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-white/[0.05]"><span className="block h-full rounded-full bg-emerald-500/80" style={{ width: `${Math.max(1, row.sales / top * 100)}%` }} /></span>
      <p className="mt-1.5 text-xs tabular-nums text-slate-400">{invoices(row.invoiceCount)} · معدل الفاتورة {formatMoney(Math.round(row.sales / (row.invoiceCount || 1)))}{canViewProfit && ` · الربح ${formatMoney(Math.round(row.profit || 0))}`}</p>
    </li>)}</ul>
  </CardContent></Card>;
}

/** Invoices per hour of the day. One series, so the title names it; time runs right to left like the page. */
export function BusyHours({ rows }: { rows: ReportInvoice[] }) {
  const { hours, peak, day } = useMemo(() => busyHours(rows.map(row => ({ createdAt: row.createdAt, value: row.netSales }))), [rows]);
  const [picked, setPicked] = useState<number | null>(null);
  const shown = hours.find(hour => hour.hour === picked) || peak;
  const every = Math.ceil(hours.length / 8);
  return <Card><CardContent className="px-5 py-1">
    <h2 className="text-base font-bold text-slate-100">أوقات الزحمة</h2>
    {!peak || !shown ? <p className="py-10 text-center text-sm text-slate-400">ماكو مبيعات بهذه الفترة</p> : <>
      <p className="mt-1 text-sm text-slate-400">أزحم ساعة <b className="text-slate-100">{hourLabel(peak.hour)} – {hourLabel((peak.hour + 1) % 24)}</b>{day && <> · أزحم يوم <b className="text-slate-100">{day}</b></>}</p>
      <div className="mt-5 flex h-36 items-end gap-0.5 border-b border-white/[0.12]" onMouseLeave={() => setPicked(null)}>{hours.map(hour => <button key={hour.hour} type="button" aria-label={`${hour.label}: ${invoices(hour.count)}، ${formatMoney(Math.round(hour.value))}`} onMouseEnter={() => setPicked(hour.hour)} onFocus={() => setPicked(hour.hour)} onBlur={() => setPicked(null)} onClick={() => setPicked(hour.hour)} className="flex h-full min-w-0 flex-1 items-end justify-center rounded-t focus-visible:outline-2 focus-visible:outline-orange-400">
        <span className={`block w-full max-w-6 rounded-t transition-colors ${shown.hour === hour.hour ? 'bg-[#F0A36F]' : 'bg-[#B4622F]'}`} style={{ height: hour.count ? `max(3px, ${hour.count / peak.count * 100}%)` : 0 }} />
      </button>)}</div>
      <div className="mt-1.5 flex gap-0.5 text-[11px] tabular-nums text-slate-400" aria-hidden>{hours.map((hour, index) => <span key={hour.hour} className="min-w-0 flex-1 overflow-visible whitespace-nowrap text-center">{index % every === 0 ? hour.label : ''}</span>)}</div>
      <p className="mt-3 text-sm tabular-nums text-slate-300" aria-live="polite">{shown.label} – {hourLabel((shown.hour + 1) % 24)}: <b className="text-slate-100">{invoices(shown.count)}</b> · {formatMoney(Math.round(shown.value))}</p>
    </>}
  </CardContent></Card>;
}
