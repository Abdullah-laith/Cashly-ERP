// Self-check for weights, scale stickers, split payments and installments: node scripts/sale-rules-check.mjs
import assert from 'node:assert/strict';
import { allowedQty, lineTotal, pieces, qtyLabel } from '../lib/quantity.ts';
import { readScaleBarcode } from '../lib/scale-barcode.ts';
import { isDebtSale, settleParts, splitOf } from '../lib/split-payment.ts';
import { addPeriod, buildPlan, planStatus } from '../lib/installments.ts';

// Weight: three decimals; pieces never become fractions.
const kilo = { by_weight: true }, piece = {};
assert.equal(allowedQty(1.2504, kilo), 1.25);
assert.equal(allowedQty(0.0001, kilo), 0.001);
assert.equal(allowedQty(2.9, piece), 2);
assert.equal(allowedQty(0, piece), 1);
assert.equal(allowedQty(NaN, piece), 1);
// Half a dinar goes up, exactly like round() in the database, even where floating point sits just under the half.
assert.equal(lineTotal(2750, 0.75, 0), 2063);
assert.equal(lineTotal(1500, 0.335, 0), 503);
assert.equal(lineTotal(9333, 1.333, 0), 12441);
assert.equal(lineTotal(1.15, 0.5, 2), 0.58);
assert.equal(lineTotal(999999999, 1.5, 0), 1499999999);
assert.equal(lineTotal(33.335, 3, 2), 33.335 * 3); // whole pieces keep the exact product
assert.equal(pieces([{ qty: 3 }, { qty: 1.25, by_weight: true }, { qty: 2, by_weight: true }]), 5);
assert.deepEqual([qtyLabel(1.25), qtyLabel(2, true), qtyLabel(2)], ['1.25 كغم', '2 كغم', '2']);

// Scale stickers. The check digit is part of the 13 digits.
const stick = twelve => twelve + (10 - ([...twelve].reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10)) % 10;
const cheese = { ...kilo, sku: '00012', price: 9000 }, rice = { ...kilo, code: '2100045', price: 2750 }, shirt = { sku: '77', price: 25000 };
const goods = [shirt, cheese, rice], read = (code, value = 'weight', decimals = 0) => readScaleBarcode(code, goods, value, decimals, item => item.price);
assert.deepEqual(read(stick('200001201333')), { product: cheese, qty: 1.333 });
assert.deepEqual(read(stick('210004500750')), { product: rice, qty: 0.75 });
assert.deepEqual(read(stick('200001204500'), 'price'), { product: cheese, qty: 0.5 });
assert.equal(read(stick('200001204500'), 'price', 2).qty, 0.005);
assert.equal(read(stick('200001201333').replace(/.$/, digit => String((Number(digit) + 1) % 10))), null); // a wrong check digit
assert.equal(read(stick('200007700500')), null); // sold by the piece
assert.equal(read(stick('200099900500')), null); // unknown number
assert.equal(read(stick('600001201333')), null); // an ordinary barcode
assert.equal(read(stick('200000001000')), null); // number zero never matches a product without a code

// Several ways of paying.
assert.deepEqual(settleParts({ cash: 5000, qi_card: 3000, fib: 0 }, 8000), { payments: { cash: 5000, qi_card: 3000 }, method: 'cash', type: 'cash', received: 8000, debt: 0, over: 0, hasCash: true });
assert.deepEqual(settleParts({ cash: 5000, qi_card: 1000 }, 8000).debt, 2000);
assert.deepEqual([settleParts({ qi_card: 8000 }, 8000).method, settleParts({ qi_card: 8000 }, 8000).payments], ['qi_card', undefined]);
assert.equal(settleParts({ cash: 9000 }, 8000).over, 1000);
assert.equal(settleParts({ cash: 0.1, qi_card: 0.2 }, 0.3).debt, 0);
assert.equal(settleParts({}, 8000).type, 'credit');
const whole = { payment_type: 'credit', payments: { cash: 5000, qi_card: 3000 }, total_amount: 8000, remaining_debt: 0 };
assert.deepEqual(splitOf(whole), { cash: 5000, card: 3000, debt: 0 });
assert.equal(isDebtSale(whole), false);
assert.equal(isDebtSale({ ...whole, total_amount: 9000 }), true);
assert.equal(isDebtSale({ payment_type: 'credit' }), true);
assert.equal(isDebtSale({ payment_type: 'cash' }), false);

