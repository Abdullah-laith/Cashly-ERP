'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { FileUp, X } from 'lucide-react';
import HelpTip from '@/components/HelpTip';
import { useOrganization } from '@/components/organization-provider';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { catalogPages } from '@/lib/catalog-pages';
import { businessProfile, storeFeatures } from '@/lib/business-profiles';
import { currencyDecimals, currencySymbol, formatMoney, getSystemCurrency, useCurrencySubscription } from '@/lib/currency';
import { friendlyError } from '@/lib/friendly-error';
import { FIELDS, findColumns, guessKind, prepare, savedUnderOtherName, type Columns, type ContactRow, type Dot, type Kind, type ProductRow } from '@/lib/import-data';
import { baghdadDayKey } from '@/lib/month-selection';
import { readHtml, readTables, readText, type SheetTable } from '@/lib/read-tables';
import { soundEngine } from '@/lib/sound-engine';
import { supabase } from '@/lib/supabase';
import { invalidateCache } from '@/src/lib/fast-cache';

const KINDS: Record<Kind, { label: string; one: string; total: string; link: string; linkLabel: string }> = {
  products: { label: 'منتجات ومخزون', one: 'منتج', total: 'قيمة المخزون بسعر الشراء', link: '/dashboard/inventory', linkLabel: 'افتح المخزون' },
  customers: { label: 'زبائن وديونهم', one: 'زبون', total: 'مجموع الديون على الزبائن', link: '/dashboard/debts', linkLabel: 'افتح الديون' },
  suppliers: { label: 'موردين وحسابهم', one: 'مورد', total: 'مجموع المطلوب للموردين', link: '/dashboard/purchases/suppliers', linkLabel: 'افتح الموردين' },
};
const SHOWN = 50;
const field = 'h-10 w-full rounded-xl border border-white/10 bg-[#18181B] px-3 text-sm';
const choice = 'cursor-pointer rounded-xl border border-white/10 px-4 py-2 text-sm font-semibold text-slate-300 hover:bg-white/[0.04] has-checked:border-orange-500 has-checked:bg-orange-500/15 has-checked:text-orange-200 has-focus-visible:ring-2 has-focus-visible:ring-orange-500/40';
const count = (value: number) => value.toLocaleString('en-US');

