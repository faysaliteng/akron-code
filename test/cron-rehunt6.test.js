'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const cron = require('../electron/cronexpr');
const scheduler = require('../electron/scheduler');

const NY = 'CRON_TZ=America/New_York ';
const iso = (ms) => new Date(ms).toISOString();
const dows = (e) => [...cron.parse(e).spec.dow].sort().join('');

test('DOW ranges that end in 7 fold into Sunday', () => {
  assert.strictEqual(dows('0 0 * * 0-7'), '0123456');
  assert.strictEqual(dows('0 0 * * 1-7'), '0123456');
  assert.strictEqual(dows('0 0 * * 5-7'), '056');
  assert.strictEqual(dows('0 0 * * 7'), '0');
  assert.strictEqual(dows('0 0 * * MON-SUN'), '0123456');
  assert.strictEqual(dows('0 0 * * FRI-SUN'), '056');
  assert.strictEqual(dows('0 0 * * SUN'), '0');
  assert.strictEqual(dows('0 0 * * */2'), '0246');
  assert.strictEqual(dows('0 0 * * 1-7/2'), '0135');
  assert.strictEqual(cron.parse('0 0 * * 6-1').ok, false);
  assert.strictEqual(cron.parse('0 0 * * 8').ok, false);
});

test('? means any, with Vixie OR semantics when the other day field is restricted', () => {
  const from = Date.UTC(2026, 0, 1, 0, 0); // Thursday
  assert.ok(cron.parse('0 9 ? * 1').spec.domStar);
  assert.strictEqual(iso(cron.next('CRON_TZ=UTC 0 9 ? * 1', from)), '2026-01-05T09:00:00.000Z'); // Monday
  assert.strictEqual(iso(cron.next('CRON_TZ=UTC 0 9 15 * ?', from)), '2026-01-15T09:00:00.000Z');
  // both restricted: the 13th OR a Friday
  assert.strictEqual(iso(cron.next('CRON_TZ=UTC 0 9 13 * 5', from)), '2026-01-02T09:00:00.000Z');
  assert.strictEqual(iso(cron.next('CRON_TZ=UTC 0 9 * * ?', from)), '2026-01-01T09:00:00.000Z');
});

test('bad steps, out-of-range values and L/W/# are rejected with a clear error', () => {
  for (const e of ['*/0 * * * *', '5/0 * * * *', '60 * * * *', '0 24 * * *', '0 0 32 * *', '0 0 0 * *', '0 0 1 13 *', '0 0 1 0 *', '*/x * * * *', '1-2-3 * * * *']) {
    const p = cron.parse(e);
    assert.strictEqual(p.ok, false, e);
    assert.ok(p.error, e);
  }
  for (const e of ['0 0 L * *', '0 0 15W * *', '0 0 * * 5#2', '0 0 * * 5L']) {
    const p = cron.parse(e);
    assert.strictEqual(p.ok, false, e);
    assert.match(p.error, /not supported/);
  }
  assert.strictEqual(cron.next('*/0 * * * *', Date.UTC(2026, 0, 1)), null);
});

test('Feb 30 terminates with null; Feb 29 finds the leap year', () => {
  const from = Date.UTC(2026, 0, 1);
  assert.strictEqual(cron.next('0 0 30 2 *', from), null);
  assert.strictEqual(cron.next(NY + '0 0 30 2 *', from), null);
  assert.strictEqual(iso(cron.next('CRON_TZ=UTC 0 0 29 2 *', from)), '2028-02-29T00:00:00.000Z');
  assert.strictEqual(iso(cron.next(NY + '0 0 29 2 *', from)), '2028-02-29T05:00:00.000Z');
});

test('America/New_York daily 09:00 from a UTC base, across DST', () => {
  assert.strictEqual(iso(cron.next(NY + '0 9 * * *', Date.UTC(2026, 0, 15, 12, 0))), '2026-01-15T14:00:00.000Z'); // EST
  assert.strictEqual(iso(cron.next(NY + '0 9 * * *', Date.UTC(2026, 0, 15, 14, 0))), '2026-01-16T14:00:00.000Z'); // strictly after
  assert.strictEqual(iso(cron.next(NY + '0 9 * * *', Date.UTC(2026, 5, 15, 12, 0))), '2026-06-15T13:00:00.000Z'); // EDT
  // day of the change: 09:00 on Mar 8 is already EDT
  assert.strictEqual(iso(cron.next(NY + '0 9 * * *', Date.UTC(2026, 2, 7, 15, 0))), '2026-03-08T13:00:00.000Z');
});

