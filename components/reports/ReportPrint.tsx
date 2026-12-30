'use client';

import { formatMoney } from '@/lib/currency';
import { formatBaghdadDateTime } from '@/lib/date-format';

const when = (iso: string) => { const { date, time } = formatBaghdadDateTime(iso); return `${date} ${time}`; };
import { salesBuckets } from '@/lib/report-chart';
import { sharesLabel, type ReportsData } from '@/lib/reports';
import { qtyLabel } from '@/lib/quantity';

const W = 700;
const n = (value: number | undefined) => Math.round(Number(value || 0)).toLocaleString('en-US');
const paymentRows = [['cash', 'نقدي'], ['credit', 'آجل'], ['transfer', 'إلكتروني']] as const;

// Fixed-size SVG with no animation, so the print snapshot never catches an empty or resizing chart.
function SalesChart({ buckets }: { buckets: Array<{ key: string; label: string; value: number }> }) {
  const H = 190; const top = 18; const bottom = 22; const pad = 8;
  const max = Math.max(...buckets.map(b => b.value), 1);
  const step = (W - pad * 2) / Math.max(buckets.length, 1);
  const barW = Math.max(2, step * 0.68);
  const every = Math.ceil(buckets.length / 16);
  return <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} direction="ltr" role="img" aria-label="المبيعات حسب الفترة">
    <line x1={pad} x2={W - pad} y1={H - bottom} y2={H - bottom} stroke="#d4d4d8" />
    <text x={W - pad} y={11} fontSize={10} fill="#52525b" textAnchor="end">{`الأعلى: ${n(max)}`}</text>
    {buckets.map((bucket, index) => {
      const x = W - pad - (index + 1) * step + (step - barW) / 2; // first bucket on the right (RTL)
      const h = bucket.value / max * (H - top - bottom);
      return <g key={bucket.key}>
        {h > 0 && <rect x={x} y={H - bottom - h} width={barW} height={h} rx={1.5} fill="#D97736" />}
        {index % every === 0 && <text x={x + barW / 2} y={H - 8} fontSize={9} fill="#52525b" textAnchor="middle">{bucket.label}</text>}
      </g>;
    })}
  </svg>;
}

function PaymentChart({ totals }: { totals: Record<string, number> }) {
  const rowH = 28; const H = paymentRows.length * rowH + 4;
  const sum = paymentRows.reduce((total, [key]) => total + (totals[key] || 0), 0);
  const trackEnd = W - 70; const trackStart = 170;
  return <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} direction="ltr" role="img" aria-label="توزيع طرق الدفع">
    {paymentRows.map(([key, label], index) => {
      const value = totals[key] || 0; const pct = sum ? value / sum : 0; const y = index * rowH + 6;
      const width = (trackEnd - trackStart) * pct;
      return <g key={key}>
        <text x={W - 4} y={y + 13} fontSize={12} fill="#111" textAnchor="end">{label}</text>
        <rect x={trackStart} y={y + 3} width={trackEnd - trackStart} height={12} rx={3} fill="#f4f4f5" />
        {width > 0 && <rect x={trackEnd - width} y={y + 3} width={width} height={12} rx={3} fill={key === 'cash' ? '#52525b' : key === 'credit' ? '#D97736' : '#a1a1aa'} />}
        <text x={4} y={y + 13} fontSize={11} fill="#111" textAnchor="start">{`${n(value)} (${(pct * 100).toFixed(1)}%)`}</text>
      </g>;
    })}
  </svg>;
}

type Col<T> = { header: string; cell: (row: T) => React.ReactNode; total?: number; numeric?: boolean };
function PrintTable<T>({ title, note, columns, rows }: { title: string; note?: string; columns: Col<T>[]; rows: T[] }) {
  const hasTotals = columns.some(column => column.total != null);
  return <section className="rp-section">
    <h2>{title}{note && <span>{note}</span>}</h2>
    {rows.length === 0 ? <p className="rp-empty">لا توجد بيانات</p> : <table>
      <thead><tr>{columns.map(column => <th key={column.header}>{column.header}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{columns.map(column => <td key={column.header} className={column.numeric ? 'rp-num' : undefined}>{column.cell(row)}</td>)}</tr>)}</tbody>
      {hasTotals && <tfoot><tr>{columns.map((column, index) => <td key={column.header} className={column.numeric ? 'rp-num' : undefined}>{column.total != null ? n(column.total) : index === 0 ? 'الإجمالي' : ''}</td>)}</tr></tfoot>}
    </table>}
  </section>;
}

const sum = <T,>(rows: T[], pick: (row: T) => number | undefined) => rows.reduce((total, row) => total + Number(pick(row) || 0), 0);

