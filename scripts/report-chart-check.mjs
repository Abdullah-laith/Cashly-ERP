// Self-check for lib/report-chart.ts: node scripts/report-chart-check.mjs
import assert from 'node:assert/strict';
import { busyHours, salesBuckets } from '../lib/report-chart.ts';

// 23:30 UTC on Nov 30 is Dec 1 in Baghdad.
const month = salesBuckets([{ createdAt: '2026-11-30T23:30:00Z', value: 100 }, { createdAt: '2026-12-01T10:00:00Z', value: 50 }, { createdAt: '2026-12-31T20:00:00Z', value: 7 }], '2026-12-01', '2026-12-31');
assert.equal(month.byMonth, false);
assert.equal(month.buckets.length, 31);
assert.deepEqual(month.buckets[0], { key: '2026-12-01', label: '01', value: 150 });
assert.equal(month.buckets[30].value, 7);
assert.equal(month.buckets[15].value, 0);

const year = salesBuckets([{ createdAt: '2026-03-10T10:00:00Z', value: 5 }, { createdAt: '2026-12-20T10:00:00Z', value: 9 }], '2026-01-01', '2026-12-31');
assert.equal(year.byMonth, true);
assert.equal(year.buckets.length, 12);
assert.deepEqual(year.buckets[2], { key: '2026-03', label: '03/26', value: 5 });

const all = salesBuckets([{ createdAt: '2025-11-05T10:00:00Z', value: 1 }, { createdAt: '2026-02-01T10:00:00Z', value: 2 }]);
assert.deepEqual(all.buckets.map(b => b.key), ['2025-11', '2025-12', '2026-01', '2026-02']);
assert.deepEqual(salesBuckets([]), { byMonth: false, buckets: [] });
// Busy hours: Baghdad time, and a backdated sale (exactly midnight) has no hour to count.
const busy = busyHours([{ createdAt: '2026-12-24T15:10:00Z', value: 10 }, { createdAt: '2026-12-24T15:50:00Z', value: 5 }, { createdAt: '2026-12-25T07:00:00Z', value: 3 }, { createdAt: '2026-12-23T21:00:00Z', value: 99 }]);
assert.deepEqual(busy.hours.map(hour => hour.hour), [10, 11, 12, 13, 14, 15, 16, 17, 18]);
assert.deepEqual([busy.peak.hour, busy.peak.count, busy.peak.value, busy.peak.label, busy.day], [18, 2, 15, '6 م', 'الخميس']);
assert.deepEqual(busyHours([]), { hours: [], peak: null, day: null });
assert.equal(busyHours([{ createdAt: '2026-12-24T15:10:00Z', value: 10 }]).day, null);
console.log('report-chart ok');
