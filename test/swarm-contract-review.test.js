'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Clinic team run on 1.7.22 (2 Dec 2026, 9 min 34 s, 4.0M tokens, 97/97 tests):
// the frontend worker read `today`, `upcomingCount`, `patientCount` while the
// backend worker returned `today_appointments`, `upcoming_count`,
// `patient_count`, so the doctor dashboard showed zeros with 15 appointments in
// the database. The Supervisor checked the API but, by its own report, never
// looked at the screens. Workers never see each other's code: the plan has to
// carry one contract to all of them, and the review has to look at the screens.
const test = require('node:test');
const assert = require('node:assert/strict');
const swarm = require('../electron/swarm');

test('the plan writes one shared API contract into every subtask that touches it', () => {
  const p = swarm.SUPERVISOR_PLAN_PROMPT;
  assert.match(p, /never see each other's code/);
  assert.match(p, /paste the same text into the prompt of EVERY subtask\s+that touches it/);
  assert.match(p, /exact JSON field names and\s+shapes of every request and response/);
  assert.match(p, /how the login token is sent and named/);
  assert.match(p, /One naming style for the whole contract/);
});

test('the review opens each main screen with seeded data and compares it with the API', () => {
  const m = swarm.SUPERVISOR_MERGE_PROMPT;
  assert.match(m, /open each main screen with its real \(seeded\) data in the browser \(or verify_ui\)/);
  assert.match(m, /signed in as each role the goal names/);
  assert.match(m, /zeros or "nothing yet" while the API has data is an integration bug/);
  assert.match(m, /Static checks and API calls alone do not show that a screen works/);
});