test('spring forward (Mar 8 2026): 02:30 local does not exist and fires once at 03:00 EDT', () => {
  const a = cron.next(NY + '30 2 * * *', Date.UTC(2026, 2, 8, 5, 0));
  assert.strictEqual(iso(a), '2026-03-08T07:00:00.000Z');
  assert.strictEqual(iso(cron.next(NY + '30 2 * * *', a)), '2026-03-09T06:30:00.000Z'); // 02:30 EDT next day
  assert.strictEqual(iso(cron.next(NY + '30 2 * * *', Date.UTC(2026, 2, 7, 8, 0))), '2026-03-08T07:00:00.000Z');
  // an hourly job just keeps its real minutes
  assert.strictEqual(iso(cron.next(NY + '0 * * * *', Date.UTC(2026, 2, 8, 6, 30))), '2026-03-08T07:00:00.000Z');
});

test('fall back (Nov 1 2026): 01:30 happens twice and fires once', () => {
  const first = cron.next(NY + '30 1 * * *', Date.UTC(2026, 10, 1, 4, 0));
  assert.strictEqual(iso(first), '2026-11-01T05:30:00.000Z'); // 01:30 EDT
  const after = cron.next(NY + '30 1 * * *', first);
  assert.strictEqual(iso(after), '2026-11-02T06:30:00.000Z'); // next day 01:30 EST, not 06:30Z again
  // 09:00 after the change is EST
  assert.strictEqual(iso(cron.next(NY + '0 9 * * *', Date.UTC(2026, 10, 1, 12, 0))), '2026-11-01T14:00:00.000Z');
  // an hourly job runs on both 01:00s
  const h1 = cron.next(NY + '0 * * * *', Date.UTC(2026, 10, 1, 4, 30));
  assert.strictEqual(iso(h1), '2026-11-01T05:00:00.000Z');
  assert.strictEqual(iso(cron.next(NY + '0 * * * *', h1)), '2026-11-01T06:00:00.000Z');
});

test('scheduler: daily/weekdays/weekly/hourly honour the trigger timeZone', () => {
  const nyTr = (o) => ({ type: 'schedule', timeZone: 'America/New_York', ...o });
  const f = (tr, from) => scheduler.computeNext({ triggers: [tr] }, from);
  assert.strictEqual(iso(f(nyTr({ cadence: 'daily', time: '09:00' }), Date.UTC(2026, 5, 15, 12, 0))), '2026-06-15T13:00:00.000Z');
  assert.strictEqual(iso(f(nyTr({ cadence: 'daily', time: '09:00' }), Date.UTC(2026, 0, 15, 12, 0))), '2026-01-15T14:00:00.000Z');
  // Fri Jan 16 2026 15:00Z is after 09:00 ET: weekdays skips to Monday
  assert.strictEqual(iso(f(nyTr({ cadence: 'weekdays', time: '09:00' }), Date.UTC(2026, 0, 16, 15, 0))), '2026-01-19T14:00:00.000Z');
  assert.strictEqual(iso(f(nyTr({ cadence: 'weekly', time: '09:30', dayOfWeek: 3 }), Date.UTC(2026, 0, 1, 0, 0))), '2026-01-07T14:30:00.000Z');
  assert.strictEqual(iso(f(nyTr({ cadence: 'hourly', minute: 15 }), Date.UTC(2026, 0, 1, 10, 20))), '2026-01-01T11:15:00.000Z');
  // New York evening is already the next UTC day
  assert.strictEqual(iso(f(nyTr({ cadence: 'daily', time: '21:00' }), Date.UTC(2026, 0, 15, 12, 0))), '2026-01-16T02:00:00.000Z');
});

test('scheduler: without timeZone the machine-zone behaviour is unchanged', () => {
  const from = new Date(2026, 5, 15, 8, 0, 0, 0).getTime();
  const r = scheduler.computeNext({ triggers: [{ type: 'schedule', cadence: 'daily', time: '09:00' }] }, from);
  assert.strictEqual(r, new Date(2026, 5, 15, 9, 0, 0, 0).getTime());
});
