// Turns a table read from an old file into rows the store can take. It never guesses about money:
// what is unclear is asked about or listed with its line number, and is left out until fixed.
import { normalizeCustomerPhone, normalizeCustomerText } from './customer-normalization';
import type { Cell } from './read-tables';

export type Kind = 'products' | 'customers' | 'suppliers';
export type Columns = Record<string, number>;
type Field = { key: string; label: string; required?: boolean; words: string[] };

const PHONE = ['رقم الهاتف', 'الهاتف', 'رقم الموبايل', 'الموبايل', 'موبايل', 'رقم التلفون', 'التلفون', 'تلفون', 'هاتف', 'جوال', 'phone', 'mobile', 'tel'];
const ADDRESS = ['العنوان', 'عنوان', 'المنطقة', 'السكن', 'المحافظة', 'address', 'city'];
const PAID = ['المدفوع', 'مدفوع', 'المبلغ المدفوع', 'الواصل', 'واصل', 'المسدد', 'التسديد', 'المقبوض', 'paid'];

export const FIELDS: Record<Kind, Field[]> = {
  products: [
    { key: 'name', label: 'اسم المنتج', required: true, words: ['اسم المنتج', 'المنتج', 'اسم المادة', 'المادة', 'اسم الصنف', 'الصنف', 'اسم البضاعة', 'البضاعة', 'السلعة', 'المواد', 'الاسم', 'اسم', 'البيان', 'الوصف', 'product', 'item', 'name', 'description'] },
    { key: 'price', label: 'سعر البيع', required: true, words: ['سعر البيع', 'البيع', 'بيع', 'سعر المفرد', 'المفرد', 'مفرد', 'سعر القطعة', 'السعر', 'سعر', 'selling price', 'sell price', 'sale price', 'price'] },
    { key: 'cost', label: 'سعر الشراء (التكلفة)', words: ['سعر الشراء', 'الشراء', 'شراء', 'سعر التكلفة', 'التكلفة', 'الكلفة', 'سعر الكلفة', 'كلفة', 'تكلفة', 'راس المال', 'purchase price', 'buy price', 'cost'] },
    { key: 'qty', label: 'الكمية', words: ['الكمية', 'كمية', 'العدد', 'عدد', 'المخزون', 'الموجود', 'المتوفر', 'المتبقي', 'الرصيد', 'quantity', 'qty', 'stock'] },
    { key: 'sku', label: 'الباركود', words: ['الباركود', 'باركود', 'رمز المنتج', 'رمز المادة', 'رقم المادة', 'الكود', 'كود', 'الرمز', 'رمز', 'barcode', 'sku', 'code'] },
    { key: 'expiry', label: 'تاريخ الصلاحية', words: ['تاريخ الصلاحية', 'الصلاحية', 'صلاحية', 'تاريخ الانتهاء', 'الانتهاء', 'النفاذ', 'اكسباير', 'expiry', 'expiration', 'exp'] },
    { key: 'carton', label: 'قطع الكارتون', words: ['قطع الكارتون', 'الكارتون', 'كارتون', 'التعبئة', 'carton'] },
    { key: 'dozen', label: 'يباع درزن', words: ['درزن', 'dozen'] },
    { key: 'weight', label: 'يباع بالوزن', words: ['يباع بالوزن', 'بالوزن', 'وحدة القياس', 'الوحدة', 'unit'] },
  ],
  customers: [
    { key: 'name', label: 'اسم الزبون', required: true, words: ['اسم الزبون', 'الزبون', 'اسم العميل', 'العميل', 'الزبائن', 'العملاء', 'اسم المشتري', 'الاسم الكامل', 'الاسم', 'اسم', 'customer', 'client', 'name'] },
    { key: 'amount', label: 'الدين الباقي عليه', words: ['المتبقي', 'المبلغ المتبقي', 'الباقي', 'باقي', 'الدين المتبقي', 'الدين', 'دين', 'مبلغ الدين', 'الديون', 'ديون', 'المطلوب', 'المستحق', 'الرصيد', 'رصيد', 'عليه', 'الحساب', 'المبلغ', 'مبلغ', 'المجموع', 'الاجمالي', 'remaining', 'balance', 'debt', 'due', 'amount', 'total'] },
    { key: 'paid', label: 'المدفوع (ينطرح من الدين)', words: PAID },
    { key: 'phone', label: 'رقم الهاتف', words: PHONE },
    { key: 'address', label: 'العنوان', words: ADDRESS },
    { key: 'date', label: 'تاريخ الدين', words: ['تاريخ الدين', 'التاريخ', 'تاريخ', 'اخر حركة', 'date'] },
  ],
  suppliers: [
    { key: 'name', label: 'اسم المورد', required: true, words: ['اسم المورد', 'المورد', 'الموردون', 'الموردين', 'اسم المجهز', 'المجهز', 'اسم الشركة', 'الشركة', 'الوكيل', 'الاسم', 'اسم', 'supplier', 'vendor', 'company', 'name'] },
    { key: 'amount', label: 'المبلغ الباقي له', words: ['المستحق له', 'المتبقي', 'المبلغ المتبقي', 'الباقي', 'باقي', 'له', 'المطلوب', 'المستحق', 'الدين', 'دين', 'الديون', 'الرصيد', 'رصيد', 'الحساب', 'المبلغ', 'مبلغ', 'المجموع', 'الاجمالي', 'remaining', 'balance', 'debt', 'due', 'amount', 'total'] },
    { key: 'paid', label: 'المدفوع (ينطرح من المبلغ)', words: PAID },
    { key: 'phone', label: 'رقم الهاتف', words: PHONE },
    { key: 'address', label: 'العنوان', words: ADDRESS },
  ],
};
const HINTS: Record<Kind, RegExp> = {
  products: /منتج|مخزون|مخزن|المواد|بضاع|بضائع|جرد|product|stock|inventory/,
  customers: /زبون|زبائن|زباين|عميل|عملاء|ديون|دين|customer|debt/,
  suppliers: /مورد|مجهز|supplier|vendor/,
};
const KINDS = Object.keys(FIELDS) as Kind[];
const key = (value: Cell | undefined) => normalizeCustomerText(String(value ?? '')).replace(/[:*()\-_.]/g, '');

