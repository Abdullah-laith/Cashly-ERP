// Old-data import check: real Excel and Word files, plus broken and hostile ones. No server, login or database.
// Usage: node scripts/import-check.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { chromium } from 'playwright';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const fixture = name => fs.readFileSync(new URL(`scripts/fixtures/import/${name}`, root));

/** A zip like the ones Office writes. Contents are strings or already deflated { data, size }. */
function zip(files) {
  const parts = [], index = [];
  let at = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = content.data || zlib.deflateRawSync(Buffer.from(content));
    const head = Buffer.alloc(30), entry = Buffer.alloc(46), label = Buffer.from(name);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(data.length, 18); head.writeUInt16LE(label.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(content.size ?? 10, 24); entry.writeUInt16LE(label.length, 28); entry.writeUInt32LE(at, 42);
    parts.push(head, label, data); index.push(entry, label); at += 30 + label.length + data.length;
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22), total = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(total, 8); end.writeUInt16LE(total, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}
const xlsx = (sheet, extra = {}) => zip({
  'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="__proto__" r:id="a"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="a" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': sheet, ...extra,
});
const text = value => `<c t="inlineStr"><is><t>${value}</t></is></c>`;

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const requests = [];
  page.on('dialog', dialog => { requests.push('dialog'); void dialog.dismiss(); });
  await page.route('**/*', route => {
    const { pathname, host } = new URL(route.request().url());
    if (host === 'import.test' && pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' });
    if (host !== 'import.test' || !/^\/[a-z-]+$/.test(pathname)) { requests.push(route.request().url()); return route.abort(); }
    const source = fs.readFileSync(new URL(`lib${pathname}.ts`, root), 'utf8');
    return route.fulfill({ contentType: 'text/javascript', body: ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext } }).outputText });
  });
  await page.goto('http://import.test/');
  await page.evaluate(async () => {
    const reader = await import('/read-tables'), data = await import('/import-data');
    const plan = (table, name, options) => {
      const kind = data.guessKind(table.rows, `${name} ${table.name}`), { header, columns } = data.findColumns(kind, table.rows);
      return { kind, header, ...data.prepare(kind, table.rows, header, columns, { currency: 'IQD', decimals: 0, today: '2026-12-29', ...options }) };
    };
    Object.assign(window, { reader, data, plan, read: async (name, base64, options) => {
      const start = performance.now();
      try {
        const tables = await reader.readTables(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], name));
        return { sheets: tables.map(table => table.name), plans: tables.map(table => plan(table, name, options)), ms: performance.now() - start };
      } catch (error) { return { error: error instanceof reader.FileProblem ? error.message : `CRASH ${error.stack}`, ms: performance.now() - start }; }
    } });
  });
  const read = (name, bytes = fixture(name), options) => page.evaluate(([n, b, o]) => window.read(n, b, o), [name, Buffer.from(bytes).toString('base64'), options]);
  const paste = (kind, value) => page.evaluate(([how, input]) => (how === 'html' ? window.reader.readHtml(input) : window.reader.readText('', input, false)).map(table => window.plan(table, '')), [kind, value]);

  // The same stock sheet saved by Excel in every format must read the same.
  for (const name of ['products.xlsx', 'strict.xlsx', 'products.xls', 'products.ods', 'products-1256.csv', 'products-unicode.txt']) {
    const { error, sheets, plans } = await read(name);
    assert.equal(error, undefined, name);
    assert.equal(sheets.length, 1, `${name}: the hidden sheet must stay out`);
    const [{ kind, rows, problems, total }] = plans;
    assert.deepEqual([kind, problems.length, total], ['products', 0, 620144], name);
    assert.deepEqual(rows.map(({ name: n, sku, cost, price, qty, expiry }) => [n, sku, cost, price, qty, expiry]), [
      ['رز عنبر 5 كيلو', '0012345678905', 10000, 12500, 20, '2027-05-01'],
      ['شاي أحمد & سيلان <500غ>', '00004567', 2501, 3250, 144, '2027-12-31'],
      ['مجموعة ألعاب "أطفال"', '6291041500213', 7000, 9000, 0, null],
      ['سكر', null, 1000, 1250, 60, null],
    ], name);
  }
  console.log('PASS: one stock sheet, six formats, same products');

  for (const name of ['debts.xlsx', 'debts.xls']) {
    const { plans: [people, firms] } = await read(name);
    assert.deepEqual(people.rows.map(row => [row.name, row.phone, row.amount, row.date]), [['أحمد علي', '07701234567', 300000, '2024-12-05'], ['محمد جاسم', '07801112223', 75500, null], ['محمد جاسم', '07509998887', 20000, null]], name);
    // Zainab has one unreadable amount, so neither of her lines may be saved.
    assert.deepEqual(people.problems.map(problem => problem.line), [6, 7, 8], name);
    assert.deepEqual([firms.kind, firms.currency, firms.rows.length], ['suppliers', 'USD', 2], name);
  }
  assert.deepEqual((await read('debts-table.docx')).plans[0].rows.map(row => [row.name, row.phone, row.address, row.amount]), [['سعد كريم', '07801112233', 'الكرادة', 125000], ['أم حسين', '07501234567', 'المنصور', 45500], ['علي حسن', null, null, 10000]]);
  const lines = (await read('debts-lines.docx')).plans[0];
  assert.deepEqual([lines.rows.map(row => [row.name, row.amount]), lines.problems.map(problem => problem.line), lines.total], [[['أحمد علي', 250000], ['محمد جاسم', 75000], ['أبو سيف', 100000]], [1], 425000]);
  console.log('PASS: debts from Excel and Word, Arabic digits, repeated and same-name people');

  for (const [name, why] of [['locked.xlsx', 'كلمة سر'], ['locked.xls', 'كلمة سر'], ['debts-old.doc', 'انسخه'], ['products-ansi.csv', '؟؟؟']]) assert.match((await read(name)).error, new RegExp(why), name);

  // Pasted from Google Sheets (HTML) and WhatsApp (text).
  assert.deepEqual((await paste('html', '<google-sheets-html-origin><table><tr><td>الاسم</td><td>الدين</td></tr><tr><td>علي</td><td>1,500</td></tr></table>'))[0].rows.map(row => [row.name, row.amount]), [['علي', 1500]]);
  assert.deepEqual((await paste('text', 'علي\t1,500\nحسن\t٢٠٠٠'))[0].rows.map(row => [row.name, row.amount]), [['علي', 1500], ['حسن', 2000]]);

  // One phone with two names is one person in the store, so it is always said before saving.
  const twins = (await paste('text', 'الاسم\tالهاتف\tالدين\nعلي حسن\t07701234567\t5000\nسعد كريم\t+9647701234567\t3000\nعلى حسن\t07701234567\t1000'))[0];
  assert.deepEqual([twins.rows.length, twins.rows[0].amount], [1, 9000]);
  assert.ok(twins.notes.some(note => note.includes('«سعد كريم» و«علي حسن»') && !note.includes('على حسن')), twins.notes.join());
  assert.deepEqual(await page.evaluate(() => window.data.savedUnderOtherName(
    [{ line: 2, name: 'سعد كريم', phone: '07801112233' }, { line: 3, name: 'أحمد', phone: '07700000001' }, { line: 4, name: 'بلا رقم', phone: null }, { line: 5, name: 'جديد', phone: '07700000009' }],
    [{ name: 'أبو سعد', phone: '964 780 111 2233' }, { name: 'لاحق', phone: '07801112233' }, { name: 'احمد', phone: '07700000001' }, { name: 'فارغ', phone: null }])),
  [{ line: 2, name: 'سعد كريم', owner: 'أبو سعد' }]);

  // Money is never guessed.
  assert.equal((await paste('text', 'الاسم\tالدين\nعلي\t250.000'))[0].asksDot, true);
  assert.deepEqual((await paste('text', 'الاسم\tالدين\nعلي\t250.000\nحسن\t1.250.000'))[0].rows.map(row => row.amount), [250000, 1250000]);
  const amounts = { '1,250,000': 1250000, '١٬٢٥٠٬٠٠٠': 1250000, '12.5': 12.5, '(500)': -500, '500-': -500, '1 250 000': 1250000, '25 الف': null, '1,25': null, '12/5': null, '': null, '1e5': null };
  const dates = { '2025-03-01': '2025-03-01', '1/3/2025': '2025-03-01', '3/25/2025': '2025-03-25', '31/2/2025': null, '06/2027': '2027-06-30', '٥/١٢/٢٠٢٤': '2024-12-05', 'أمس': null };
  assert.deepEqual(await page.evaluate(([a, d]) => [a.map(value => window.data.amountOf(value).value), d.map(value => window.data.dateOf(value))], [Object.keys(amounts), Object.keys(dates)]), [Object.values(amounts), Object.values(dates)]);
  console.log('PASS: paste, unclear amounts, dates, locked and unsupported files');

  // Hostile files: a clear refusal, quickly, with nothing run and nothing requested.
  const spaces = 400_000_000, bomb = zlib.deflateRawSync(Buffer.alloc(spaces, 32));
  const entity = '<!DOCTYPE a [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;">]>';
  const evil = '<table><tr><td>الاسم</td><td>الدين</td></tr><tr><td><img src="http://evil.test/x" onerror="window.pwned=1"><script>window.pwned=1</script>علي</td><td>5000</td></tr></table>';
  const hostile = {
    'bomb.xlsx': xlsx({ data: bomb, size: 10 }),
    'bomb.docx': zip({ 'word/document.xml': { data: bomb, size: 10 } }),
    'entity.xlsx': xlsx(`${entity}<worksheet><sheetData><row>${text('&b;')}</row></sheetData></worksheet>`),
    'xxe.docx': zip({ 'word/document.xml': '<!DOCTYPE a [<!ENTITY x SYSTEM "http://evil.test/x">]><document><body><p><r><t>&x;</t></r></p></body></document>' }),
    'far.xlsx': xlsx('<worksheet><sheetData><row r="1048576"><c r="A1048576"><v>1</v></c></row></sheetData></worksheet>'),
    'cut.xlsx': fixture('products.xlsx').subarray(0, 6000),
    'cut.xls': fixture('products.xls').subarray(0, 9000),
    'program.xlsx': Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000)]),
    'huge.csv': Buffer.alloc(10_000_001, 'a'),
    'empty.xlsx': Buffer.alloc(0),
  };
  for (const [name, bytes] of Object.entries(hostile)) {
    const { error, ms } = await read(name, bytes);
    assert.ok(error && !error.startsWith('CRASH'), `${name}: ${error}`);
    assert.ok(ms < 10_000, `${name} took ${ms} ms`);
  }
  assert.deepEqual((await read('page.xls', Buffer.from(evil))).plans[0].rows.map(row => row.amount), [5000]);
  await paste('html', evil);
  // Kilos are taken only by a store that sells by weight; a pieces store still refuses a fraction.
  const kilos = Buffer.from('المنتج,السعر,الكمية,الوحدة\nرز,2750,12.5,\nجبن,9000,3,كغم\nقميص,25000,4,قطعة\nتمر,3000,1.23456,كيلو\n');
  const weighed = (await read('stock.csv', kilos, { byWeight: true })).plans[0];
  assert.deepEqual(weighed.rows.map(row => [row.name, row.qty, row.weight]), [['رز', 12.5, true], ['جبن', 3, true], ['قميص', 4, false]]);
  assert.match(weighed.problems[0].reason, /الغرام/);
  const counted = (await read('stock.csv', kilos)).plans[0];
  assert.deepEqual(counted.rows.map(row => [row.name, row.weight]), [['جبن', false], ['قميص', false]]);
  // Text that looks like a formula, a tag or a prototype key is only a name.
  const odd = ['=HYPERLINK("http://evil.test")', '&lt;img src=x onerror=alert(1)&gt;', '__proto__', 'constructor'];
  const names = (await read('odd.xlsx', xlsx(`<worksheet><sheetData><row>${text('المنتج')}${text('السعر')}</row>${odd.map(name => `<row>${text(name)}<c><v>5</v></c></row>`).join('')}</sheetData></worksheet>`))).plans[0].rows.map(row => row.name);
  assert.deepEqual(names, ['=HYPERLINK("http://evil.test")', '<img src=x onerror=alert(1)>', '__proto__', 'constructor']);
  assert.equal(await page.evaluate(() => window.pwned ?? {}.polluted), undefined);

  // Damaged at random places: always an answer, never a crash or a hang.
  let seed = 7;
  const random = limit => { seed = (seed * 48271) % 2147483647; return seed % limit; };
  for (const name of ['products.xls', 'debts.xls', 'products.xlsx', 'debts-table.docx']) for (let round = 0; round < 60; round++) {
    const bytes = Buffer.from(fixture(name));
    for (let i = 0; i < 1 + random(40); i++) bytes[random(bytes.length)] = random(256);
    const { error, ms } = await read(name, bytes);
    assert.ok(!error?.startsWith('CRASH') && ms < 5000, `${name} round ${round}: ${ms} ms ${error}`);
  }
  assert.deepEqual(requests, []);
  console.log('PASS: bombs, entities, scripts, forged and damaged files; nothing ran and nothing was requested');
} finally { await browser.close(); }
