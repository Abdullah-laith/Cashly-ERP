// Self-check for the exchange-rate helpers: node scripts/currency-check.mjs
import assert from 'node:assert/strict';
import { formatMoney, rateLabel, suggestedRate, unitsPer } from '../lib/currency.ts';

assert.equal(unitsPer('IQD', 'USD', 1500), 1500);          // 1 $ = 1500 د.ع
assert.equal(unitsPer('USD', 'IQD', 1500), 1 / 1500);      // same rate, other way round
assert.equal(unitsPer('IQD', 'IQD', 1500), 1);
assert.equal(Math.round(150000 / unitsPer('IQD', 'USD', 1500) * 100) / 100, 100);
assert.equal(rateLabel('USD', 'IQD', 1500), '1 $ = 1,500 د.ع');
assert.equal(rateLabel('IQD', 'USD', 1500), '1 $ = 1,500 د.ع');
assert.equal(suggestedRate('IQD', 'USD'), 1310);
assert.equal(formatMoney(12.345, 'USD'), '12.35 $');
assert.equal(formatMoney(1500.6, 'IQD'), '1,501 د.ع');
console.log('currency ok');
