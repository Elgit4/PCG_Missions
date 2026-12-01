import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runDirectAttendanceAcceptance } from "../scripts/event-attendance-acceptance.mjs";

test("authenticated acceptance exercises direct event attendance, branch denial, and idempotent replay", async () => {
  const eventId = "40000000-0000-4000-8000-000000000001";
  const branchId = "30000000-0000-4000-8000-000000000001";
  const otherBranchId = "30000000-0000-4000-8000-000000000002";
  const attendeeId = "50000000-0000-4000-8000-000000000001";
  const calls = [];
  const attendance = [];

  const api = async (cookie, path, method = "GET", body, _idempotencyHeader, selectedBranchId = branchId) => {
    calls.push({ cookie, path, method, body, selectedBranchId });
    assert.equal(path, `/api/v1/events/${eventId}/attendance`, "the rehearsal must call only the direct attendance route");

    if (selectedBranchId === otherBranchId) {
      return { status: 404, payload: { error: { code: "EVENT_NOT_FOUND" } } };
    }
    if (cookie === "unassigned" && method === "POST") {
      return { status: 403, payload: { error: { code: "EVENT_CHECKIN_NOT_AUTHORIZED" } } };
    }
    if (method === "GET") {
      return {
        status: 200,
        payload: {
          data: {
            attendance: attendance.map((item) => ({
              id: item.id,
              event_id: eventId,
              branch_id: branchId,
              attendee_name_snapshot: item.name,
              checked_in_at: "2026-12-01T10:00:00.000Z",
              source: "staff",
            })),
            total_count: attendance.length,
          },
        },
      };
    }
    assert.equal(method, "POST");
    assert.equal(typeof body?.idempotency_key, "string");
    assert.equal(body.registration_id, undefined);
    assert.equal(body.contact_id, undefined);
    const existing = attendance.find((item) => item.key === body.idempotency_key);
    if (existing) {
      if (existing.name !== body.attendee_name) {
        return { status: 409, payload: { error: { code: "IDEMPOTENCY_KEY_REUSED" } } };
      }
      return {
        status: 200,
        payload: { data: { checkin: { id: existing.id }, replayed: true, response_status: 201 } },
      };
    }
    const item = { id: attendeeId, key: body.idempotency_key, name: body.attendee_name };
    attendance.push(item);
    return {
      status: 201,
      payload: { data: { checkin: { id: item.id }, replayed: false, response_status: 201 } },
    };
  };

  const d1Calls = [];
  const d1 = async (sql, params) => {
    d1Calls.push({ sql, params });
    if (sql.includes("FROM event_idempotency_receipt")) {
      assert.deepEqual(params, [eventId, "qa-attendance-test-123"]);
      return [{
        digest_type: "blob",
        digest_length: 32,
        digest_hex: createHash("sha256")
          .update(JSON.stringify({ attendee_name: "Synthetic QA Guest", operation: "direct_event_attendance" }))
          .digest("hex"),
      }];
    }
    assert.match(sql, /FROM event_checkin WHERE event_id=\? AND branch_id=\?/);
    assert.deepEqual(params, [eventId, branchId]);
    return [{ count: attendance.length }];
  };

  const result = await runDirectAttendanceAcceptance({
    api,
    d1,
    eventId,
    runId: "test-123",
    branchId,
    otherBranchId,
    otherBranchWorkerCookie: "other-branch",
    unassignedCookie: "unassigned",
    workerCookie: "assigned",
  });

  assert.deepEqual(result, {
    attendanceId: attendeeId,
    attendanceCount: 1,
    crossBranchDenied: true,
    unassignedDenied: true,
    sameKeyReplayPassed: true,
    conflictingKeyRejected: true,
  });
  assert.equal(attendance.length, 1);
  assert.equal(calls.length, 6);
  assert.deepEqual(calls.map((call) => call.method), ["POST", "POST", "POST", "GET", "POST", "POST"]);
  assert.equal(calls[0].selectedBranchId, otherBranchId);
  assert.equal(calls[0].body.attendee_name, "Cross-branch unauthorized guest");
  assert.equal(calls[2].body.attendee_name, "Synthetic QA Guest");
  assert.equal(calls[4].body.attendee_name, "Synthetic QA Guest");
  assert.equal(calls[5].body.attendee_name, "Changed name for replay conflict");
  assert.equal(d1Calls.length, 3);
});

test("authenticated acceptance summary records direct attendance outcomes without retired registration variables", () => {
  const runner = readFileSync(new URL("../scripts/run_authenticated_acceptance.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(runner, /unassignedRegistration|unassignedCheckin/);
  assert.match(runner, /crossBranchAttendanceDenied: eventAttendance\.crossBranchDenied === true/);
  assert.match(runner, /unassignedAttendanceDenied: eventAttendance\.unassignedDenied === true/);
  assert.match(runner, /directAttendanceReplayPassed: eventAttendance\.sameKeyReplayPassed === true/);
  assert.match(runner, /conflictingAttendanceKeyRejected: eventAttendance\.conflictingKeyRejected === true/);
});

test("authenticated event fixture no longer uses retired registration or capacity fields", () => {
  const runner = readFileSync(new URL("../scripts/run_authenticated_acceptance.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(runner, /event_registration|registration_state|capacity|\/registrations/);
});
