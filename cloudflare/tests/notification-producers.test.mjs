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

test("team-owned follow-up tasks notify only eligible active leaders on create, reassignment and contact handoff", () => {
  const eligibilityStart = worker.indexOf("function followupTeamTargetEligibilitySql");
  const eligibilityEnd = worker.indexOf("interface TeamFollowupNotificationInput", eligibilityStart);
  assert.ok(eligibilityStart >= 0 && eligibilityEnd > eligibilityStart);
  const eligibility = worker.slice(eligibilityStart, eligibilityEnd);
  assert.match(eligibility, /membership_role = 'leader'/);
  assert.match(eligibility, /followup\.read/);
  assert.match(eligibility, /followup\.update/);
  assert.match(eligibility, /target_read_grant\.scope_mode = 'branch'/);
  assert.match(eligibility, /target_read_grant\.scope_mode = 'team'/);
  assert.doesNotMatch(eligibility, /scope_mode = 'assigned'/);

  const notificationStart = worker.indexOf("function followupTeamAssignmentNotificationStatement");
  const notificationEnd = worker.indexOf("function contactHandoffTeamFollowupNotificationStatement", notificationStart);
  assert.ok(notificationStart >= 0 && notificationEnd > notificationStart);
  const notification = worker.slice(notificationStart, notificationEnd);
  assert.match(notification, /INSERT OR IGNORE INTO staff_notification/);
  assert.match(notification, /membership_role = 'leader'/);
  assert.match(notification, /followup\.read/);
  assert.match(notification, /followup\.update/);
  assert.match(notification, /target_type, target_id/);
  assert.match(notification, /\? \|\| ':' \|\| eligible_leader\.auth_user_id/);
  assert.match(notification, /ft\.assignee_user_id IS NULL/);
  assert.match(notification, /ft\.status IN \('open', 'in_progress'\)/);
  assert.doesNotMatch(notification, /first_name|last_name|task_note/);

  const contactHandoffStart = notificationEnd;
  const contactHandoffEnd = worker.indexOf("function contactStaffTargetEligibilitySql", contactHandoffStart);
  assert.ok(contactHandoffEnd > contactHandoffStart);
  const contactHandoff = worker.slice(contactHandoffStart, contactHandoffEnd);
  assert.match(contactHandoff, /contact_assignment_handoff/);
  assert.match(contactHandoff, /contact-assignment:/);
  assert.match(contactHandoff, /followup\.read/);
  assert.match(contactHandoff, /followup\.update/);

  assert.match(worker, /followupTeamAssignmentNotificationStatement\(env, \{/);
  assert.match(worker, /contactHandoffTeamFollowupNotificationStatement\(env, \{/);
  assert.match(worker, /CONTACT_HANDOFF_TARGET_CANNOT_RECEIVE_OPEN_FOLLOWUP_WORK/);

  const reassignmentStart = worker.indexOf("async function reassignFollowupTask");
  const reassignmentEnd = worker.indexOf("async function listStaffAudit", reassignmentStart);
  assert.ok(reassignmentStart >= 0 && reassignmentEnd > reassignmentStart);
  const reassignment = worker.slice(reassignmentStart, reassignmentEnd);
  assert.match(reassignment, /teamNotificationStatementIndex = statements\.length/);
  assert.match(reassignment, /teamNotificationStatementIndex !== null && batchSummary\.notificationChanges < 1/);
});

const chatWorker = readFileSync(new URL("../src/chat-kv-api.ts", import.meta.url), "utf8");

test("chat messages create idempotent recipient inbox notifications and web push without notifying the sender", () => {
  const start = chatWorker.indexOf("async function sendMessage");
  const end = chatWorker.indexOf("async function markRead", start);
  assert.ok(start >= 0 && end > start);
  const producer = chatWorker.slice(start, end);
  assert.match(producer, /action: "list_members", conversation_id: conversationId/);
  assert.match(producer, /action: "get_conversation", conversation_id: conversationId/);
  assert.match(producer, /activeTeamMember\(env/);
  assert.match(producer, /member\.left_at === null && member\.profile_id !== result\.message\.sender_profile_id/);
  assert.match(producer, /cap\.code='chat\.use'/);
  assert.match(producer, /INSERT OR IGNORE INTO staff_notification/);
  assert.match(producer, /'New chat message'/);
  assert.match(producer, /chat-message:/);
  assert.match(producer, /FROM staff_push_subscription/);
  assert.match(producer, /sendWebPushNotification\(device, payload, vapid\)/);
  assert.match(producer, /Promise\.allSettled\(devices\.map/);
  assert.match(producer, /if \(!result\.replayed\)/);
  assert.match(producer, /chat_message_notification_failed/);
  assert.doesNotMatch(producer, /message\.body/);
});
