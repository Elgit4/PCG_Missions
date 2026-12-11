import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { maskRecipient, validMessage, verifySignature, sendLiveSms, receiveLiveSmsCallback } from "../src/sms-live.ts";


test("live SMS message validation and recipient masking are bounded", () => {
  assert.equal(validMessage("A"), true);
  assert.equal(validMessage("A".repeat(320)), true);
  assert.equal(validMessage("A".repeat(321)), false);
  assert.equal(validMessage("bad\u0000text"), false);
  assert.equal(maskRecipient("+233241234567"), "+233241••••67");
});

test("Arkesel webhook signature verification rejects tampering and stale timestamps", async () => {
  const secret = "unit-test-webhook-secret-which-is-long";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({ sms_id: "msg_123", status: "DELIVERED" });
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(timestamp + "." + payload));
  const signature = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  assert.equal(await verifySignature(timestamp, "v1=" + signature, payload, secret), true);
  assert.equal(await verifySignature(timestamp, "v1=" + signature, payload + " ", secret), false);
  const stale = String(Math.floor(Date.now() / 1000) - 600);
  assert.equal(await verifySignature(stale, "v1=" + signature, payload, secret), false);
});

test("live SMS is fail-closed unless the production feature flag is explicitly enabled", async () => {
  const response = await sendLiveSms(
    new Request("https://worker.example/api/v1/sms/live-send", { method: "POST" }),
    { APP_ENV: "production", SMS_LIVE_ENABLED: "false" },
    "request-test",
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "SMS_LIVE_DISABLED");
});

test("live SMS cannot run in preview even if its feature flag is accidentally enabled", async () => {
  const response = await sendLiveSms(
    new Request("https://worker.example/api/v1/sms/live-send", { method: "POST" }),
    { APP_ENV: "non-production", SMS_LIVE_ENABLED: "true" },
    "request-test",
  );
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error.code, "SMS_LIVE_DISABLED");
});

test("production delivery callback fails closed until a webhook secret is configured", async () => {
  const response = await receiveLiveSmsCallback(
    new Request("https://worker.example/api/v1/webhooks/arkesel/sms-delivery?sms_id=msg_1&status=DELIVERED"),
    { APP_ENV: "production" },
    "request-test",
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "SMS_CALLBACK_NOT_CONFIGURED");
});

test("live SMS source enforces consent, branch scope, idempotency, limits and signed callbacks", async () => {
  const source = await readFile(new URL("../src/sms-live.ts", import.meta.url), "utf8");
  assert.match(source, /sms_consent_status !== "opted_in"/);
  assert.match(source, /SMS_RECIPIENT_SUPPRESSED/);
  assert.match(source, /event\.phone_e164_snapshot = \?/);
  assert.match(source, /event\.rowid DESC/);
  assert.match(source, /contact_status = 'active'/);
  assert.match(source, /authorizeRequestCapability\(request, env, "sms\.live\.send"\)/);
  assert.match(source, /Idempotency-Key/);
  assert.match(source, /BRANCH_DAILY_LIMIT = 50/);
  assert.match(source, /sms_live_branch_daily_limit/);
  assert.match(source, /WHERE sms_live_branch_daily_limit\.attempt_count < \?/);
  assert.doesNotMatch(source, /contacts\.contact_details\.read/);
  assert.match(source, /recipient_masked/);
  assert.match(source, /senderStatus === "approved"/);
  const senderApprovalGuard = source.indexOf('if (senderStatus !== "approved")');
  const liveSendCall = source.indexOf('fetch("https://sms.arkesel.com/api/v2/sms/send"');
  assert.ok(senderApprovalGuard >= 0 && liveSendCall > senderApprovalGuard, "sender approval must be checked before the live send call");
  assert.match(source, /ACTOR_WINDOW_LIMIT = 10/);
  assert.match(source, /sandbox: false/);
  assert.match(source, /X-Arkesel-Webhook-Signature/);
  assert.match(source, /constantTimeHexEquals/);
  assert.match(source, /provider_timeout_or_unreachable_outcome_unknown/);
  assert.match(source, /SMS_PREVIOUS_OUTCOME_UNKNOWN/);
  assert.match(source, /provider_accepted_without_message_id/);
  assert.match(source, /datetime\(request.created_at\) >= datetime\('now', '-30 minutes'\)/);
  assert.doesNotMatch(source, /INSERT INTO sms_live_send_audit[\s\S]{0,800}message_body/);
});

test("contact reads expose the latest phone-level consent decision, not stale per-record state", async () => {
  const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(source, /SELECT consent\.action FROM contact_sms_consent_event consent[\s\S]*?WHERE consent\.phone_e164_snapshot = c\.phone_e164[\s\S]*?ORDER BY consent\.rowid DESC LIMIT 1/);
  assert.match(source, /\), 'unknown'\) AS sms_consent_status/);
  assert.match(source, /CASE WHEN \? = 1 AND \(\$\{detailPredicate\.sql\}\) THEN COALESCE/);
  assert.match(source, /ft\.assignee_user_id = \? AND ft\.status IN \('open', 'in_progress'\)/);
  assert.match(source, /contactScopePredicate\(detailScope, "c", context\.staff\.userId, context\.activeBranch\.branchId, now, true\)/);
  assert.match(source, /includeDetails \? details\.decision\.scopeMode as ContactScopeMode : null,[\s\S]*?now, true/);
  assert.match(source, /const followupAssignmentRow = followupPredicate[\s\S]*?ft\.status IN \('open', 'in_progress'\)/);
  assert.match(source, /current_followup_assignment: currentFollowupAssignment/);
});

test("migration defaults every existing contact to no SMS consent and protects immutable audit", async () => {
  const migration = await readFile(new URL("../migrations/0055_production_arkesel_sms_safety_foundation.sql", import.meta.url), "utf8");
  assert.match(migration, /sms_consent_status TEXT NOT NULL DEFAULT 'unknown'/);
  assert.match(migration, /phone_e164_snapshot TEXT/);
  assert.match(migration, /contact_sms_consent_event_no_update/);
  assert.match(migration, /contact_sms_consent_event_no_delete/);
  assert.match(migration, /sms_live_send_audit_no_update/);
  assert.match(migration, /sms_live_send_audit_no_delete/);
  assert.match(migration, /sms\.live\.send/);
  assert.match(migration, /sms_live_branch_daily_limit/);
  assert.match(migration, /attempt_count BETWEEN 1 AND 50/);
  assert.match(migration, /app_meta m ON m.id=1 AND m.environment='production'/);
});
