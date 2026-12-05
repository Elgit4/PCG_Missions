import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

function section(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert.ok(start >= 0 && end > start, `Could not isolate ${startMarker}`);
  return source.slice(start, end);
}

test("contact capture and follow-up updates accept D1 trigger side effects without false conflicts", () => {
  const capture = section("async function createContact(", "async function updateContact(");
  assert.match(capture, /results\.length !== 2/);
  assert.match(capture, /results\.some\(\(result\) => \(result\.meta\?\.changes \?\? 0\) < 1\)/);
  const contact = section("async function updateContact(", "async function assignContact(");
  assert.match(contact, /result\.meta\?\.changes \?\? 0\) < 1/);
  const updateTask = section("async function updateFollowupTask(", "async function reassignFollowupTask(");
  assert.match(updateTask, /UPDATE followup_task AS ft/);
  assert.match(updateTask, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
  const reassignTask = section("async function reassignFollowupTask(", "async function listStaffAudit(");
  assert.match(reassignTask, /UPDATE followup_task AS ft/);
  assert.doesNotMatch(reassignTask, /UPDATE followup_task ft SET/);
  assert.match(reassignTask, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
});

test("staff role review and account-status audit triggers are accepted as additional writes", () => {
  const elevation = section("async function reviewAdminElevationRequest(", "async function requestStaffPasswordReset(");
  assert.match(elevation, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
  assert.match(elevation, /results\[1\]\?\.meta\?\.changes \?\? 0\) < 1/);
  const deletion = section("async function deleteStaffAccount(", "async function listAdminRevocationRequests(");
  assert.match(deletion, /await env\.DB\.batch\(statements\)/);
  assert.match(deletion, /results\.length !== statements\.length/);
  assert.match(deletion, /results\.some\(\(result\) => !result\.success\)/);
  assert.match(deletion, /DELETE FROM session WHERE userId = \?/);
  assert.match(deletion, /DELETE FROM account WHERE userId = \?/);
  assert.match(deletion, /INSERT INTO staff_account_deletion_audit/);
  assert.doesNotMatch(source, /async function changeStaffAccountStatus\(/);
  const revocation = section("async function reviewAdminRevocationRequest(", "function bestScope(");
  assert.match(revocation, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
  assert.match(revocation, /results\[2\]\?\.meta\?\.changes \?\? 0\) < 1/);
});

test("prayer sharing accepts audit-triggered writes", () => {
  const share = section("async function sharePrayerRequest(", "async function revokePrayerShare(");
  assert.match(share, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
  assert.match(share, /results\[1\]\?\.meta\?\.changes \?\? 0\) < 1/);
  const revoke = section("async function revokePrayerShare(", "async function updatePrayerRequestStatus(");
  assert.match(revoke, /results\[0\]\?\.meta\?\.changes \?\? 0\) < 1/);
});
