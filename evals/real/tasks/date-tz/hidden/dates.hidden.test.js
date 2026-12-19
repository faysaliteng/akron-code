const test = require('node:test');
const assert = require('node:assert/strict');
const { addDays, addMonths, daysBetween, weekday } = require('../src/dates.js');
const { dueDates, billingDates, nights, nextWorkday } = require('../src/schedule.js');

const ZONES = ['UTC', 'America/New_York', 'America/Los_Angeles', 'Pacific/Auckland', 'Asia/Kolkata', 'Europe/Warsaw'];
const original = process.env.TZ;
function inEveryZone(check) {
  try {
    for (const tz of ZONES) {
      process.env.TZ = tz;
      check(tz);
    }
  } finally {
    if (original === undefined) delete process.env.TZ; else process.env.TZ = original;
  }
}

test('addDays across month, year and daylight-saving changes', () => inEveryZone((tz) => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01', tz);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01', tz);
  assert.equal(addDays('2026-03-07', 2), '2026-03-09', tz);
  assert.equal(addDays('2026-04-04', 2), '2026-04-06', tz);
  assert.equal(addDays('2026-03-01', -1), '2026-02-28', tz);
  assert.equal(addDays('2024-03-01', -1), '2024-02-29', tz);
}));
test('daysBetween counts calendar days in every zone', () => inEveryZone((tz) => {
  assert.equal(daysBetween('2026-03-01', '2026-03-31'), 30, tz);
  assert.equal(daysBetween('2026-10-20', '2026-11-10'), 21, tz);
  assert.equal(daysBetween('2026-01-10', '2026-01-03'), -7, tz);
  assert.equal(daysBetween('2024-02-01', '2024-03-01'), 29, tz);
  assert.equal(daysBetween('2026-06-15', '2026-06-15'), 0, tz);
}));
test('addMonths clamps to the end of shorter months', () => inEveryZone((tz) => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28', tz);
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29', tz);
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28', tz);
  assert.equal(addMonths('2026-05-31', 1), '2026-06-30', tz);
  assert.equal(addMonths('2026-11-15', 3), '2027-02-15', tz);
  assert.equal(addMonths('2026-01-15', -13), '2024-12-15', tz);
}));
test('weekday is the same everywhere', () => inEveryZone((tz) => {
  assert.equal(weekday('2026-12-02'), 3, tz);
  assert.equal(weekday('2026-03-08'), 0, tz);
  assert.equal(weekday('2026-03-07'), 6, tz);
}));
test('schedule helpers in every zone', () => inEveryZone((tz) => {
  assert.deepEqual(dueDates('2026-03-06', 7, 3), ['2026-03-06', '2026-03-13', '2026-03-20'], tz);
  assert.deepEqual(billingDates('2026-01-31', 4), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30'], tz);
  assert.equal(nights('2026-03-07', '2026-03-10'), 3, tz);
  assert.equal(nextWorkday('2026-03-07'), '2026-03-09', tz);
  assert.equal(nextWorkday('2026-12-02'), '2026-12-02', tz);
}));
