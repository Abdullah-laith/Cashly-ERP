// Reads tables out of Excel, Word, OpenDocument, CSV and HTML files inside the browser.
// Files are parsed as plain data only: nothing is uploaded, macros and links are never run, and every size is capped.
import { readXls } from './read-xls';

export type Cell = string | number;
export type SheetTable = { name: string; rows: Cell[][] };
/** Turns a stored number into what the sheet shows: dates become YYYY-MM-DD and zero-padded codes keep their zeros. */
export type NumberReader = (value: number, format: number, code: string | undefined, date1904: boolean) => Cell;

const MAX_FILE = 10_000_000;
const MAX_UNPACKED = 80_000_000;
export const MAX_ROWS = 20_000;
const MAX_COLUMNS = 100;

export class FileProblem extends Error {}
const broken = () => new FileProblem('الملف تالف أو ناقص. افتحه واحفظه من جديد ثم ارفعه');
const tooBig = () => new FileProblem('الملف أكبر من المسموح (10 ميجابايت و20 ألف سطر). قسّمه على ملفين');
const locked = () => new FileProblem('الملف محمي بكلمة سر. افتحه، شيل كلمة السر، واحفظه ثم ارفعه');
const unsupported = () => new FileProblem('نوع الملف غير مدعوم. افتحه واحفظه بنوع Excel (xlsx) أو Word (docx) ثم ارفعه');
const pasteInstead = (kind: string) => new FileProblem(`${kind} ما ينقرأ مباشرة. افتحه، حدد الجدول وانسخه، والصقه بالمربع تحت`);

// Invisible direction marks come with Arabic text copied from Word and WhatsApp and break matching.
const clean = (text: string) => text.replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1000);

function put(rows: Cell[][], row: number, column: number, value: Cell) {
  const cell = typeof value === 'string' ? clean(value) : value;
  if (cell === '' || column >= MAX_COLUMNS) return;
  if (row >= MAX_ROWS) throw tooBig();
  while (rows.length <= row) rows.push([]);
  while (rows[row].length < column) rows[row].push('');
  rows[row][column] = cell;
}

export const readNumber: NumberReader = (value, format, code, date1904) => {
  const plain = code?.replace(/"[^"]*"|\[[^\]]*\]|\\.|_./g, '');
  const isDate = plain === undefined ? (format >= 14 && format <= 17) || format === 22 : /[dy]/i.test(plain) && !/general|standard/i.test(plain);
  if (isDate && value >= 1 && value < 2_958_466) return new Date(Date.UTC(1899, 11, 30) + Math.floor(value + (date1904 ? 1462 : 0)) * 86_400_000).toISOString().slice(0, 10);
  if (plain && /^0{2,}$/.test(plain) && Number.isInteger(value) && value >= 0) return String(value).padStart(plain.length, '0');
  // The currency sign lives in the format, not in the number: keep a dollar sign so it is not taken for dinars.
  return code && /"\$"|\[\$\$|\[\$USD/i.test(code) ? `$${value}` : value;
};

/** Unpacks only the parts asked for, counting real bytes so a zip bomb stops at the cap whatever its header claims. */
async function unzip(bytes: Uint8Array<ArrayBuffer>, wanted: RegExp) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw broken();
  const files = new Map<string, string>();
  let budget = MAX_UNPACKED;
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw broken();
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength)).toLowerCase();
    if (wanted.test(name)) {
      if (view.getUint16(at + 8, true) & 1) throw locked();
      const method = view.getUint16(at + 10, true);
      const local = view.getUint32(at + 42, true);
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const packed = new Blob([bytes.subarray(start, start + view.getUint32(at + 20, true))]).stream();
      if (method !== 0 && method !== 8) throw broken();
      const reader = (method ? packed.pipeThrough(new DecompressionStream('deflate-raw')) : packed).getReader();
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        budget -= value.length;
        if (budget < 0) { await reader.cancel(); throw tooBig(); }
        text += decoder.decode(value, { stream: true });
      }
      files.set(name, text + decoder.decode());
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

