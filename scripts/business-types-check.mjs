// Self-check for what each kind of shop gets: node scripts/business-types-check.mjs
import assert from 'node:assert/strict';
import { kitchenNews, orderNotes } from '../lib/kitchen.ts';
import { BUSINESS_CATEGORIES, FEATURES, businessProfile, changedFeatures, orderLabel, storeFeatures, storeWords } from '../lib/business-profiles.ts';

const on = store => Object.entries(storeFeatures(store)).filter(([, value]) => value).map(([key]) => key).sort().join();

// Stores that signed up before types changed anything keep every tool they had.
for (const old of ['أزياء', 'عطور ومستحضرات تجميل', 'مواد غذائية', 'إلكترونيات', 'قطع غيار', 'أخرى', '', null, undefined, 'نوع قديم'])
  assert.equal(storeFeatures({ business_category: old }).wholesale, true, `wholesale stays on: ${old}`);

assert.equal(on({ business_category: 'مطعم وكافيه' }), 'made,orders');
assert.equal(on({ business_category: 'صيدلية' }), 'expiry');
assert.equal(on({ business_category: 'متجر أونلاين' }), '');
assert.equal(on({ business_category: 'أزياء' }), 'wholesale');

// The owner's own choice wins, broken values do not.
assert.equal(on({ business_category: 'أزياء', features: { made: true, wholesale: false } }), 'made');
for (const broken of [null, 'x', [], { orders: 'yes', unknown: true }]) assert.equal(on({ business_category: 'مطعم وكافيه', features: broken }), 'made,orders');

// Only differences are saved, and they read back to the same choice for every type.
for (const category of BUSINESS_CATEGORIES) {
  const profile = businessProfile(category);
  assert.deepEqual(changedFeatures(category, storeFeatures({ business_category: category })), {});
  for (const { key } of FEATURES) {
    const wanted = { ...storeFeatures({ business_category: category }), [key]: !profile.on.includes(key) };
    assert.deepEqual(Object.keys(changedFeatures(category, wanted)), [key]);
    assert.deepEqual(storeFeatures({ business_category: category, features: changedFeatures(category, wanted) }), wanted);
  }
  assert.ok(profile.label && profile.hint && profile.gets.length && profile.tips.length, category);
}
assert.equal(new Set(BUSINESS_CATEGORIES.map(category => businessProfile(category).label)).size, BUSINESS_CATEGORIES.length);

assert.equal(storeWords({ business_category: 'مطعم وكافيه' }).sell, 'طلب جديد');
assert.equal(storeWords({}).stock, 'المخزون والمنتجات');
assert.equal(orderLabel('dine_in', '7'), 'صالة · طاولة 7');
assert.equal(orderLabel('takeaway', '7'), 'سفري');
assert.equal(orderLabel(null, null), '');

// The kitchen gets the whole order once, then only what changed.
const kebab = { name: 'كباب', qty: 2, note: '' }, pizza = { name: 'بيتزا', qty: 1, note: '' };
const said = lines => lines.map(line => [line.name, line.qty, !!line.off, !!line.changed]);
assert.deepEqual(said(kitchenNews({ a: kebab })), [['كباب', 2, false, false]]);
assert.deepEqual(kitchenNews({ a: kebab }, { a: kebab }), []);
assert.deepEqual(said(kitchenNews({ a: { ...kebab, qty: 3 }, b: pizza }, { a: kebab })), [['كباب', 1, false, false], ['بيتزا', 1, false, false]]);
assert.deepEqual(said(kitchenNews({ b: pizza }, { a: kebab, b: pizza })), [['كباب', 2, true, false]]);
assert.deepEqual(said(kitchenNews({ a: { ...kebab, note: 'بدون بصل' } }, { a: kebab })), [['كباب', 0, false, true]]);
assert.equal(orderNotes(' مستعجل ', [{ name: 'كباب', note: ' بدون بصل ' }, pizza]), 'مستعجل · كباب: بدون بصل');
assert.equal(orderNotes('', [pizza]), '');
console.log('business types ok');
