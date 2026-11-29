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


test("excluded Transport data is not queried or exposed by retained Events and closeout", () => {
  assert.doesNotMatch(worker, /FROM\\s+transport_reservation/i);

  const eventColumns = worker.match(/const EVENT_RESPONSE_COLUMNS="([^"]+)";/)?.[1];
  assert.ok(eventColumns, "event response projection must be explicit");
  assert.doesNotMatch(eventColumns, /transport_enabled/i);

  const closeoutColumns = worker.match(/const EVENT_CLOSEOUT_RESPONSE_COLUMNS="([^"]+)";/)?.[1];
  assert.ok(closeoutColumns, "closeout response projection must be explicit");
  assert.doesNotMatch(closeoutColumns, /transport/i);

  // The legacy D1 column remains for schema compatibility, but is never
  // calculated from a reservation table or returned to staff clients.
  assert.match(worker, /transport_seat_count=0/);
});

test("event check-in database authorization follows explicit event assignments", () => {
  assert.match(migration, /CREATE TRIGGER event_checkin_authorize_insert[\s\S]*event_staff_assignment[\s\S]*event_team_assignment/);
  assert.match(migration, /actor\.must_change_password=0/);
  assert.match(migration, /EVENT_CHECKIN_NOT_AUTHORIZED/);
  assert.doesNotMatch(migration, /c\.code IN \('events\.checkin','events\.manage'\)/);
});


