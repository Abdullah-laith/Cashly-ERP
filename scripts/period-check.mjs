// Self-check for Baghdad period math: node scripts/period-check.mjs
import assert from 'node:assert/strict';
import { baghdadDayKey, isMonthKey, localDateKey, monthKeyFromDate, periodRange, previousPeriod, shiftMonthKey } from '../lib/month-selection.ts';

const monthly = month => ({ mode: 'monthly', month, date: '', year: 0, startDate: '', endDate: '' });
const inRange = (iso, range) => new Date(iso) >= range.start && new Date(iso) <= range.end;

assert.ok(isMonthKey('2026-11') && isMonthKey('2026-12') && isMonthKey('2026-01'));
assert.ok(!isMonthKey('2026-13') && !isMonthKey('2026-00') && !isMonthKey('2026-1'));

assert.equal(shiftMonthKey('2026-01', -1), '2025-12');
assert.equal(shiftMonthKey('2026-12', 1), '2027-01');

// 22:30 UTC on Nov 30 is 01:30 on Dec 1 in Baghdad.
const lateNight = new Date('2026-11-30T22:30:00Z');
assert.equal(baghdadDayKey(lateNight), '2026-12-01');
assert.equal(localDateKey(lateNight), '2026-12-01');
assert.equal(monthKeyFromDate(lateNight), '2026-12');
assert.ok(inRange('2026-11-30T22:30:00Z', periodRange(monthly('2026-12'))));
assert.ok(!inRange('2026-11-30T22:30:00Z', periodRange(monthly('2026-11'))));
assert.ok(inRange('2026-11-30T20:59:59Z', periodRange(monthly('2026-11'))));

const dec = periodRange(monthly('2026-12'));
assert.equal(dec.start.toISOString(), '2026-11-30T21:00:00.000Z');
assert.equal(dec.end.toISOString(), '2026-12-31T20:59:59.999Z');

// Leap-year February ends on the 29th.
assert.equal(periodRange(monthly('2028-02')).end.toISOString(), '2028-02-29T20:59:59.999Z');
assert.equal(periodRange(monthly('2027-02')).end.toISOString(), '2027-02-28T20:59:59.999Z');

// The comparison period: same length, and cut at the same point while the picked period is still running.
const pick = values => ({ mode: 'monthly', month: '2026-12', date: '2026-12-10', year: 2026, startDate: '2026-12-08', endDate: '2026-12-10', ...values });
const noon = new Date('2026-12-10T09:00:00Z');
const span = (selection, now = noon) => { const { start, end } = previousPeriod(selection, now); return [start, end]; };
assert.deepEqual(span(pick()), ['2026-10-31T21:00:00.000Z', '2026-11-10T09:00:00.000Z']);
assert.deepEqual(span(pick({ month: '2026-11' })), ['2026-09-30T21:00:00.000Z', '2026-10-31T20:59:59.999Z']);
assert.deepEqual(span(pick({ mode: 'daily' })), ['2026-12-08T21:00:00.000Z', '2026-12-09T09:00:00.000Z']);
assert.deepEqual(span(pick({ mode: 'yearly' })), ['2024-12-31T21:00:00.000Z', '2025-12-10T09:00:00.000Z']);
assert.deepEqual(span(pick({ mode: 'custom', endDate: '2026-12-09' })), ['2026-12-05T21:00:00.000Z', '2026-12-07T20:59:59.999Z']);
// March 30 against February: stops at the end of February, never into March.
assert.equal(span(pick({ month: '2027-03' }), new Date('2027-03-30T09:00:00Z'))[1], '2027-02-28T20:59:59.999Z');
assert.equal(previousPeriod(pick({ mode: 'all' })), null);

console.log('period ok');
