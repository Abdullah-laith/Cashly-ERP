// Reads cell values from Excel 97-2003 (.xls, BIFF8) files. Formats: [MS-CFB] for the container, [MS-XLS] for the records.
import type { Cell, NumberReader, SheetTable } from './read-tables';

const FREE = 0xfffffffa;

export function readXls(bytes: Uint8Array, readNumber: NumberReader, put: (rows: Cell[][], row: number, column: number, value: Cell) => void): SheetTable[] | 'locked' | 'word' | 'old' {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorSize = 1 << file.getUint16(30, true);
  if (sectorSize !== 512 && sectorSize !== 4096) throw new RangeError();
  const place = (id: number) => (id + 1) * sectorSize;
  const perSector = sectorSize / 4;
  const maxSectors = Math.ceil(bytes.length / sectorSize);

  const fat: number[] = [];
  const addFat = (id: number) => { if (id < FREE) fat.push(id); };
  for (let i = 0; i < 109; i++) addFat(file.getUint32(76 + i * 4, true));
  let extra = file.getUint32(68, true);
  for (let guard = 0; extra < FREE && guard < maxSectors; guard++) {
    for (let i = 0; i < perSector - 1; i++) addFat(file.getUint32(place(extra) + i * 4, true));
    extra = file.getUint32(place(extra) + sectorSize - 4, true);
  }
  const readChain = (start: number) => {
    const parts: Uint8Array[] = [];
    // A looped chain in a forged file ends at the number of sectors the file can hold.
    for (let id = start; id < FREE; id = file.getUint32(place(fat[Math.floor(id / perSector)]) + (id % perSector) * 4, true)) {
      if (parts.length > maxSectors || place(id) >= bytes.length) throw new RangeError();
      parts.push(bytes.subarray(place(id), place(id) + sectorSize));
    }
    const whole = new Uint8Array(parts.length * sectorSize);
    parts.forEach((part, index) => whole.set(part, index * sectorSize));
    return whole;
  };

  const folder = readChain(file.getUint32(48, true));
  const entries = new Map<string, number>();
  for (let at = 0; at + 128 <= folder.length; at += 128) {
    const entry = new DataView(folder.buffer, at, 128);
    const length = Math.min(entry.getUint16(64, true), 64);
    if (length > 2) entries.set(new TextDecoder('utf-16le').decode(folder.subarray(at, at + length - 2)), entry.getUint32(116, true));
  }
  if (entries.has('EncryptedPackage')) return 'locked';
  if (entries.has('WordDocument')) return 'word';
  const start = entries.get('Workbook');
  if (start === undefined) return 'old';

  const data = readChain(start);
  const book = new DataView(data.buffer);
  const u16 = (at: number) => book.getUint16(at, true);
  const u32 = (at: number) => book.getUint32(at, true);
  const chars = (at: number, count: number, wide: number) => wide
    ? new TextDecoder('utf-16le').decode(data.subarray(at, at + count * 2))
    : String.fromCharCode(...data.subarray(at, at + count));
  const longText = (at: number) => chars(at + 3, u16(at), data[at + 2] & 1);

  type Part = { start: number; end: number };
  /** Shared strings run across CONTINUE records; a string cut in the middle repeats its width flag after the cut. */
  const readStrings = (parts: Part[]) => {
    const strings: string[] = [];
    let part = 0, at = parts[0].start + 8;
    const step = () => { if (at >= parts[part].end) at = parts[++part].start; };
    for (let left = u32(parts[0].start + 4); left > 0; left--) {
      step();
      let count = u16(at);
      const flags = data[at + 2];
      let wide = flags & 1;
      at += 3;
      let skip = 0;
      if (flags & 8) { skip += u16(at) * 4; at += 2; }
      if (flags & 4) { skip += u32(at); at += 4; }
      let text = '';
      while (count > 0) {
        if (at >= parts[part].end) { step(); wide = data[at++] & 1; }
        const now = Math.min(count, Math.floor((parts[part].end - at) / (wide ? 2 : 1)));
        if (now <= 0) throw new RangeError();
        text += chars(at, now, wide);
        count -= now;
        at += now * (wide ? 2 : 1);
      }
      while (skip > 0) {
        step();
        const now = Math.min(skip, parts[part].end - at);
        if (now <= 0) throw new RangeError();
        at += now;
        skip -= now;
      }
      strings.push(text);
    }
    return strings;
  };

  const sheets: Array<{ name: string; at: number }> = [];
  const formats: number[] = [];
  const codes = new Map<number, string>();
  const sst: Part[] = [];
  let date1904 = false;
  let last = 0;
  if (u16(0) !== 0x809 || u16(4) !== 0x600) return 'old';
  for (let at = 0; at + 4 <= data.length;) {
    const type = u16(at), size = u16(at + 2), body = at + 4;
    if (type === 0x0a) break;
    if (type === 0x2f) return 'locked';
    if (type === 0x22) date1904 = u16(body) === 1;
    if (type === 0x41e) codes.set(u16(body), longText(body + 2));
    if (type === 0xe0) formats.push(u16(body + 2));
    // Visible worksheets only: hidden sheets and chart sheets are skipped.
    if (type === 0x85 && data[body + 4] === 0 && data[body + 5] === 0) sheets.push({ at: u32(body), name: chars(body + 8, data[body + 6], data[body + 7] & 1) });
    if (type === 0xfc || (type === 0x3c && last === 0xfc)) sst.push({ start: body, end: body + size });
    if (type !== 0x3c) last = type;
    at = body + size;
  }
  const strings = sst.length ? readStrings(sst) : [];

  return sheets.map(sheet => {
    const rows: Cell[][] = [];
    let depth = 0;
    let waiting: [number, number] | null = null; // a formula whose text result is in the next STRING record
    for (let at = sheet.at; at + 4 <= data.length;) {
      const type = u16(at), size = u16(at + 2), body = at + 4;
      if (type === 0x809) depth++;
      if (type === 0x0a && --depth <= 0) break;
      const row = size >= 4 ? u16(body) : 0, column = size >= 4 ? u16(body + 2) : 0;
      const number = (value: number, xf: number, to = column) => put(rows, row, to, readNumber(value, formats[xf] || 0, codes.get(formats[xf] || 0), date1904));
      const packed = (from: number) => {
        const raw = u32(from);
        let value = raw >> 2;
        if (!(raw & 2)) { const box = new DataView(new ArrayBuffer(8)); box.setUint32(4, raw & 0xfffffffc, true); value = box.getFloat64(0, true); }
        return raw & 1 ? value / 100 : value;
      };
      // depth 1 is the sheet itself; deeper records belong to a chart placed on it.
      if (depth === 1) {
        if (type === 0xfd) put(rows, row, column, strings[u32(body + 6)] ?? '');
        else if (type === 0x204) put(rows, row, column, longText(body + 6));
        else if (type === 0x203) number(book.getFloat64(body + 6, true), u16(body + 4));
        else if (type === 0x27e) number(packed(body + 6), u16(body + 4));
        else if (type === 0xbd) for (let i = 0; i * 6 + 10 < size; i++) number(packed(body + 6 + i * 6), u16(body + 4 + i * 6), column + i);
        else if (type === 0x205) put(rows, row, column, data[body + 7] ? '#خطأ' : data[body + 6] ? 'نعم' : 'لا');
        else if (type === 0x06) {
          if (u16(body + 12) !== 0xffff) number(book.getFloat64(body + 6, true), u16(body + 4));
          else if (data[body + 6] === 0) waiting = [row, column];
          else if (data[body + 6] === 1) put(rows, row, column, data[body + 8] ? 'نعم' : 'لا');
          else if (data[body + 6] === 2) put(rows, row, column, '#خطأ');
        } else if (type === 0x207 && waiting) { put(rows, waiting[0], waiting[1], longText(body)); waiting = null; }
      }
      at = body + size;
    }
    return { name: sheet.name, rows };
  });
}
