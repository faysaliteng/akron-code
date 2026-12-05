// Run as a user in New Zealand would.
process.env.TZ = 'Pacific/Auckland';

const test = require('node:test');
const assert = require('node:assert/strict');
const { addDays, daysBetween } = require('../src/dates');

test('next day', () => {
  assert.equal(addDays('2026-01-31', 1), '2026-02-01');
});

test('days in a week', () => {
  assert.equal(daysBetween('2026-01-05', '2026-01-12'), 7);
});