function parseXml(text: string | undefined) {
  // Office files never carry a DTD; refusing it closes entity-expansion attacks.
  if (!text || /<!(DOCTYPE|ENTITY)/i.test(text)) throw broken();
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw broken();
  return doc;
}
const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS('*', name));
const attr = (node: Element, name: string) => Array.from(node.attributes).find(item => item.localName === name)?.value;
/** The nearest ancestor with one of these names. */
const parentOf = (node: Element, ...names: string[]) => {
  let parent = node.parentElement;
  while (parent && !names.includes(parent.localName)) parent = parent.parentElement;
  return parent;
};

function readXlsx(files: Map<string, string>): SheetTable[] {
  const workbook = parseXml(files.get('xl/workbook.xml'));
  const links = new Map(all(parseXml(files.get('xl/_rels/workbook.xml.rels')), 'Relationship').map(link => [link.getAttribute('Id'), link.getAttribute('Target') || '']));
  const strings = files.has('xl/sharedstrings.xml')
    ? all(parseXml(files.get('xl/sharedstrings.xml')), 'si').map(item => all(item, 't').filter(text => text.parentElement?.localName !== 'rPh').map(text => text.textContent).join(''))
    : [];
  const codes = new Map<number, string>();
  let formats: number[] = [];
  if (files.has('xl/styles.xml')) {
    const styles = parseXml(files.get('xl/styles.xml'));
    for (const format of all(styles, 'numFmt')) codes.set(Number(format.getAttribute('numFmtId')), format.getAttribute('formatCode') || '');
    const list = all(styles, 'cellXfs')[0];
    formats = list ? all(list, 'xf').map(xf => Number(xf.getAttribute('numFmtId') || 0)) : [];
  }
  const date1904 = ['1', 'true'].includes(all(workbook, 'workbookPr')[0]?.getAttribute('date1904') || '');

  return all(workbook, 'sheet').filter(sheet => !/hidden/i.test(sheet.getAttribute('state') || '')).flatMap(sheet => {
    const target = (links.get(attr(sheet, 'id') ?? null) || '').toLowerCase();
    const text = files.get(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    if (!text) return []; // a chart sheet has no cells
    const rows: Cell[][] = [];
    let rowIndex = -1;
    for (const row of all(parseXml(text), 'row')) {
      rowIndex = Number(row.getAttribute('r') || rowIndex + 2) - 1;
      let column = -1;
      for (const cell of all(row, 'c')) {
        const letters = /^[A-Z]+/i.exec(cell.getAttribute('r') || '')?.[0].toUpperCase();
        column = letters ? [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1 : column + 1;
        const type = cell.getAttribute('t');
        const value = all(cell, 'v')[0]?.textContent ?? '';
        let result: Cell = value;
        if (type === 's') result = strings[Number(value)] ?? '';
        else if (type === 'inlineStr') result = all(cell, 't').map(item => item.textContent).join('');
        else if (type === 'b') result = value === '1' ? 'نعم' : 'لا';
        else if (type === 'd') result = value.slice(0, 10);
        else if (!type || type === 'n') {
          const format = formats[Number(cell.getAttribute('s') || 0)] || 0;
          if (value) result = readNumber(Number(value), format, codes.get(format), date1904);
          // An empty amount and an uncalculated one are not the same thing.
          else if (all(cell, 'f').length) result = 'معادلة بدون نتيجة';
        }
        put(rows, rowIndex, column, result);
      }
    }
    return [{ name: sheet.getAttribute('name') || '', rows }];
  });
}

function readDocx(files: Map<string, string>): SheetTable[] {
  const doc = parseXml(files.get('word/document.xml'));
  const textOf = (paragraph: Element) => Array.from(paragraph.getElementsByTagNameNS('*', '*'))
    .filter(node => ['t', 'tab', 'br'].includes(node.localName) && parentOf(node, 'p') === paragraph && !parentOf(node, 'Fallback', 'pPr'))
    .map(node => node.localName === 't' ? node.textContent : node.localName === 'tab' ? '\t' : ' ').join('');
  const tables = all(doc, 'tbl').map((table, index) => {
    const rows: Cell[][] = [];
    all(table, 'tr').filter(row => parentOf(row, 'tbl') === table).forEach((row, rowIndex) => {
      let column = 0;
      for (const cell of all(row, 'tc').filter(item => parentOf(item, 'tr') === row)) {
        put(rows, rowIndex, column, all(cell, 'p').map(textOf).join(' '));
        const span = all(cell, 'gridSpan').find(item => parentOf(item, 'tc') === cell);
        column += Math.max(1, Number(span && attr(span, 'val')) || 1);
      }
    });
    return { name: `جدول ${index + 1}`, rows };
  });
  const lines = all(doc, 'p').filter(paragraph => !parentOf(paragraph, 'tbl', 'p')).map(textOf).join('\n');
  return [...tables, ...readText('النص', lines, false)];
}

function readOds(files: Map<string, string>): SheetTable[] {
  const doc = parseXml(files.get('content.xml'));
  const hidden = new Set(all(doc, 'table-properties').filter(item => attr(item, 'display') === 'false').map(item => attr(item.parentElement!, 'name')));
  return all(doc, 'table').filter(table => !hidden.has(attr(table, 'style-name'))).map(table => {
    const rows: Cell[][] = [];
    let rowIndex = 0;
    for (const row of all(table, 'table-row')) {
      const values: Array<[number, Cell]> = [];
      let column = 0;
      for (const cell of Array.from(row.children)) {
        const type = attr(cell, 'value-type');
        const text = all(cell, 'p').map(item => item.textContent).join(' ');
        const value = type === 'date' ? (attr(cell, 'date-value') || '').slice(0, 10) : type === 'currency' && attr(cell, 'currency') === 'USD' ? `$${attr(cell, 'value')}` : ['float', 'currency'].includes(type || '') && !/^0\d+$/.test(text) ? Number(attr(cell, 'value')) : text;
        const repeat = Math.min(Number(attr(cell, 'number-columns-repeated') || 1), MAX_COLUMNS);
        for (let i = 0; i < repeat && value !== ''; i++) values.push([column + i, value]);
        column += repeat;
      }
      const repeat = Number(attr(row, 'number-rows-repeated') || 1);
      for (let i = 0; i < repeat && values.length; i++) for (const [at, value] of values) put(rows, rowIndex + i, at, value);
      rowIndex += repeat;
    }
    return { name: attr(table, 'name') || '', rows };
  });
}

/** Old programs save HTML tables as .xls, and Excel, Word and Google Sheets all copy as HTML. The document is inert: no script, image or link in it runs or loads. */
export function readHtml(html: string): SheetTable[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return Array.from(doc.querySelectorAll('table')).map((table, index) => {
    const rows: Cell[][] = [];
    Array.from(table.rows).forEach((row, rowIndex) => {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        put(rows, rowIndex, column, cell.textContent || '');
        column += Math.min(cell.colSpan, MAX_COLUMNS);
      }
    });
    return { name: `جدول ${index + 1}`, rows };
  });
}

/** CSV, tab-separated text, or plain lines that end with an amount. */
export function readText(name: string, text: string, csv: boolean): SheetTable[] {
  const given = /^\s*sep=(.)\r?\n/i.exec(text);
  if (given) text = text.slice(given[0].length);
  const sample = text.split('\n').filter(line => line.trim()).slice(0, 30).map(line => line.replace(/"[^"]*"/g, ''));
  // In loose text "25,000" is one amount, so a comma only splits columns when no such amount exists.
  const commaSplits = csv || !/\d,\d{3}(?!\d)/.test(text);
  const delimiter = given?.[1] ?? ['\t', ';', '|', ...(commaSplits ? [','] : [])].find(mark => sample.filter(line => line.includes(mark)).length * 2 > sample.length);
  const rows: Cell[][] = [];
  if (!delimiter) {
    text.split('\n').forEach((line, index) => {
      const parts = line.length < 200 && /^(.*?[^\d٠-٩.,٬،])[\s:=–-]+([\d٠-٩][\d٠-٩.,٬،]*)(\s*[^\d٠-٩]{0,12})$/.exec(clean(line));
      if (parts) { put(rows, index, 0, parts[1]); put(rows, index, 1, parts[2] + parts[3]); } else put(rows, index, 0, line);
    });
    return rows.some(row => row.length > 1) ? [{ name, rows }] : [];
  }
  let row = 0, column = 0, cell = '', quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (quoted && char !== undefined) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (char === '"' && !cell) quoted = true;
    else if (char === delimiter || char === '\n' || char === undefined) {
      put(rows, row, column, cell);
      cell = '';
      if (char === delimiter) column++; else { row++; column = 0; }
    } else cell += char;
  }
  return [{ name, rows }];
}

function decode(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.includes(0)) throw unsupported();
  // Arabic Excel still saves CSV in the old Windows code page.
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1256').decode(bytes); }
}