// Whole words only: the name "جاسم" holds "اسم" and "دينار" holds "دين", and neither is a title.
const spaced = (text: string) => ` ${text.split(/[\s:*()\-_./]+/).map(word => key(word).replace(/^ال(?=..)/, '')).filter(Boolean).join(' ')} `;

/** How well a title names a field: an exact match beats a word inside a longer title, and earlier words beat later ones. */
function fit(field: Field, title: Cell | undefined) {
  if (typeof title !== 'string' || !key(title) || title.length > 40) return 0;
  const exact = field.words.findIndex(word => key(word) === key(title));
  if (exact >= 0) return 1000 - exact;
  const inside = field.words.findIndex(word => word.length > 2 && spaced(title).includes(spaced(word)));
  return inside >= 0 ? 500 - inside : 0;
}

function matchHeader(kind: Kind, row: Cell[]): Columns {
  // A row with an amount in it is data, never titles.
  if (row.some(cell => amountOf(cell).value !== null)) return {};
  const pairs = FIELDS[kind].flatMap(field => row.map((title, column) => ({ field: field.key, column, score: fit(field, title) })))
    .filter(pair => pair.score).sort((a, b) => b.score - a.score || a.column - b.column);
  const columns: Columns = {};
  for (const { field, column } of pairs) if (!(field in columns) && !Object.values(columns).includes(column)) columns[field] = column;
  // "Remaining" already has the payments taken off.
  if (columns.amount !== undefined && /متبقي|باقي|رصيد|remaining|balance/.test(key(row[columns.amount]))) delete columns.paid;
  return columns;
}

