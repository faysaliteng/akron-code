// Run as a user in New Zealand would.
process.env.TZ = 'Pacific/Auckland';

const test = require('node:test');
const assert = require('node:assert/strict');
const { addDays, addMonths, daysBetween, weekday } = require('../src/dates');

test('next day', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
});

test('days in a week', () => {
  assert.equal(daysBetween('2026-01-05', '2026-01-12'), 7);
});

test('US daylight saving does not lose a day', () => {
  process.env.TZ = 'America/New_York';
  assert.equal(daysBetween('2026-03-01', '2026-03-31'), 30);
  assert.equal(weekday('2026-12-02'), 3);
  process.env.TZ = 'Pacific/Auckland';
});

test('end of month clamps', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2024-01-31', 1), '2024-02-29');
});
