import { createHash } from "node:crypto";

export async function runDirectAttendanceAcceptance({
  api,
  d1,
  eventId,
  runId,
  branchId,
  otherBranchId,
  otherBranchWorkerCookie,
  unassignedCookie,
  workerCookie,
}) {
  const path = `/api/v1/events/${eventId}/attendance`;
  const crossBranch = await api(
    otherBranchWorkerCookie,
    path,
    "POST",
    {
      idempotency_key: `qa-cross-branch-attendance-${runId}`,
      attendee_name: "Cross-branch unauthorized guest",
    },
    undefined,
    otherBranchId,
  );
  if (![403, 404].includes(crossBranch.status)) {
    throw new Error("Other-branch worker recorded attendance for an event outside their branch.");
  }

  const afterCrossBranchDenial = (await d1(
    "SELECT COUNT(*) AS count FROM event_checkin WHERE event_id=? AND branch_id=?",
    [eventId, branchId],
  ))[0]?.count;
  if (Number(afterCrossBranchDenial) !== 0) {
    throw new Error("Cross-branch attendance denial still created an attendance record.");
  }

  const unassigned = await api(
    unassignedCookie,
    path,
    "POST",
    {
      idempotency_key: `qa-unassigned-attendance-${runId}`,
      attendee_name: "Unauthorized QA Guest",
    },
  );
  if (unassigned.status !== 403 || unassigned.payload?.error?.code !== "EVENT_CHECKIN_NOT_AUTHORIZED") {
    throw new Error(`Unassigned Field Worker attendance was not denied: ${unassigned.status} ${JSON.stringify(unassigned.payload)}`);
  }

  const request = {
    idempotency_key: `qa-attendance-${runId}`,
    attendee_name: "Synthetic QA Guest",
  };
  const recorded = await api(workerCookie, path, "POST", request);
  const checkinId = recorded.payload?.data?.checkin?.id;
  if (recorded.status !== 201 || !checkinId || recorded.payload?.data?.replayed !== false) {
    throw new Error(`Assigned Field Worker direct attendance failed: ${recorded.status} ${JSON.stringify(recorded.payload)}`);
  }
  const storedDigest = (await d1(
    "SELECT typeof(request_digest) AS digest_type, length(request_digest) AS digest_length, hex(request_digest) AS digest_hex FROM event_idempotency_receipt WHERE event_id=? AND operation='event_checkin' AND idempotency_key=?",
    [eventId, request.idempotency_key],
  ))[0];
  const expectedDigestHex = createHash("sha256")
    .update(JSON.stringify({ attendee_name: request.attendee_name, operation: "direct_event_attendance" }))
    .digest("hex");
  if (storedDigest?.digest_type !== "blob" ||
      Number(storedDigest.digest_length) !== 32 ||
      String(storedDigest.digest_hex ?? "").toLowerCase() !== expectedDigestHex) {
    const digestMatches = String(storedDigest?.digest_hex ?? "").toLowerCase() === expectedDigestHex;
    throw new Error(
      `Direct attendance receipt digest is invalid (type=${storedDigest?.digest_type ?? "missing"}, length=${storedDigest?.digest_length ?? "missing"}, matches_expected=${digestMatches}).`,
    );
  }

  const attendanceRead = await api(workerCookie, path, "GET");
  const attendanceRows = attendanceRead.payload?.data?.attendance ?? [];
  if (attendanceRead.status !== 200 ||
      attendanceRead.payload?.data?.total_count !== 1 ||
      !attendanceRows.some((item) => item.id === checkinId) ||
      attendanceRows.some((item) => Object.hasOwn(item, "recorded_by") || Object.hasOwn(item, "registration_id"))) {
    throw new Error("Direct attendance readback did not return one safe, assigned-event attendance record.");
  }

  const replay = await api(workerCookie, path, "POST", request);
  if (replay.status !== 200 ||
      replay.payload?.data?.replayed !== true ||
      replay.payload?.data?.checkin?.id !== checkinId) {
    throw new Error(`Same-key direct attendance replay was not idempotent: ${replay.status} ${JSON.stringify(replay.payload)}`);
  }

  const conflictingReplay = await api(workerCookie, path, "POST", {
    ...request,
    attendee_name: "Changed name for replay conflict",
  });
  if (conflictingReplay.status !== 409 ||
      conflictingReplay.payload?.error?.code !== "IDEMPOTENCY_KEY_REUSED") {
    throw new Error("Direct attendance accepted an idempotency key reused with a different name.");
  }

  const finalCount = (await d1(
    "SELECT COUNT(*) AS count FROM event_checkin WHERE event_id=? AND branch_id=?",
    [eventId, branchId],
  ))[0]?.count;
  if (Number(finalCount) !== 1) {
    throw new Error(`Direct attendance lifecycle should create exactly one check-in, found ${Number(finalCount)}.`);
  }

  return {
    attendanceId: checkinId,
    attendanceCount: Number(finalCount),
    crossBranchDenied: [403, 404].includes(crossBranch.status),
    unassignedDenied: unassigned.status === 403,
    sameKeyReplayPassed: replay.status === 200 && replay.payload?.data?.replayed === true,
    conflictingKeyRejected: conflictingReplay.status === 409 &&
      conflictingReplay.payload?.error?.code === "IDEMPOTENCY_KEY_REUSED",
  };
}