export default function ImportPage() {
  useCurrencySubscription();
  const { organizationId, organization } = useOrganization();
  const byWeight = Boolean(organization?.sells_by_weight);
  const base = getSystemCurrency();
  const [source, setSource] = useState('');
  const [tables, setTables] = useState<SheetTable[]>([]);
  const [sheet, setSheet] = useState(0);
  const [kind, setKind] = useState<Kind>('products');
  const [header, setHeader] = useState(-1);
  const [columns, setColumns] = useState<Columns>({});
  // A menu or a price list of services is not counted. A file with quantities is stock unless the owner says otherwise.
  const made = storeFeatures(organization).made;
  const [pickedMade, setMade] = useState<boolean | null>(null);
  const noStock = made && (pickedMade ?? (columns.qty === undefined && businessProfile(organization.business_category).on.includes('made')));
  const [dot, setDot] = useState<Dot>();
  const [sameCurrency, setSameCurrency] = useState(false);
  const [pasted, setPasted] = useState('');
  const [warehouses, setWarehouses] = useState<{ id: string; name: string }[]>([]);
  const [warehouse, setWarehouse] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null);
  const [done, setDone] = useState(0);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(null);

  useEffect(() => {
    if (!organizationId) return;
    void supabase.from('warehouses').select('id,name,is_default').is('deleted_at', null).order('is_default', { ascending: false }).order('created_at').then(({ data, error: failure }) => {
      if (failure) return setError(friendlyError(failure, 'تعذر تحميل المخازن، حدّث الصفحة'));
      setWarehouses(data || []);
      setWarehouse(data?.[0]?.id || '');
    });
  }, [organizationId]);

  const [saved, setSaved] = useState<{ kind: Kind; people: { name: string | null; phone: string | null }[] } | null>(null);
  useEffect(() => {
    if (!organizationId || kind === 'products' || !tables.length) return;
    let current = true;
    void catalogPages<{ name: string | null; phone: string | null }>((a, b) => supabase.from(kind).select('name,phone').is('deleted_at', null).order('created_at').order('id').range(a, b))
      .then(({ data, error: failure }) => { if (current && !failure) setSaved({ kind, people: data || [] }); });
    return () => { current = false; };
  }, [organizationId, kind, tables]);

  const rows = tables[sheet]?.rows;
  const prepared = useMemo(
    () => rows ? prepare(kind, rows, header, columns, { currency: base, decimals: currencyDecimals(base), dot, today: baghdadDayKey(), byWeight }) : null,
    [rows, kind, header, columns, base, dot, byWeight],
  );

  const chooseKind = (next: Kind, from = rows || []) => {
    const found = findColumns(next, from);
    setKind(next); setHeader(found.header); setColumns(found.columns); setMade(null); setDot(undefined); setSameCurrency(false); setResult(null); setError('');
  };
  const chooseSheet = (index: number, from = tables) => {
    setSheet(index);
    chooseKind(guessKind(from[index].rows, `${source} ${from[index].name}`), from[index].rows);
  };
  const open = (name: string, found: SheetTable[]) => {
    // Start from the biggest table: files often carry a small title or notes table too.
    const biggest = found.reduce((best, table, index) => table.rows.length > found[best].rows.length ? index : best, 0);
    setSource(name); setTables(found); setPasted('');
    setSheet(biggest);
    chooseKind(guessKind(found[biggest].rows, `${name} ${found[biggest].name}`), found[biggest].rows);
  };
  const reset = () => { setTables([]); setSource(''); setPasted(''); setResult(null); setError(''); };

  const readFile = async (file: File | undefined) => {
    if (!file || busy) return;
    reset(); setBusy('reading');
    try { open(file.name, await readTables(file)); } catch (failure) { setError(friendlyError(failure, 'تعذر قراءة الملف')); } finally { setBusy(null); }
  };
  const readPasted = (found: SheetTable[]) => {
    const filled = found.filter(table => table.rows.some(row => row.length));
    if (filled.length) open('جدول منسوخ', filled); else setError('ما لقينا جدول بالنص. انسخ الأعمدة كلها، أو اكتب كل اسم ومبلغه بسطر');
  };

  const elsewhere = useMemo(() => prepared && kind !== 'products' && saved?.kind === kind ? savedUnderOtherName(prepared.rows as ContactRow[], saved.people) : [], [prepared, kind, saved]);
  const missing = prepared ? FIELDS[kind].filter(item => item.required && columns[item.key] === undefined).map(item => item.label) : [];
  const foreign = prepared?.currency && !sameCurrency;
  const ready = !!prepared?.rows.length && !missing.length && !prepared.asksDot && !foreign && (kind !== 'products' || !!warehouse);

  const save = async () => {
    if (!prepared || !ready || busy) return;
    setBusy('saving'); setError(''); setDone(0);
    const size = kind === 'products' ? 200 : 500;
    let added = 0, sent = 0;
    try {
      for (; sent < prepared.rows.length; sent += size) {
        const part = prepared.rows.slice(sent, sent + size);
        const { data, error: failure } = kind === 'products'
          ? await supabase.rpc('import_catalog', { p_store: organizationId, p_warehouse: warehouse, p_rows: noStock ? part.map(row => ({ ...row, qty: 0, no_stock: true })) : part })
          : await supabase.rpc('import_contacts', { p_store: organizationId, p_kind: kind, p_rows: part });
        if (failure) throw failure;
        added += Number(data);
        setDone(sent + part.length);
      }
      soundEngine.playSave();
      setResult({ added, skipped: prepared.rows.length - added });
    } catch (failure) {
      console.error('Import failed:', failure);
      setError(`${friendlyError(failure, 'توقف الاستيراد')}. ${sent ? `وصلنا لـ ${count(sent)} من ${count(prepared.rows.length)}. ` : ''}اضغط الزر مرة ثانية ونكمل، والمحفوظ ما يتكرر.`);
    } finally {
      for (const name of ['products', 'dashboard', 'sales']) invalidateCache(name);
      setBusy(null);
    }
  };

  const width = Math.max(0, ...(rows || []).slice(0, 200).map(row => row.length));
  const columnName = (column: number) => {
    const title = header >= 0 ? rows?.[header][column] : undefined;
    const sample = rows?.slice(header + 1).find(row => row[column] !== undefined && row[column] !== '')?.[column];
    return title ? String(title) : `العمود ${column + 1}${sample === undefined ? '' : ` (${String(sample).slice(0, 25)})`}`;
  };
  // A shop that counts pieces is not asked about kilos.
  const fields = FIELDS[kind].filter(item => item.key !== 'weight' || byWeight);
  const unused = header >= 0 ? (rows?.[header] || []).filter((title, column) => title !== '' && !fields.some(item => columns[item.key] === column)) : [];
  const shown = fields.filter(item => columns[item.key] !== undefined && item.key !== 'paid' && !(noStock && item.key === 'qty'));
  const cell = (row: ProductRow | ContactRow, key: string) => {
    const value = (row as unknown as Record<string, unknown>)[key];
    if (['price', 'cost', 'amount'].includes(key)) return formatMoney(Number(value));
    return value === null || value === undefined ? '—' : value === true ? 'نعم' : value === false ? 'لا' : typeof value === 'number' ? count(value) : String(value);
  };

  return <div dir="rtl" className="min-h-screen min-w-0 space-y-5 bg-[#09090B] p-4 text-slate-100 sm:p-8">
    <div>
      <div className="flex items-center gap-1"><h1 className="text-2xl font-bold">عندك بيانات قديمة؟</h1><HelpTip title="عندك بيانات قديمة؟">ارفع الملف، وتأكد إن كل عمود بمكانه الصحيح، وقارن المجموع ويا دفترك، بعدها اضغط إضافة. الدين القديم ينضاف على الزبون وتقدر تستلم منه دفعات، بس ما ينحسب بيع ولا ربح. الموجود بالنظام ما يتغير ولا يتكرر إذا رفعت نفس الملف مرة ثانية.</HelpTip></div>
      <p className="mt-1 text-sm text-slate-400">ارفع ملفك القديم ونرتبه بمكانه: المنتجات، الزبائن وديونهم، والموردين.</p>
    </div>

    {!tables.length ? <Card><CardContent className="space-y-5">
      <label
        onDragOver={event => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => { event.preventDefault(); setDragging(false); void readFile(event.dataTransfer.files[0]); }}
        className={`flex min-h-44 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed p-6 text-center has-focus-visible:ring-2 has-focus-visible:ring-orange-500/40 ${dragging ? 'border-orange-500 bg-orange-500/10' : 'border-white/20 hover:border-white/40'}`}>
        <FileUp className="h-8 w-8 text-[#E8B04B]" strokeWidth={1.6} aria-hidden />
        <strong className="text-base">{busy === 'reading' ? 'جاري قراءة الملف...' : 'اختر الملف أو اسحبه هنا'}</strong>
        <span className="text-sm text-slate-400">Excel أو Word أو CSV أو OpenDocument، لحد 10 ميجابايت</span>
        <input type="file" className="sr-only" disabled={!!busy} accept=".xlsx,.xlsm,.xls,.docx,.ods,.csv,.tsv,.txt,.html,.htm" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void readFile(file); }} />
      </label>
      <div className="space-y-2">
        <label htmlFor="pasted" className="block text-sm font-semibold">أو الصق الجدول هنا</label>
        <textarea id="pasted" rows={4} value={pasted} placeholder={'أحمد علي\t250,000'} onChange={event => { setPasted(event.target.value); setError(''); }}
          onPaste={event => { const html = event.clipboardData.getData('text/html'); if (/<table[\s>]/i.test(html)) { event.preventDefault(); readPasted(readHtml(html)); } }}
          className="w-full rounded-xl border border-white/10 bg-[#18181B] px-3 py-2 text-sm" />
        {pasted.trim() && <Button size="lg" onClick={() => readPasted(readText('', pasted, false))}>رتّب المنسوخ</Button>}
        <p className="text-sm leading-6 text-slate-400">Google Sheets: من «ملف» اختر «تنزيل» ثم «Microsoft Excel» وارفعه، أو انسخ الجدول والصقه. ملف PDF والوورد القديم: انسخ الجدول والصقه.</p>
      </div>
      <p className="text-xs text-slate-500">الملف ينقرأ داخل جهازك وما ينرفع لأي مكان. ينحفظ بس الجدول اللي توافق عليه.</p>
    </CardContent></Card> : <>
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 max-w-full truncate rounded-xl border border-white/10 bg-[#141417] px-3 py-2 text-sm" dir="auto">{source}</span>
        {tables.length > 1 && <div className="w-64 max-w-full"><select aria-label="الورقة أو الجدول" className={field} value={sheet} disabled={!!busy} onChange={event => chooseSheet(Number(event.target.value))}>{tables.map((table, index) => <option key={index} value={index}>{table.name || `ورقة ${index + 1}`} ({count(table.rows.length)} سطر)</option>)}</select></div>}
        <Button variant="outline" size="lg" disabled={!!busy} onClick={reset}><X aria-hidden /> ملف ثاني</Button>
      </div>

      <Card><CardContent className="space-y-5">
        <fieldset disabled={!!busy}>
          <legend className="mb-2 text-sm font-semibold">شنو بهذا الجدول؟</legend>
          <div className="flex flex-wrap gap-2">{(Object.keys(KINDS) as Kind[]).map(item => <label key={item} className={choice}><input type="radio" name="kind" className="sr-only" checked={kind === item} onChange={() => chooseKind(item)} />{KINDS[item].label}</label>)}</div>
        </fieldset>
        <fieldset disabled={!!busy}>
          <legend className="mb-2 text-sm font-semibold">تأكد إن كل خانة ماخذة عمودها الصحيح</legend>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{fields.map(item => <label key={item.key} className="min-w-0 space-y-1 text-sm text-slate-300">
            <span>{item.label}{item.required && ' *'}</span>
            <select className={field} value={columns[item.key] ?? ''} onChange={event => { const next = { ...columns }; if (event.target.value === '') delete next[item.key]; else next[item.key] = Number(event.target.value); setColumns(next); setResult(null); }}>
              <option value="">ماكو</option>
              {Array.from({ length: width }, (_, column) => <option key={column} value={column}>{columnName(column)}</option>)}
            </select>
          </label>)}</div>
          {!!unused.length && <p className="mt-3 text-sm text-slate-400">أعمدة ما راح تنقرأ: {unused.join('، ')}</p>}
          {header < 1 && <label className="mt-3 flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={header === 0} onChange={event => { setHeader(event.target.checked ? 0 : -1); setResult(null); }} /> السطر الأول عناوين، مو بيانات</label>}
        </fieldset>
        {kind === 'products' && made && <label className="flex items-start gap-3 rounded-xl border border-white/10 p-4 text-sm leading-6 text-slate-300"><input type="checkbox" className="mt-1 accent-[#F97316]" checked={noStock} disabled={!!busy} onChange={event => { setMade(event.target.checked); setResult(null); }} /><span>هذي أكلات أو خدمات، تنباع بدون كمية<span className="block text-slate-400">شيل الإشارة إذا الملف بيه مواد تنحسب بالمخزن، مثل البيبسي.</span></span></label>}
        {kind === 'products' && !noStock && warehouses.length > 1 && <label className="block max-w-xs space-y-1 text-sm text-slate-300"><span>تنضاف الكميات على مخزن</span><select className={field} value={warehouse} disabled={!!busy} onChange={event => setWarehouse(event.target.value)}>{warehouses.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>}
        {(prepared?.asksDot || dot) && <fieldset disabled={!!busy} className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <legend className="sr-only">معنى النقطة بالمبالغ</legend>
          <p className="mb-3 text-sm font-semibold text-amber-200">بملفك أرقام مكتوبة مثل 250.000 شنو تقصد بيها؟</p>
          <div className="flex flex-wrap gap-2">{([['thousands', '250 ألف'], ['decimal', '250 فقط']] as Array<[Dot, string]>).map(([value, label]) => <label key={value} className={choice}><input type="radio" name="dot" className="sr-only" checked={dot === value} onChange={() => { setDot(value); setResult(null); }} />{label}</label>)}</div>
        </fieldset>}
        {prepared?.currency && <label className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm leading-6 text-amber-200">
          <input type="checkbox" className="mt-1" checked={sameCurrency} disabled={!!busy} onChange={event => setSameCurrency(event.target.checked)} />
          <span>بالملف مبالغ مكتوبة بـ{currencySymbol(prepared.currency)}، وحسابك بـ{currencySymbol(base)}. ما نحوّل العملة: 100 بالملف تنحفظ 100 {currencySymbol(base)}. أشّر هنا إذا الأرقام أصلاً بـ{currencySymbol(base)}، وإلا حوّلها بالملف أول.</span>
        </label>}
      </CardContent></Card>

      {prepared && <Card><CardContent className="space-y-4">
        {missing.length ? <p role="status" className="text-sm text-amber-200">حدد عمود «{missing.join('» و«')}» حتى نكمل.</p> : <>
          <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
            <p><span className="block text-sm text-slate-400">راح ينضاف</span><strong className="text-2xl tabular-nums">{count(prepared.rows.length)} {KINDS[kind].one}</strong></p>
            {!(kind === 'products' && noStock) && <><p><span className="block text-sm text-slate-400">{KINDS[kind].total}</span><strong className="text-2xl tabular-nums">{formatMoney(prepared.total)}</strong></p>
            <p className="text-sm text-slate-400">قارن المجموع ويا ملفك قبل ما تضيف.</p></>}
          </div>
          {!!prepared.notes.length && <ul className="list-disc space-y-1 pr-5 text-sm leading-6 text-slate-300">{prepared.notes.map(note => <li key={note}>{note}</li>)}</ul>}
          {!!elsewhere.length && !result && <details open className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm">
            <summary className="cursor-pointer font-semibold text-amber-200">{count(elsewhere.length)} رقم هاتف مسجّل عندك باسم ثاني</summary>
            <p className="mt-2 text-slate-300">الرقم هو اللي يحدد الشخص، فالمبلغ يروح للاسم المسجّل عندك. إذا هم شخصين، غيّر الرقم أو امسحه بالملف قبل الإضافة.</p>
            <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto">{elsewhere.slice(0, 200).map(item => <li key={item.line}><strong className="tabular-nums">السطر {item.line}:</strong> «{item.name}» مسجّل عندك باسم «{item.owner}»</li>)}</ul>
          </details>}
          {!!prepared.problems.length && <details open className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-sm">
            <summary className="cursor-pointer font-semibold text-rose-200">{count(prepared.problems.length)} سطر ما راح ينضاف</summary>
            <p className="mt-2 text-slate-300">صلّحها بالملف وارفعه مرة ثانية قبل الإضافة أو بعدها، الموجود ما يتكرر.</p>
            <ul className="mt-3 max-h-60 space-y-2 overflow-y-auto">{prepared.problems.slice(0, 200).map((problem, index) => <li key={index}><strong className="tabular-nums">السطر {problem.line}:</strong> {problem.reason} <span className="text-slate-400" dir="auto">{problem.text}</span></li>)}</ul>
            {prepared.problems.length > 200 && <p className="mt-2 text-slate-400">هاي أول 200 مشكلة.</p>}
          </details>}
          {!!prepared.rows.length && <div className="max-h-96 overflow-auto rounded-xl border border-white/[0.07]" tabIndex={0} role="region" aria-label="معاينة البيانات">
            <table className="w-full min-w-[640px] text-right text-sm">
              <thead className="sticky top-0 bg-[#18181B] text-xs text-slate-300"><tr><th className="px-3 py-2">السطر</th>{shown.map(item => <th key={item.key} className="px-3 py-2">{item.label}</th>)}</tr></thead>
              <tbody>{prepared.rows.slice(0, SHOWN).map(row => <tr key={row.line} className="border-t border-white/[0.07]"><td className="px-3 py-2 tabular-nums text-slate-500">{row.line}</td>{shown.map(item => <td key={item.key} className="max-w-72 truncate px-3 py-2 tabular-nums" dir="auto">{cell(row, item.key)}</td>)}</tr>)}</tbody>
            </table>
            {prepared.rows.length > SHOWN && <p className="border-t border-white/[0.07] px-3 py-2 text-xs text-slate-400">هاي أول {SHOWN} من {count(prepared.rows.length)}. الباقي ينضاف وياها.</p>}
          </div>}
        </>}
        {result ? <div role="status" className="space-y-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm leading-6">
          <p className="font-semibold text-emerald-200">انضاف {count(result.added)} {KINDS[kind].one}.{result.skipped > 0 && ` ${count(result.skipped)} موجود من قبل وبقى مثل ما هو.`}</p>
          {tables.length > 1 && <p className="text-slate-300">إذا بالملف ورقة ثانية، اخترها من فوق وضيفها.</p>}
          <Link href={KINDS[kind].link} className={buttonVariants({ size: 'lg' })}>{KINDS[kind].linkLabel}</Link>
        </div> : <Button size="lg" className="h-11 px-6" disabled={!ready || !!busy} onClick={() => void save()}>{busy === 'saving' ? `جاري الإضافة ${count(done)} من ${count(prepared.rows.length)}...` : `إضافة ${count(prepared.rows.length)} ${KINDS[kind].one}`}</Button>}
      </CardContent></Card>}
    </>}
    {error && <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/15 px-4 py-3 text-sm leading-6 text-rose-200">{error}</p>}
  </div>;
}
