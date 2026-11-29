import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const migration = readFileSync(new URL("../migrations/0046_restore_report_and_event_capabilities.sql", import.meta.url), "utf8");



test("event closeout routes use active canonical submit and review capabilities", () => {
  const start = worker.indexOf("async function handleEventWorkspaceOperations(");
  const end = worker.indexOf("\nfunction hasScopedGrant", start + 1);
  assert.ok(start >= 0 && end > start);
  const events = worker.slice(start, end);
  assert.match(events, /event\.closeout\.submit/);
  assert.match(events, /event\.closeout\.review/);
  assert.doesNotMatch(events, /events\.closeout\.review|events\.checkin/);
});

test("event check-in database authorization follows explicit event assignments", () => {
  assert.match(migration, /CREATE TRIGGER event_checkin_authorize_insert[\s\S]*event_staff_assignment[\s\S]*event_team_assignment/);
  assert.match(migration, /actor\.must_change_password=0/);
  assert.match(migration, /EVENT_CHECKIN_NOT_AUTHORIZED/);
  assert.doesNotMatch(migration, /c\.code IN \('events\.checkin','events\.manage'\)/);
});


