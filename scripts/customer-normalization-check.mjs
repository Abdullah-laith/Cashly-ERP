// Self-check for customer matching keys: node scripts/customer-normalization-check.mjs
import assert from 'node:assert/strict';
import { normalizeCustomerPhone as phone, normalizeCustomerText as name } from '../lib/customer-normalization.ts';

assert.equal(name('أحمد  علي'), name('احمد علي'));
assert.equal(name(' إسراء '), name('اسراء'));
assert.equal(name('فاطمة'), name('فاطمه'));
assert.equal(name('مصطفى'), name('مصطفي'));
assert.equal(name('مُحَمَّد'), name('محمد'));
assert.notEqual(name('احمد'), name('محمد'));

for (const value of ['07701234567', '+964 770 123 4567', '00964-770-123-4567', '9647701234567', '٠٧٧٠١٢٣٤٥٦٧', '(0770) 123 4567', '7701234567']) {
  assert.equal(phone(value), '07701234567', value);
}
assert.equal(phone(''), '');
assert.equal(phone(null), '');
assert.equal(phone('123'), '123');

console.log('customer normalization ok');