const isPhone = (value: Cell | undefined) => /^07\d{9}$/.test(normalizeCustomerPhone(String(value ?? '')));

/** Columns for one kind. header is -1 when the table has no title row. */
export function findColumns(kind: Kind, rows: Cell[][]): { header: number; columns: Columns } {
  let header = -1, columns: Columns = {};
  const wide = rows.some(row => row.length > 1);
  rows.slice(0, 30).forEach((row, index) => {
    const found = matchHeader(kind, row);
    if (Object.keys(found).length > Math.max(wide ? 1 : 0, Object.keys(columns).length)) { header = index; columns = found; }
  });
  if (header >= 0) return { header, columns };
  if (!wide) return { header, columns: { name: 0 } };
  // No titles: tell the columns apart by what is in them.
  const sample = rows.filter(row => row.length > 1).slice(0, 50);
  const width = Math.max(0, ...sample.map(row => row.length));
  const share = (column: number, test: (value: Cell) => boolean) => sample.filter(row => row[column] !== undefined && row[column] !== '' && test(row[column])).length * 2 > sample.length;
  const list = Array.from({ length: width }, (_, column) => column);
  const phone = kind === 'products' ? undefined : list.find(column => share(column, isPhone));
  const name = list.find(column => share(column, value => /[^\d\s.,٠-٩$]/.test(String(value)) && amountOf(value).value === null));
  const amount = list.filter(column => column !== phone && column !== name && share(column, value => amountOf(value).value !== null)).pop();
  const guess = { name, phone, [kind === 'products' ? 'price' : 'amount']: amount };
  return { header, columns: Object.fromEntries(Object.entries(guess).filter((entry): entry is [string, number] => entry[1] !== undefined)) };
}

/** What the table most likely holds; the person can always change it. */
export function guessKind(rows: Cell[][], title: string): Kind {
  const scores = KINDS.map(kind => {
    const { header, columns } = findColumns(kind, rows);
    if (header < 0) return HINTS[kind].test(key(title)) ? 1 : 0;
    // A header only this kind knows ("الباركود") says more than one they share ("الاسم").
    const own = Object.values(columns).filter(column => !KINDS.some(other => other !== kind && FIELDS[other].some(field => fit(field, rows[header][column]) > 900))).length;
    const above = [title, ...rows.slice(0, header).flat()].map(key).join(' ');
    return Object.keys(columns).length + own * 2 + (HINTS[kind].test(above) ? 1.5 : 0);
  });
  const best = Math.max(...scores);
  return best ? KINDS[scores.indexOf(best)] : 'customers';
}

const SIGNS: Array<[string, RegExp]> = [
  ['USD', /us\$|\$|usd|دولار( امريكي| أمريكي)?/gi], ['IQD', /د\.?\s?ع\.?|دينار( عراقي)?|iqd/gi], ['EUR', /€|eur|يورو/gi], ['TRY', /₺|try|ليرة/gi],
  ['SAR', /ر\.?\s?س\.?|sar|ريال/gi], ['AED', /د\.?\s?إ\.?|aed|درهم/gi], ['GBP', /£|gbp/gi],
];
export type Dot = 'decimal' | 'thousands';
type Amount = { value: number | null; currency?: string; unsure?: boolean };