async function readAny(file: File): Promise<SheetTable[]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const magic = Array.from(bytes.subarray(0, 4), byte => byte.toString(16).padStart(2, '0')).join('');
  // The content decides, not the extension.
  if (magic === '504b0304') {
    const files = await unzip(bytes, /^(xl\/(workbook|styles|sharedstrings)\.xml|xl\/_rels\/workbook\.xml\.rels|xl\/worksheets\/[^/]+\.xml|word\/document\.xml|content\.xml)$/);
    if (files.has('xl/workbook.xml')) return readXlsx(files);
    if (files.has('word/document.xml')) return readDocx(files);
    if (files.has('content.xml')) return readOds(files);
    throw unsupported();
  }
  if (magic === 'd0cf11e0') {
    const result = readXls(bytes, readNumber, put);
    if (result === 'locked') throw locked();
    if (result === 'word') throw pasteInstead('ملف Word القديم (doc)');
    if (result === 'old') throw pasteInstead('هذا النوع القديم من Excel');
    return result;
  }
  if (magic === '25504446') throw pasteInstead('ملف PDF');
  const text = decode(bytes);
  if (text.startsWith('{\\rtf')) throw pasteInstead('ملف RTF');
  if (/<table[\s>]/i.test(text)) return readHtml(text);
  return readText(file.name, text, /\.csv$/i.test(file.name));
}

/** Tables with at least one filled row. Row positions match the file, so row 5 here is line 6 there. */
export async function readTables(file: File): Promise<SheetTable[]> {
  if (file.size > MAX_FILE) throw tooBig();
  let tables: SheetTable[];
  try { tables = await readAny(file); } catch (error) {
    // Reading past the end of a cut or forged file throws here.
    throw error instanceof FileProblem ? error : broken();
  }
  tables = tables.filter(table => table.rows.some(row => row.length));
  // Excel's plain CSV on a non-Arabic Windows writes every Arabic letter as a question mark, for good.
  const lines = tables.flatMap(table => table.rows).filter(row => row.length);
  if (lines.filter(row => row.some(cell => /\?\?\?/.test(String(cell)))).length * 2 > lines.length) throw new FileProblem('الحروف العربية ضايعة بهذا الملف (كلها ؟؟؟). احفظه من جديد بنوع Excel (xlsx) أو «CSV UTF-8»');
  if (!tables.length) throw new FileProblem('ما لقينا جدول بيه بيانات بهذا الملف');
  return tables;
}
