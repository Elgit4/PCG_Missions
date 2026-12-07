import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("event staff and team assignment writes recipient-scoped in-app notifications atomically", () => {
  const start = worker.indexOf('if(isAssignmentCollection&&request.method==="POST")');
  const end = worker.indexOf('if(isAssignmentRevoke&&request.method==="POST")', start);
  assert.ok(start >= 0 && end > start);
  const assignment = worker.slice(start, end);

  assert.match(assignment, /const statements:D1PreparedStatement\[\]=\[statement\]/);
  assert.match(assignment, /INSERT OR IGNORE INTO staff_notification/g);
  assert.match(assignment, /'event_assigned'/);
  assert.match(assignment, /JOIN event_staff_assignment a ON a\.id=\?/);
  assert.match(assignment, /FROM staff_team_membership stm/);
  assert.match(assignment, /JOIN staff_profile sp ON sp\.id=stm\.staff_profile_id AND sp\.account_status='active'/);
  assert.match(assignment, /event-assignment:/);
  assert.match(assignment, /event-team-assignment:/);
  assert.match(assignment, /crypto\.randomUUID\(\),branchId,eventId,\s*`event-assignment:/);
  assert.match(assignment, /\.bind\(branchId,eventId,id,now,id,targetId,branchId,now,now\)/);
  assert.match(assignment, /await env\.DB\.batch\(statements\)/);
  assert.match(assignment, /results\[0\].*changes/s);
});

test("contact capture sends generic in-app and Web Push alerts to every subscribed device of eligible branch staff", () => {
  const start = worker.indexOf("// Notify active branch staff with contact-related privileges.");
  const end = worker.indexOf("return respondWithContact(contactId, 201, false);", start);
  assert.ok(start >= 0 && end > start);
  const producer = worker.slice(start, end);

  assert.match(producer, /SELECT DISTINCT sp\.auth_user_id, sp\.id AS staff_profile_id/);
  assert.match(producer, /WHERE sp\.account_status = 'active'/);
  assert.match(producer, /sra\.branch_id = \?/);
  assert.match(producer, /c\.code IN \('contacts\.read','contacts\.create','contact\.read\.scoped','contact\.capture\.create'\)/);
  assert.match(producer, /INSERT OR IGNORE INTO staff_notification/);
  assert.match(producer, /'New contact added'/);
  assert.match(producer, /contact-capture:\$\{contactId\}:\$\{recipient\.auth_user_id\}/);
  assert.match(producer, /FROM staff_push_subscription\s+WHERE staff_profile_id IN/);
  assert.match(producer, /Promise\.allSettled\(devices\.map\(async \(device\) =>/);
  assert.match(producer, /sendWebPushNotification\(device, pushPayload, vapid\)/);
  assert.match(producer, /delivery\.value\.status === 404 \|\|\s*delivery\.value\.status === 410/);
});

test("follow-up creation and reassignment retain their existing notification producers", () => {
  assert.match(worker, /followup-task:\$\{taskId\}:assigned:/);
  assert.match(worker, /followup-task:\$\{taskId\}:assignment:/);
  assert.match(worker, /INSERT OR IGNORE INTO staff_notification/);
});


test("contact follow-up reports atomically notify only currently authorised branch, assigned and team readers", () => {
  const start = worker.indexOf("async function createContactFollowupReport(");
  const end = worker.indexOf("async function listContactNotes(", start);
  assert.ok(start >= 0 && end > start);
  const producer = worker.slice(start, end);

  assert.match(producer, /authorizeRequestCapability\(request, env, "contacts\.followup_report\.create"/);
  assert.match(producer, /contact_assignment_audit/);
  assert.match(producer, /'contact_report_submitted'/);
  assert.match(producer, /'contact_followup_report'/);
  assert.match(producer, /JOIN role_capability rc/);
  assert.match(producer, /cap\.code = 'contacts\.read'/);
  assert.match(producer, /rc\.scope_mode = 'branch'/);
  assert.match(producer, /rc\.scope_mode = 'assigned'/);
  assert.match(producer, /rc\.scope_mode = 'team'/);
  assert.match(producer, /staff_team_membership/);
  assert.match(producer, /sp\.auth_user_id <> \?/);
  assert.match(producer, /INSERT OR IGNORE INTO staff_notification/);
  assert.match(producer, /await env\.DB\.batch\(statements\)/);
  assert.match(producer, /ensureWebPushVapidKeys/);
  assert.match(producer, /sendWebPushNotification/);
  assert.match(producer, /Promise\.allSettled/);
  assert.match(producer, /delivery\.value\.status === 404 \|\| delivery\.value\.status === 410/);
  assert.match(producer, /idempotent_replay: true/);
  assert.match(producer, /CONTACT_FOLLOWUP_REPORT_WRITE_FAILED/);
  const notificationInsertStart = producer.indexOf("INSERT OR IGNORE INTO staff_notification");
  const notificationInsertEnd = producer.indexOf(").bind(", notificationInsertStart);
  assert.ok(notificationInsertStart >= 0 && notificationInsertEnd > notificationInsertStart);
  const notificationInsert = producer.slice(notificationInsertStart, notificationInsertEnd);
  assert.doesNotMatch(notificationInsert, /report_body|payload/);
  const pushPayloadStart = producer.indexOf("const pushPayload = {");
  const pushPayloadEnd = producer.indexOf("};", pushPayloadStart);
  assert.ok(pushPayloadStart >= 0 && pushPayloadEnd > pushPayloadStart);
  const pushPayload = producer.slice(pushPayloadStart, pushPayloadEnd);
  assert.doesNotMatch(pushPayload, /report_body|payload|contactId/);
  assert.match(producer, /A follow-up report is ready for review by staff with access/);
});