/** Reads one amount. unsure: "250.000" is 250 in some programs and 250,000 in others. */
export function amountOf(cell: Cell | undefined, dot?: Dot): Amount {
  if (typeof cell === 'number') return { value: Number.isFinite(cell) ? cell : null };
  let text = String(cell ?? '').normalize('NFKC')
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/٫/g, '.').replace(/[٬،]/g, ',').replace(/−/g, '-');
  let currency: string | undefined;
  for (const [code, sign] of SIGNS) if (text.search(sign) >= 0) { currency = code; text = text.replace(sign, ''); break; }
  text = text.trim();
  const negative = /^-|-$|^\(.*\)$/.test(text);
  text = text.replace(/^[-+(]\s*|\s*[-)]$/g, '').replace(/^\d{1,3}(?: \d{3})+(?=$|[.,])/, match => match.replace(/ /g, ''));
  let value: number | null = null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) value = Number(text.replace(/,/g, ''));
  else if (/^\d{1,3}(\.\d{3}){2,}$/.test(text)) value = Number(text.replace(/\./g, ''));
  else if (/^[1-9]\d{0,2}\.\d{3}$/.test(text)) {
    if (!dot) return { value: null, currency, unsure: true };
    value = Number(dot === 'thousands' ? text.replace('.', '') : text);
  } else if (/^\d+(\.\d+)?$/.test(text)) value = Number(text);
  return { value: value !== null && negative ? -value : value, currency };
}

/** YYYY-MM-DD, or null when it is not a clear date. Day comes before month, as written in Iraq. */
export function dateOf(cell: Cell | undefined): string | null {
  const text = String(cell ?? '').normalize('NFKC').replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit))).trim();
  let year = 0, month = 0, day = 0;
  let parts = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(text);
  if (parts) [year, month, day] = parts.slice(1).map(Number);
  else if ((parts = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:[T ,].*)?$/.exec(text))) {
    [day, month, year] = parts.slice(1).map(Number);
    if (month > 12) [day, month] = [month, day];
    if (year < 100) year += 2000;
  } else if ((parts = /^(\d{1,2})[-/.](\d{4})$/.exec(text))) {
    // "06/2027" on a box means good until the end of that month.
    [month, year] = parts.slice(1).map(Number);
    day = new Date(Date.UTC(year, month, 0)).getUTCDate();
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1990 && year <= 2100 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}

export type ProductRow = { line: number; name: string; sku: string | null; cost: number; price: number; qty: number; weight: boolean; carton: number | null; dozen: boolean; expiry: string | null };
export type ContactRow = { line: number; name: string; phone: string | null; address: string | null; amount: number; date: string | null; lines: number };
export type Prepared = {
  rows: Array<ProductRow | ContactRow>;
  /** Lines that will not be saved, and why. */
  problems: Array<{ line: number; text: string; reason: string }>;
  /** Saved, but worth a look. */
  notes: string[];
  /** Another currency seen in the amounts. */
  currency: string | null;
  asksDot: boolean;
  total: number;
};

const BLANK = /^[-–—_.]*$/;
// Whole-cell match: a product called "مجموعة ألعاب" is not a totals line.
const TOTAL_ROW = /^(ال)?(اجمالي|مجموع)((ال)?(كلي|عام|نهائي|ديون|دين|مبالغ|مبلغ|حساب|مخزون))*[\d٠-٩.,٬،]*$|^(grand)?total$|^sum$/;
const MONEY_LIMIT = 1e12;

