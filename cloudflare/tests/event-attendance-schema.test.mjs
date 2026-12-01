import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../migrations/0013_events_attendance_transport.sql", import.meta.url), "utf8");
const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("direct attendance can be recorded without a registration or contact", () => {
  const tableMatch = migration.match(/CREATE TABLE event_checkin \(([\s\S]*?)\n\);/i);
  assert.ok(tableMatch, "event_checkin table definition must exist");
  assert.match(tableMatch[1], /registration_id TEXT,?/i);
  assert.match(tableMatch[1], /contact_id TEXT,?/i);
  assert.match(tableMatch[1], /attendee_name_snapshot TEXT/i);
  assert.match(tableMatch[1], /CHECK\(registration_id IS NOT NULL OR contact_id IS NOT NULL OR length\(trim\(COALESCE\(attendee_name_snapshot,''\)\)\)>0\)/i);

  const route = worker.match(/if\(parts\.length===5&&parts\[4\]==="attendance"&&request\.method==="POST"\)\{([\s\S]*?)\n  \}/);
  assert.ok(route, "staff direct-attendance endpoint must exist");
  assert.match(route[1], /eventAssignmentAllows\(env,context,eventId,branchId,now\)/);
  assert.match(route[1], /event\.status!=="published"\|\|Date\.parse\(String\(event\.ends_at\)\)<=Date\.parse\(now\)/);
  assert.match(route[1], /INSERT INTO event_checkin\(id,event_id,branch_id,registration_id,contact_id,attendee_name_snapshot,checked_in_at,recorded_by,source,client_request_id\)/);
  assert.match(route[1], /VALUES\(\?,\?,\?,NULL,NULL,\?,\?,\?,'staff',\?\)/);
  assert.match(route[1], /context\.staff\.userId/);
  assert.match(route[1], /eventReceiptReplay\(env,eventId,"event_checkin"/);
});

test("direct attendance remains branch-scoped, idempotent and protected by the D1 authorization trigger", () => {
  assert.match(migration, /CREATE TABLE event_idempotency_receipt[\s\S]*'event_checkin'[\s\S]*'event_checkin'/i);
  assert.match(migration, /UNIQUE\(event_id,client_request_id\)/i);
  assert.match(migration, /CREATE TRIGGER event_checkin_authorize_insert[\s\S]*NEW\.recorded_by[\s\S]*EVENT_CHECKIN_NOT_AUTHORIZED/i);
  assert.match(worker, /if\(parts\.length===5&&parts\[4\]==="attendance"&&request\.method==="GET"\)/);
  assert.match(worker, /FROM event_checkin WHERE event_id=\? AND branch_id=\?/);
  assert.match(worker, /total_count:total\?\.total\?\?0/);
  assert.doesNotMatch(worker, /const EVENT_CLOSEOUT_RESPONSE_COLUMNS="[^"]*registration_count/);
  assert.doesNotMatch(worker, /parts\[4\]==="registrations"/);
  assert.doesNotMatch(worker, /parts\[4\]==="staff-registration"/);
});

test("public event publication is an explicit, authorised transition from a private draft", () => {
  const publish = worker.match(/if\(parts\.length===5&&parts\[4\]==="publish"&&request\.method==="POST"\)\{([\s\S]*?)\n  \}/);
  assert.ok(publish, "public event publishing endpoint must exist");
  assert.match(publish[1], /eventHasScopedGrant\(context,"events\.manage","branch"\)/);
  assert.match(publish[1], /event\.status!=="draft"\|\|event\.visibility!=="private"/);
  assert.match(publish[1], /status='published',visibility='public'/);
  assert.match(publish[1], /ends_at>\?/);
});