/** White A4 version of every reports tab; hidden on screen, shown only by @media print. */
export function ReportPrint({ data, storeName, periodLabel, start, end, canViewCost, canViewProfit }: {
  data: ReportsData; storeName?: string; periodLabel: string; start?: string; end?: string; canViewCost: boolean; canViewProfit: boolean;
}) {
  const { byMonth, buckets } = salesBuckets(data.invoices.map(row => ({ createdAt: row.createdAt, value: row.netSales })), start, end);
  const kpis: Array<[string, number]> = [
    ['المبيعات', data.sales],
    ['صافي المبيعات', data.netSales],
    ...(canViewCost ? [['التكلفة', data.cogs || 0] as [string, number]] : []),
    ['المصاريف', data.expenses],
    ...(canViewProfit ? [['صافي الربح', data.profit || 0] as [string, number]] : []),
    ['المرتجعات', data.returns],
  ];
  return <section id="printable-report" className="report-print" dir="rtl" aria-hidden="true">
    <div className="rp-head">
      <div><p className="rp-brand">Cashly</p><h1>التقرير المالي</h1>{storeName && <p>{storeName}</p>}</div>
      <dl><div><dt>الفترة</dt><dd>{periodLabel}</dd></div><div><dt>تاريخ الإصدار</dt><dd>{when(new Date().toISOString())}</dd></div><div><dt>عدد الفواتير</dt><dd>{n(data.invoiceCount)}</dd></div></dl>
    </div>
    <div className="rp-kpis">{kpis.map(([label, value]) => <div key={label} className="rp-kpi"><span>{label}</span><strong>{formatMoney(value)}</strong></div>)}</div>
    <figure className="rp-card"><figcaption>{byMonth ? 'المبيعات حسب الشهر' : 'المبيعات حسب اليوم'}</figcaption>{buckets.length ? <SalesChart buckets={buckets} /> : <p className="rp-empty">لا توجد مبيعات في هذه الفترة</p>}</figure>
    <figure className="rp-card"><figcaption>توزيع طرق الدفع</figcaption><PaymentChart totals={data.paymentTotals} /></figure>
    {data.sellers.length > 1 && <PrintTable title="مبيعات الموظفين" rows={data.sellers} columns={[
      { header: 'الموظف', cell: row => row.name },
      { header: 'عدد الفواتير', cell: row => n(row.invoiceCount), numeric: true, total: sum(data.sellers, row => row.invoiceCount) },
      { header: 'صافي المبيعات', cell: row => n(row.sales), numeric: true, total: sum(data.sellers, row => row.sales) },
      ...(canViewProfit ? [{ header: 'الربح', cell: (row: ReportsData['sellers'][number]) => n(row.profit), numeric: true, total: sum(data.sellers, row => row.profit) }] : []),
    ]} />}
    <PrintTable title="الفواتير" note={`${n(data.invoices.length)} فاتورة`} rows={data.invoices} columns={[
      { header: 'رقم الفاتورة', cell: row => row.invoiceNumber },
      { header: 'التاريخ', cell: row => when(row.createdAt) },
      { header: 'العميل', cell: row => row.customerName },
      { header: 'الدفع', cell: row => sharesLabel(row.shares) },
      { header: 'صافي المبيعات', cell: row => n(row.netSales), numeric: true, total: sum(data.invoices, row => row.netSales) },
      { header: 'المتبقي', cell: row => n(row.remainingDebt), numeric: true, total: sum(data.invoices, row => row.remainingDebt) },
      ...(canViewCost ? [{ header: 'التكلفة', cell: (row: ReportsData['invoices'][number]) => n(row.cost), numeric: true, total: sum(data.invoices, row => row.cost) }] : []),
      ...(canViewProfit ? [{ header: 'الربح', cell: (row: ReportsData['invoices'][number]) => n(row.profit), numeric: true, total: sum(data.invoices, row => row.profit) }] : []),
    ]} />
    <PrintTable title="جرد المخزون" note="الكميات الحالية" rows={data.products} columns={[
      { header: 'المنتج', cell: row => row.name },
      { header: 'الباركود', cell: row => row.code || '—' },
      { header: 'الكمية', cell: row => qtyLabel(row.quantity, row.byWeight), numeric: true, total: sum(data.products, row => row.quantity) },
      ...(canViewCost ? [{ header: 'قيمة التكلفة', cell: (row: ReportsData['products'][number]) => n(row.quantity * (row.costPrice || 0)), numeric: true, total: sum(data.products, row => row.quantity * (row.costPrice || 0)) }] : []),
      { header: 'سعر البيع', cell: row => n(row.sellPrice), numeric: true },
      { header: 'القيمة البيعية', cell: row => n(row.quantity * row.sellPrice), numeric: true, total: sum(data.products, row => row.quantity * row.sellPrice) },
    ]} />
    <PrintTable title="ديون العملاء" note="الأرصدة الحالية" rows={data.customerDebts} columns={[
      { header: 'العميل', cell: row => row.name },
      { header: 'الهاتف', cell: row => row.phone || '—' },
      { header: 'آخر فاتورة', cell: row => row.lastInvoiceDate ? formatBaghdadDateTime(row.lastInvoiceDate).date : '—' },
      { header: 'أقدم دين (يوم)', cell: row => row.oldestDays ?? '—', numeric: true },
      { header: 'الرصيد', cell: row => n(row.balance), numeric: true, total: sum(data.customerDebts, row => row.balance) },
    ]} />
  </section>;
}