export function prepare(kind: Kind, rows: Cell[][], header: number, columns: Columns, options: { currency: string; decimals: number; dot?: Dot; today: string; byWeight?: boolean }): Prepared {
  const { currency: base, decimals } = options;
  const problems: Prepared['problems'] = [];
  const cellOf = (row: Cell[], field: string) => columns[field] === undefined ? undefined : row[columns[field]];
  const moneyFields = kind === 'products' ? ['price', 'cost'] : ['amount', 'paid'];
  const titles = header >= 0 ? rows[header].map(key).join('|') : null;
  const body = rows.map((row, index) => ({ row, line: index + 1 })).slice(header + 1)
    .filter(({ row }) => Object.values(columns).some(column => row[column] !== undefined && row[column] !== '') && row.map(key).join('|') !== titles);

  // One file writes its dots one way: any clear amount settles the unclear ones.
  let currency: string | null = null;
  let dot = options.dot, unsure = false, decimalSeen = false, thousandsSeen = false;
  for (const field of [...moneyFields, 'qty']) {
    if (columns[field] === undefined) continue;
    const cells = body.map(({ row }) => row[columns[field]]);
    for (const cell of field === 'qty' ? cells : [...cells, header >= 0 ? `${rows[header][columns[field]]}` : '']) {
      const amount = amountOf(cell);
      if (amount.currency && amount.currency !== base && field !== 'qty') currency = amount.currency;
      if (typeof cell !== 'string') continue;
      unsure ||= !!amount.unsure;
      decimalSeen ||= /\d{4,}[.٫]\d+|[,٬]\d{3}[.٫]\d+|[.٫]\d{1,2}(?!\d)/.test(cell);
      thousandsSeen ||= /\d[.]\d{3}[.]\d{3}/.test(cell);
    }
  }
  if (!dot && unsure && decimalSeen !== thousandsSeen) dot = decimalSeen ? 'decimal' : 'thousands';
  const asksDot = unsure && decimalSeen === thousandsSeen;

  let rounded = 0;
  const money = (row: Cell[], field: string, label: string): number | string => {
    const cell = cellOf(row, field);
    if (cell === undefined || BLANK.test(String(cell).trim())) return 0;
    const { value, unsure: open } = amountOf(cell, dot);
    if (open) return `${label} «${cell}» مو واضح، جاوب السؤال فوق`;
    if (value === null) return `${label} «${cell}» مو رقم`;
    if (value < 0) return `${label} سالب (${cell})`;
    if (value >= MONEY_LIMIT) return `${label} أكبر من المعقول`;
    const kept = Math.round(value * 10 ** decimals) / 10 ** decimals;
    if (Math.abs(kept - value) > 1e-6) rounded++;
    return kept;
  };

  const products: ProductRow[] = [];
  const contacts: ContactRow[] = [];
  const seen = new Map<string, number>();
  const byPhone = new Map<string, ContactRow>(), byName = new Map<string, ContactRow>();
  let badPhones = 0, badDates = 0, noCost = 0, belowCost = 0, freePrice = 0, totalLines = 0;
  const joined: string[] = [];
  const shared = new Set<string>();
  const failed = new Map<string, number>();

  for (const { row, line } of body) {
    const name = String(cellOf(row, 'name') ?? '').trim();
    const fail = (reason: string) => { if (name) failed.set(normalizeCustomerText(name), line); problems.push({ line, text: row.filter(cell => cell !== '' && cell !== undefined).join(' · ').slice(0, 120), reason }); };
    // The totals line is a sum of the rows above, not a row of its own. Its label can sit in any column.
    if (row.some(cell => typeof cell === 'string' && TOTAL_ROW.test(key(cell))) && (!name || TOTAL_ROW.test(key(name)))) { totalLines++; continue; }
    if (!name || BLANK.test(name)) { fail('الاسم فارغ'); continue; }
    if (name.length > 150) { fail('الاسم أطول من 150 حرف'); continue; }

    if (kind === 'products') {
      const price = money(row, 'price', 'سعر البيع'), cost = money(row, 'cost', 'سعر الشراء');
      if (typeof price === 'string') { fail(price); continue; }
      if (typeof cost === 'string') { fail(cost); continue; }
      if (BLANK.test(String(cellOf(row, 'price') ?? '').trim())) { fail('سعر البيع فارغ'); continue; }
      const qtyCell = cellOf(row, 'qty');
      const qtyRead = amountOf(qtyCell, dot);
      const qty = qtyCell === undefined || BLANK.test(String(qtyCell).trim()) ? 0 : qtyRead.value;
      // In a store that sells by weight, a fraction can only be kilograms.
      const weight = !!options.byWeight && (/^(نعم|yes|1|true|(ال)?وزن|(ال)?(كغم|كيلو|كيلوغرام|كيلوجرام)|kg)$/.test(key(cellOf(row, 'weight'))) || (qty !== null && !Number.isInteger(qty)));
      if (weight && qty !== null && Math.abs(qty * 1000 - Math.round(qty * 1000)) > 1e-6) { fail(`الوزن «${qtyCell}» لازم بالكيلو ولحد الغرام`); continue; }
      if (qty === null || (!weight && !Number.isInteger(qty)) || qty < 0 || qty > 1_000_000) { fail(qtyRead.unsure ? `الكمية «${qtyCell}» مو واضحة، جاوب السؤال فوق` : `الكمية «${qtyCell}» لازم رقم صحيح من صفر وفوق`); continue; }
      const sku = String(cellOf(row, 'sku') ?? '').trim() || null;
      if (sku && /^\d(\.\d+)?e\+?\d+$/i.test(sku)) { fail(`الباركود «${sku}» مقصوص داخل الملف، خلي عموده «نص» بالإكسل`); continue; }
      if (sku && sku.length > 64) { fail('الباركود أطول من 64 حرف'); continue; }
      const id = sku ? `b:${sku.toLowerCase()}` : `n:${normalizeCustomerText(name)}`;
      if (seen.has(id)) { fail(`${sku ? 'نفس الباركود' : 'نفس المنتج'} موجود بالسطر ${seen.get(id)}`); continue; }
      seen.set(id, line);
      const cartonCell = cellOf(row, 'carton');
      const carton = amountOf(cartonCell, 'decimal').value;
      if (carton && (!Number.isInteger(carton) || carton < 2 || carton > 100_000)) { fail(`قطع الكارتون «${cartonCell}» غير صحيحة`); continue; }
      const expiryCell = cellOf(row, 'expiry');
      const expiry = dateOf(expiryCell);
      if (!expiry && expiryCell !== undefined && !BLANK.test(String(expiryCell).trim())) badDates++;
      if (!cost) noCost++; else if (price < cost) belowCost++;
      if (!price) freePrice++;
      products.push({ line, name, sku, cost, price, qty: Math.round(qty * 1000) / 1000, weight, carton: weight ? null : carton || null, dozen: !weight && ['نعم', 'yes', '1', 'true'].includes(key(cellOf(row, 'dozen'))), expiry });
      continue;
    }

    const gross = money(row, 'amount', 'المبلغ'), paid = money(row, 'paid', 'المدفوع');
    if (typeof gross === 'string') { fail(gross); continue; }
    // Without titles, a line with no amount is more likely a heading than a person.
    if (header < 0 && columns.amount !== undefined && BLANK.test(String(cellOf(row, 'amount') ?? '').trim())) { fail('ما بيه مبلغ'); continue; }
    if (typeof paid === 'string') { fail(paid); continue; }
    if (paid > gross) { fail('المدفوع أكبر من المبلغ'); continue; }
    const amount = Math.round((gross - paid) * 10 ** decimals) / 10 ** decimals;
    // Two numbers in one cell: the first is the main one.
    const phoneText = String(cellOf(row, 'phone') ?? '').split(/[/\\,،;|]| - /).find(part => /[\d٠-٩]/.test(part)) || '';
    let phone = normalizeCustomerPhone(phoneText) || null;
    if (phone && (phone.length < 6 || phone.length > 15)) { phone = null; badPhones++; }
    const dateCell = cellOf(row, 'date');
    let date = dateOf(dateCell);
    if (date && date > options.today) date = null;
    if (!date && dateCell !== undefined && !BLANK.test(String(dateCell).trim())) badDates++;
    const address = String(cellOf(row, 'address') ?? '').trim().slice(0, 300) || null;

    // Same rule as the store: the phone decides; a name alone matches only when one side has no phone.
    const nameKey = normalizeCustomerText(name);
    const sameName = byName.get(nameKey);
    if (!phone && shared.has(nameKey)) { fail('هذا الاسم لأكثر من شخص بالملف، اكتب رقم الهاتف حتى نعرف منو'); continue; }
    const known = (phone && byPhone.get(phone)) || (sameName && (!phone || !sameName.phone) ? sameName : undefined);
    if (known) {
      if (normalizeCustomerText(known.name) !== nameKey) joined.push(`«${name}» و«${known.name}»`);
      known.amount = Math.round((known.amount + amount) * 10 ** decimals) / 10 ** decimals;
      known.lines++;
      known.phone ||= phone;
      known.address ||= address;
      if (date && (!known.date || date < known.date)) known.date = date;
      if (known.phone) byPhone.set(known.phone, known);
      continue;
    }
    const contact: ContactRow = { line, name, phone, address, amount, date, lines: 1 };
    contacts.push(contact);
    if (phone) byPhone.set(phone, contact);
    if (sameName) shared.add(nameKey); else byName.set(nameKey, contact);
  }

  // A person with an unread line would be saved with half their debt, and a second import would not add the rest.
  const whole = contacts.filter(contact => {
    const line = failed.get(normalizeCustomerText(contact.name));
    if (line) problems.push({ line: contact.line, text: `${contact.name} · ${contact.amount}`, reason: `إله سطر ثاني بيه مشكلة (السطر ${line})، صلّحه حتى ينضاف دينه كامل` });
    return !line;
  });
  problems.sort((a, b) => a.line - b.line);

  const merged = whole.filter(contact => contact.lines > 1).length;
  const total = kind === 'products' ? products.reduce((sum, product) => sum + product.qty * product.cost, 0) : whole.reduce((sum, contact) => sum + contact.amount, 0);
  const above = rows.slice(0, Math.max(header, 0)).filter(row => row.filter(cell => cell !== '' && cell !== undefined).length > 1).length;
  const notes = [
    above && `${above} سطر فوق سطر العناوين ما راح ينقرأ.`,
    rounded && `${rounded} مبلغ بيه كسور أصغر من عملتك، فتقرّب لأقرب رقم.`,
    belowCost && `${belowCost} منتج سعر بيعه أقل من سعر شرائه. تأكد إن العمودين مو مقلوبين.`,
    freePrice && `${freePrice} منتج سعر بيعه صفر.`,
    noCost && `${noCost} منتج بدون سعر شراء. ربحه يطلع أعلى من الحقيقي إلى أن تكتب تكلفته.`,
    merged && `${merged} اسم تكرر بأكثر من سطر، فجمعنا مبالغه بسطر واحد.`,
    totalLines && 'سطر المجموع بالملف ما ينضاف كاسم، بس قارنه ويا المجموع هنا.',
    joined.length && `نفس رقم الهاتف لاسمين، فراح ينحسبون شخص واحد: ${joined.slice(0, 5).join('، ')}${joined.length > 5 ? ` و${joined.length - 5} غيرهم` : ''}. إذا هم شخصين، غيّر الرقم بالملف.`,
    badPhones && `${badPhones} رقم هاتف مو واضح، راح ينضاف الاسم بدون رقم.`,
    badDates && `${badDates} تاريخ مو واضح، راح ينضاف السطر بدون تاريخ.`,
  ].filter((note): note is string => !!note);
  return { rows: kind === 'products' ? products : whole, problems, notes, currency, asksDot, total };
}

/** The store matches people by phone, so a debt can land on someone saved under another name. Lists those before saving. */
export function savedUnderOtherName(rows: ContactRow[], saved: { name: string | null; phone: string | null }[]) {
  const owners = new Map<string, string>();
  for (const person of saved) { const phone = normalizeCustomerPhone(person.phone); if (phone && person.name && !owners.has(phone)) owners.set(phone, person.name); }
  return rows.flatMap(row => {
    const owner = row.phone ? owners.get(row.phone) : undefined;
    return owner && normalizeCustomerText(owner) !== normalizeCustomerText(row.name) ? [{ line: row.line, name: row.name, owner }] : [];
  });
}