// Installments.
assert.equal(addPeriod('2027-01-31', 'month', 1), '2027-02-28');
assert.equal(addPeriod('2027-11-30', 'month', 3), '2028-02-29');
assert.equal(addPeriod('2026-12-28', 'week', 1), '2027-01-04');
const plan = buildPlan(100000, 3, '2027-01-30', 'month', 0);
assert.deepEqual(plan, [{ due: '2027-01-30', amount: 33250 }, { due: '2027-02-28', amount: 33250 }, { due: '2027-03-30', amount: 33500 }]);
for (const [debt, count, decimals] of [[100, 3, 2], [0.03, 3, 2], [7, 7, 0], [1234567, 12, 0], [999.99, 7, 2]]) {
  const rows = buildPlan(debt, count, '2027-01-01', 'week', decimals);
  assert.equal(rows.length, count);
  assert.ok(rows.every(row => row.amount > 0));
  assert.ok(Math.abs(rows.reduce((sum, row) => sum + row.amount, 0) - debt) < 0.001);
}
assert.deepEqual(buildPlan(2, 3, '2027-01-01', 'month', 0), []); // cannot be split into whole dinars
assert.deepEqual(buildPlan(100, 61, '2027-01-01', 'month', 0), []);
const half = planStatus(plan, 60000, '2027-02-28');
assert.deepEqual([half.done, half.next, half.late], [1, { due: '2027-02-28', amount: 33250, left: 26500, late: false }, 0]);
assert.equal(planStatus(plan, 60000, '2027-03-01').late, 26500);
assert.equal(planStatus(plan, 0, '2027-05-01').next, null);
assert.equal(planStatus(plan, 110000, '2027-01-01').rows[2].left, 43500); // the invoice grew afterwards
assert.equal(planStatus(null, 5, '2027-01-01'), null);
// Supplier statement: whatever the movements do not explain is an opening balance, and the last line is what is owed now.
{
  const { supplierStatement, returnedByPurchase } = await import('../lib/supplier-statement.ts');
  const buy = { id: 'a', product_name: 'رز', quantity: 10, unit_cost: 1000, total_cost: 10500, payment_type: 'credit', created_at: '2026-12-01T10:00:00Z' };
  const sheet = supplierStatement(12000, [buy, { ...buy, id: 'b', payment_type: 'cash', total_cost: 3000, created_at: '2026-12-02T10:00:00Z' }],
    [{ id: 'r', purchase_id: 'a', product_name: 'رز', quantity: 2.5, amount: 2500, cash: false, note: null, created_at: '2026-12-03T10:00:00Z' }],
    [{ id: 'p', amount: 1000, how: 'نقداً', note: null, at: '2026-12-04T10:00:00Z' }]);
  assert.equal(sheet.opening, 5000);
  assert.deepEqual(sheet.rows.map(row => [row.key, row.balance]), [['p', 12000], ['r', 13000], ['b', 15500], ['a', 15500]]);
  assert.deepEqual([sheet.bought, sheet.returned, sheet.paid], [13500, 2500, 1000]);
  assert.equal(returnedByPurchase([{ purchase_id: 'a', quantity: .1 }, { purchase_id: 'a', quantity: '0.2' }]).get('a'), .3);
}
// What to buy: only what runs out within a week, enough for a month, and a new product is not judged by one good day.
{
  const { restockList } = await import('../lib/restock.ts');
  const now = Date.parse('2026-12-30T12:00:00Z'); const ago = days => new Date(now - days * 864e5).toISOString();
  const move = (product_id, sold_30, first) => ({ product_id, sold_30, sold_90: sold_30, first_sold: ago(first), last_sold: ago(0), supplier: 'شركة' });
  const list = restockList([{ id: 'fast', name: 'ماء', quantity: 10 }, { id: 'slow', name: 'مكواة', quantity: 10 }, { id: 'new', name: 'جديد', quantity: 5 }, { id: 'none', name: 'ميت', quantity: 0 }, { id: 'kg', name: 'رز', quantity: '1.5', by_weight: true }],
    [move('fast', 60, 200), move('slow', 3, 200), move('new', 7, 1), move('kg', 30, 200)], now);
  assert.deepEqual(list.map(row => [row.id, row.daysLeft, row.suggest]), [['kg', 1, 29], ['fast', 5, 50], ['new', 5, 25]]);
}
console.log('sale rules ok');
