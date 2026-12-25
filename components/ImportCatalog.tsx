'use client';
import { useState } from 'react';
import { supabase } from '@/lib/supabase';
import { invalidateCache } from '@/src/lib/fast-cache';
const columns = ['المنتج', 'الباركود', 'التكلفة', 'البيع', 'الكمية', 'قطع الكارتون', 'درزن', 'الصلاحية'];
async function template() {
  const { Workbook } = (await import('exceljs')).default;
  const book = new Workbook(),
    sheet = book.addWorksheet('المنتجات', { views: [{ rightToLeft: true }] });
  sheet.addRow(columns).font = { bold: true };
  sheet.columns.forEach((c) => {
    c.width = 22;
  });
  sheet.getColumn(2).numFmt = '@';
  sheet.getColumn(8).numFmt = 'yyyy-mm-dd';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()]));
  a.download = 'Cashly-products.xlsx';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
async function readFile(file: File) {
  if (!/\.xlsx$/i.test(file.name) || file.size > 2000000) throw Error('اختر ملف xlsx حتى 2 ميجابايت');
  const { Workbook } = (await import('exceljs')).default;
  const book = new Workbook();
  try { await book.xlsx.load(await file.arrayBuffer()); } catch { throw Error('الملف غير صالح. احفظه بصيغة xlsx ثم أعد المحاولة'); }
  const sheet = book.worksheets[0];
  if (
    !sheet ||
    book.worksheets.length !== 1 ||
    sheet.rowCount > 2001 ||
    sheet.columnCount > 8 ||
    columns.some((c, i) => sheet.getCell(1, i + 1).text.trim() !== c)
  )
    throw Error('استخدم القالب بورقة واحدة وحتى 2000 منتج');
  const rows: Row[] = [],
    seen = new Set<string>();
  sheet.eachRow((row, i) => {
    if (i === 1) return;
    const values = columns.map((_, j) => row.getCell(j + 1).value);
    if (values.every((v) => v == null || v === '')) return;
    const [name, sku, cost, price, qty, carton, dozen, date] = values;
    const expiry = date instanceof Date ? date.toISOString().slice(0, 10) : date || null;
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      typeof sku !== 'string' ||
      !sku.trim() ||
      [cost, price, qty].some((n) => typeof n !== 'number' || n < 0) ||
      !Number.isInteger(qty) ||
      (carton != null &&
        (typeof carton !== 'number' || !Number.isInteger(carton) || carton < 2 || carton > 100000)) ||
      ![null, 0, 1, 'نعم', 'لا'].includes(dozen as string) ||
      (expiry &&
        (typeof expiry !== 'string' ||
          !/^\d{4}-\d\d-\d\d$/.test(expiry) ||
          !Number.isFinite(Date.parse(expiry)) ||
          new Date(expiry).toISOString().slice(0, 10) !== expiry))
    )
      throw Error('راجع السطر ' + i + ' · الباركود نص والأسعار والكمية أرقام');
    const key = sku.trim().toLowerCase();
    if (seen.has(key)) throw Error('باركود مكرر في السطر ' + i);
    seen.add(key);
    rows.push({
      name: name.trim(),
      sku: sku.trim(),
      cost,
      price,
      qty,
      carton,
      dozen: dozen === 1 || dozen === 'نعم',
      expiry,
    });
  });
  if (!rows.length) throw Error('الملف فارغ');
  return rows;
}
type Row = {
  name: string;
  sku: string;
  qty: unknown;
  price: unknown;
  cost: unknown;
  carton: unknown;
  expiry: unknown;
  dozen: boolean;
};
export function ImportCatalog({
  store,
  warehouses,
  reload,
}: {
  store: string;
  warehouses: { id: string; name: string }[];
  reload: () => Promise<void>;
}) {
  const [rows, set] = useState<Row[]>([]),
    [wh, pick] = useState(''),
    [busy, wait] = useState(false),
    [message, say] = useState('');
  async function run(action: () => Promise<void>) {
    wait(true);
    say('');
    try {
      await action();
    } catch (e) {
      say(e instanceof Error ? e.message : 'تعذّر إكمال الاستيراد، راجع المخزون قبل المحاولة مجدداً');
    } finally {
      wait(false);
    }
  }
  return (
    <details className="rounded-xl border border-white/10 p-4 text-sm">
      <summary className="cursor-pointer font-bold">استيراد المنتجات من Excel</summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        <p>
          للمنتجات الجديدة فقط. أدخل أول خمسة أعمدة بالترتيب. الباركود نص، الكمية بالقطعة، الدرزن نعم أو لا،
          والتاريخ YYYY-MM-DD.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="text-orange-300" onClick={() => run(template)}>
            تحميل القالب
          </button>
          <select aria-label="مخزن الاستيراد" value={wh} onChange={(e) => pick(e.target.value)}>
            <option value="">اختر المخزن</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
          <input
            type="file"
            accept=".xlsx"
            aria-label="ملف المنتجات"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) {
                set([]);
                void run(async () => set(await readFile(f)));
              }
            }}
          />
        </div>
        {!!rows.length && (
          <>
            <div className="max-h-52 overflow-auto">
              <table className="w-full text-right">
                <thead>
                  <tr>
                    {columns.map((c) => (
                      <th key={c}>{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.sku}>
                      {[
                        r.name,
                        r.sku,
                        r.cost,
                        r.price,
                        r.qty,
                        r.carton,
                        r.dozen ? 'نعم' : 'لا',
                        r.expiry,
                      ].map((v, i) => (
                        <td key={i}>{String(v ?? '—')}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button
              type="button"
              className="rounded-xl bg-orange-600 p-2 disabled:opacity-50"
              disabled={!wh}
              onClick={() =>
                run(async () => {
                  const { error, data } = await supabase.rpc('import_catalog', {
                    p_store: store,
                    p_warehouse: wh,
                    p_rows: rows,
                  });
                  if (error)
                    throw Error(
                      error.code === 'P0001'
                        ? error.message
                        : 'تعذّر تأكيد الاستيراد، حدّث المخزون وتحقق من الباركود',
                    );
                  set([]);
                  invalidateCache('products');
                  invalidateCache('dashboard');
                  say('تم استيراد ' + data + ' منتج');
                  // The import is saved already: a failed refresh must not look like a failed import.
                  await reload().catch(() => say('تم استيراد ' + data + ' منتج. حدّث الصفحة لعرضها'));
                })
              }
            >
              تأكيد استيراد {rows.length} منتج
            </button>
          </>
        )}
      </fieldset>
      <p role="status">{busy ? 'جارٍ التحقق…' : message}</p>
    </details>
  );
}
