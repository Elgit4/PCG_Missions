import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { hash } from "bcryptjs";
import { processDueFollowupReminders } from "../src/scheduled-followup-reminders.ts";
import { runDirectAttendanceAcceptance } from "./event-attendance-acceptance.mjs";

const databaseId = process.env.DB_ID;
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN;
const localD1Mode = process.env.PCG_D1_MODE === "local";
const databaseName = process.env.DB_NAME || "pcg-missions-local-acceptance";
const localPersistTo = process.env.PCG_D1_PERSIST_TO || ".wrangler/acceptance-state";
const workerUrl = (process.env.WORKER_URL || "http://127.0.0.1:8787").replace(/\/$/, "");
const origin = "http://localhost:8787";
const runId = process.env.GITHUB_RUN_ID || "local";
const fetchWithTimeout = async (url, init = {}) => {
  const method = String(init.method ?? "GET").toUpperCase();
  const target = new URL(url);
  const isD1 = target.pathname.includes("/d1/database/");
  const safePath = isD1
    ? "Cloudflare D1 query"
    : target.pathname.replace(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
        ":id",
      );
  const label = isD1 ? `D1 ${method}` : `${method} ${safePath}`;
  const startedAt = Date.now();
  console.log("ACCEPTANCE_FETCH_START", label);
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
    console.log("ACCEPTANCE_FETCH_END", label, "status=" + response.status, "ms=" + (Date.now() - startedAt));
    return response;
  } catch (error) {
    console.error(
      "ACCEPTANCE_FETCH_ERROR",
      label,
      "ms=" + (Date.now() - startedAt),
      error instanceof Error ? error.name : "UnknownError",
    );
    throw error;
  }
};

if (!localD1Mode && (!databaseId || !accountId || !apiToken)) {
  throw new Error("Missing Cloudflare D1 acceptance credentials");
}
if (localD1Mode && !databaseName) {
  throw new Error("Missing local D1 acceptance database name");
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NULL";
  if (typeof value === "boolean") return value ? "1" : "0";
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function bindSql(sql, params) {
  let index = 0;
  const bound = sql.replace(/\?/g, () => {
    if (index >= params.length) throw new Error("Missing SQL bind parameter");
    return sqlLiteral(params[index++]);
  });
  if (index !== params.length) throw new Error("Unused SQL bind parameter");
  return bound;
}

async function d1(sql, params = []) {
  const statement = bindSql(sql, params);
  if (localD1Mode) {
    let output;
    try {
      output = execFileSync(
        "npx",
        [
          "wrangler",
          "d1",
          "execute",
          databaseName,
          "--local",
          "--json",
          "--yes",
          "--persist-to",
          localPersistTo,
          "--config",
          "wrangler.restore-rehearsal.toml",
          "--command",
          statement,
        ],
        {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"],
          shell: process.platform === "win32",
        },
      );
    } catch (error) {
      const details = [
        error?.stderr?.toString?.(),
        error?.stdout?.toString?.(),
        error instanceof Error ? error.message : "Unknown error",
      ].filter(Boolean).join("\n").slice(0, 1200);
      throw new Error(`Local D1 acceptance query failed: ${details}`);
    }

    let payload;
    try {
      payload = JSON.parse(output);
    } catch {
      throw new Error("Local D1 acceptance query returned invalid JSON.");
    }
    const statements = Array.isArray(payload) ? payload : [payload];
    const failed = statements.find((item) => item?.success === false);
    if (failed) {
      throw new Error(`Local D1 acceptance query failed: ${JSON.stringify(failed).slice(0, 600)}`);
    }
    return statements.flatMap((item) => Array.isArray(item?.results) ? item.results : []);
  }

  const response = await fetchWithTimeout(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql: statement }),
    },
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.success !== true) {
    throw new Error(`Cloudflare D1 acceptance query failed (${response.status}): ${JSON.stringify(payload?.errors ?? payload).slice(0, 600)}`);
  }
  return payload.result?.[0]?.results ?? [];
}

async function insertUser(roleCode, label, assignerProfileId, bootstrapAdmin = false, targetBranchId = branchId) {
  const userId = randomUUID();
  const profileId = randomUUID();
  const email = `qa-${runId}-${label}@example.test`;
  const password = `PcgQa-${randomBytes(24).toString("base64url")}-9!`;
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const passwordHash = await hash(password, 10);
  await d1(
    'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
    [userId, `PCG QA ${label}`, email, 1, nowMs, nowMs],
  );
  await d1(
    "INSERT INTO account(id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES(?,?,'credential',?,?,?,?)",
    [randomUUID(), userId, userId, passwordHash, nowMs, nowMs],
  );
  await d1(
    "INSERT INTO staff_profile(id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password) VALUES(?,?,?,?,'active',?,?,0)",
    [profileId, userId, `PCG QA ${label}`, email, now, now],
  );
  if (roleCode) {
    const roleRows = await d1("SELECT id FROM role WHERE code=? AND is_active=1", [roleCode]);
    if (roleRows.length !== 1) throw new Error(`Missing active role: ${roleCode}`);
    const assignedBy = bootstrapAdmin ? profileId : assignerProfileId;
    await d1(
      "INSERT INTO staff_role_assignment(id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at) VALUES(?,?,?,?,?,?,?)",
      [randomUUID(), profileId, roleRows[0].id, targetBranchId, assignedBy, new Date(nowMs - 3600000).toISOString(), now],
    );
  }
  return { userId, profileId, email, password };
}

let lastSignInAttemptAt = 0;
// Better Auth allows 10 /sign-in/email attempts per rolling 60 seconds.
// A 6.5-second start interval leaves a small safety margin under that limit.
async function waitForSignInRateLimitSlot() {
  // This isolated rehearsal uses synthetic accounts from one local Worker IP.
  // Pace every positive and negative attempt without weakening production policy.
  if (lastSignInAttemptAt > 0) {
    const remaining = 6_500 - (Date.now() - lastSignInAttemptAt);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }
  lastSignInAttemptAt = Date.now();
}

async function signIn(identity, label, rememberMe = true) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await waitForSignInRateLimitSlot();
    console.log("AUTH_SIGNIN_ATTEMPT", label, new Date().toISOString(), attempt + 1);
    const response = await fetchWithTimeout(workerUrl + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: identity.email, password: identity.password, rememberMe }),
    });
    const bodyText = await response.text();
    if (response.status === 429 && attempt < 2) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.max(65_000, retryAfter * 1000)
        : 65_000;
      console.warn("AUTH_SIGNIN_RATE_LIMITED", label, "retry_ms=" + backoff);
      await new Promise((resolve) => setTimeout(resolve, backoff));
      lastSignInAttemptAt = 0;
      continue;
    }
    if (!response.ok) {
      throw new Error(label + " Better Auth sign-in failed (" + response.status + "): " + bodyText.slice(0, 500));
    }
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") || ""];
    const cookie = setCookies.map((value) => value.split(";", 1)[0]).filter(Boolean).join("; ");
    if (!cookie) throw new Error(label + " sign-in did not return a session cookie");
    return cookie;
  }
  throw new Error(label + " Better Auth sign-in exceeded the retry limit");
}

async function api(cookie, path, method = "GET", body = undefined, idempotencyKey = undefined, selectedBranchId = branchId) {
  const verb = String(method).toUpperCase();
  const safePath = path.replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
    ":id",
  );
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchWithTimeout(`${workerUrl}${path}`, {
        method: verb,
        headers: {
          origin,
          cookie,
          ...(selectedBranchId ? { "x-branch-id": selectedBranchId } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      // Only retry read-only requests. Never replay a mutation whose outcome may
      // be unknown after a transport failure.
      const retryableTransportFailure = verb === "GET" &&
        error instanceof Error &&
        ["TypeError", "TimeoutError", "AbortError"].includes(error.name);
      if (!retryableTransportFailure || attempt === 2) throw error;
      const delayMs = 300 * (attempt + 1);
      console.warn("ACCEPTANCE_TRANSIENT_GET_RETRY", safePath, "attempt=" + (attempt + 1), "delay_ms=" + delayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }
    const text = await response.text();
    let payload;
    try { payload = text ? JSON.parse(text) : {}; } catch { payload = { raw: text }; }
    const transientD1ReadFailure = verb === "GET" &&
      response.status === 500 &&
      /D1_ERROR[\s\S]{0,240}Network connection lost|Network connection lost[\s\S]{0,240}D1_ERROR/i.test(text);
    if (transientD1ReadFailure && attempt < 2) {
      const delayMs = 300 * (attempt + 1);
      console.warn("ACCEPTANCE_TRANSIENT_D1_READ_RETRY", safePath, "attempt=" + (attempt + 1), "delay_ms=" + delayMs);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      continue;
    }
    return { status: response.status, payload };
  }
  throw new Error("Read-only acceptance request exceeded its retry limit.");
}

const now = new Date();
const nowIso = now.toISOString();
const startsAt = new Date(now.getTime() - 5 * 60_000).toISOString();
const endsAt = new Date(now.getTime() + 2 * 60 * 60_000).toISOString();
const today = nowIso.slice(0, 10);
const churchId = randomUUID();
const branchId = randomUUID();
const otherBranchId = randomUUID();
const eventId = randomUUID();

await d1(
  "INSERT INTO church(id,name,timezone,is_configured_instance,created_at,updated_at) VALUES(?,?,'Africa/Accra',1,?,?)",
  [churchId, "PCG Automated Acceptance Church", nowIso, nowIso],
);
await d1(
  "INSERT INTO branch(id,church_id,name,timezone,is_active,created_at,updated_at) VALUES(?,?,?,'Africa/Accra',1,?,?)",
  [branchId, churchId, "Automated Acceptance Branch", nowIso, nowIso],
);
await d1(
  "INSERT INTO branch(id,church_id,name,timezone,is_active,created_at,updated_at) VALUES(?,?,?,'Africa/Accra',1,?,?)",
  [otherBranchId, churchId, "Automated Acceptance Isolation Branch", nowIso, nowIso],
);

const admin = await insertUser("admin_pastor", "admin", null, true);
// These bootstrap-slot resets exist only in this disposable D1 fixture. They
// create a second synthetic reviewer and a second-branch administrator so the
// two-person-control and cross-branch tests exercise real database triggers.
await d1("UPDATE staff_admin_bootstrap_state SET remaining_slots=1 WHERE id=1");
const secondAdmin = await insertUser("admin_pastor", "second-admin", null, true);
await d1("UPDATE staff_admin_bootstrap_state SET remaining_slots=1 WHERE id=1");
const otherBranchAdmin = await insertUser("admin_pastor", "other-branch-admin", null, true, otherBranchId);
const worker = await insertUser("field_worker", "worker", admin.profileId);
if (process.env.PCG_BROWSER_CREDENTIALS_PATH) {
  writeFileSync(
    process.env.PCG_BROWSER_CREDENTIALS_PATH,
    JSON.stringify({ email: admin.email, password: admin.password, userId: admin.userId,
      secondStaff: { email: worker.email, password: worker.password, userId: worker.userId } }),
    { mode: 0o600 },
  );
}
const elevationTarget = await insertUser("field_worker", "elevation-target", admin.profileId);
const otherBranchWorker = await insertUser("field_worker", "other-branch-worker", otherBranchAdmin.profileId, false, otherBranchId);
const reviewer = await insertUser("coordinator", "reviewer", admin.profileId);
const unassigned = await insertUser("field_worker", "unassigned", admin.profileId);
const teamLeader = await insertUser("team_leader", "team-leader", admin.profileId);
const followupVolunteer = await insertUser("follow_up_volunteer", "followup-volunteer", admin.profileId);
const prayerIntercessor = await insertUser("prayer_intercessor", "prayer-intercessor", admin.profileId);
const firstLoginUser = await insertUser("field_worker", "first-login", admin.profileId);
await d1(
  "UPDATE staff_profile SET must_change_password=1, password_setup_expires_at=? WHERE id=?",
  [new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), firstLoginUser.profileId],
);
const resetTarget = await insertUser("field_worker", "reset-target", admin.profileId);
const teamId = randomUUID();
const outsideTeamId = randomUUID();
await d1(
  "INSERT INTO team(id,branch_id,name,description,is_active,created_at,updated_at) VALUES(?,?,?,NULL,1,?,?)",
  [teamId, branchId, "QA Follow-up Team", nowIso, nowIso],
);
await d1(
  "INSERT INTO team(id,branch_id,name,description,is_active,created_at,updated_at) VALUES(?,?,?,NULL,1,?,?)",
  [outsideTeamId, branchId, "QA Outside Team", nowIso, nowIso],
);
await d1(
  "INSERT INTO staff_team_membership(id,staff_profile_id,team_id,branch_id,membership_role,starts_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
  [randomUUID(), teamLeader.profileId, teamId, branchId, "leader", nowIso, admin.profileId, nowIso],
);
await d1(
  "INSERT INTO staff_team_membership(id,staff_profile_id,team_id,branch_id,membership_role,starts_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)",
  [randomUUID(), followupVolunteer.profileId, teamId, branchId, "member", nowIso, admin.profileId, nowIso],
);
console.log("SYNTHETIC_IDENTITIES_SEEDED");

const unauthenticated = await fetchWithTimeout(`${workerUrl}/api/v1/me`);
if (unauthenticated.status !== 401) throw new Error(`Unauthenticated /api/v1/me expected 401, got ${unauthenticated.status}`);

let adminCookie = await signIn(admin, "Admin/Pastor", true);
const secondAdminCookie = await signIn(secondAdmin, "Second Admin/Pastor");
const elevationTargetCookie = await signIn(elevationTarget, "Admin/Pastor elevation target");
const otherBranchAdminCookie = await signIn(otherBranchAdmin, "Other-branch Admin/Pastor");
const otherBranchWorkerCookie = await signIn(otherBranchWorker, "Other-branch Field Worker");
let workerCookie = await signIn(worker, "Field Worker");
const reviewerCookie = await signIn(reviewer, "Coordinator");
const unassignedCookie = await signIn(unassigned, "Unassigned Field Worker");
const teamLeaderCookie = await signIn(teamLeader, "Team Leader");
const followupVolunteerCookie = await signIn(followupVolunteer, "Follow-up Volunteer");
const prayerIntercessorCookie = await signIn(prayerIntercessor, "Prayer Intercessor");
console.log("BETTER_AUTH_SESSIONS_CREATED");
 
// PCG Chat authenticated multi-user acceptance. These identities and D1 rows
// exist only in the disposable local acceptance database created by this job.
const chatDirectCreate = await api(adminCookie, "/api/v1/chat/conversations/direct", "POST", {
  target_profile_id: worker.profileId,
});
if (![200, 201].includes(chatDirectCreate.status) || !chatDirectCreate.payload?.data?.id) {
  throw new Error("Admin/Pastor could not create a direct PCG Chat conversation: " +
    chatDirectCreate.status + " " + JSON.stringify(chatDirectCreate.payload?.error?.code));
}
const chatDirectId = chatDirectCreate.payload.data.id;
const chatDirectRetry = await api(adminCookie, "/api/v1/chat/conversations/direct", "POST", {
  target_profile_id: worker.profileId,
});
if (chatDirectRetry.status !== 200 || chatDirectRetry.payload?.data?.id !== chatDirectId) {
  throw new Error("Repeated direct-conversation creation did not return the canonical conversation.");
}
const chatWorkerList = await api(workerCookie, "/api/v1/chat/conversations");
if (chatWorkerList.status !== 200 ||
    !chatWorkerList.payload?.data?.some((item) => item.id === chatDirectId)) {
  throw new Error("The direct conversation was not visible to its active second member.");
}
const chatIdempotencyKey = "pcg-chat-acceptance-" + runId + "-message-001";
const chatSend = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages", "POST",
  { body: "Synthetic PCG Chat acceptance message." }, chatIdempotencyKey);
if (chatSend.status !== 201 || !chatSend.payload?.data?.id) {
  throw new Error("The first direct chat message was not persisted: " +
    chatSend.status + " " + JSON.stringify(chatSend.payload?.error?.code));
}
const chatMessageId = chatSend.payload.data.id;
const chatRetry = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages", "POST",
  { body: "Synthetic PCG Chat acceptance message." }, chatIdempotencyKey);
if (chatRetry.status !== 200 || chatRetry.payload?.data?.id !== chatMessageId) {
  throw new Error("Message idempotency retry created a duplicate or returned a different message.");
}
// Message identity is verified by the canonical idempotent response and by the
// second member's history read. Chat bodies are deliberately not stored in D1.
const chatHistory = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (chatHistory.status !== 200 ||
    !chatHistory.payload?.data?.some((item) => item.id === chatMessageId &&
      item.body === "Synthetic PCG Chat acceptance message.")) {
  throw new Error("The second member could not read the persisted direct chat message.");
}
const chatRead = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/read", "POST", {
    message_id: chatMessageId,
  });
if (chatRead.status !== 200 || Number(chatRead.payload?.data?.updated_receipts) !== 1) {
  throw new Error("The second member could not persist a KV-backed read-through receipt.");
}

// Exercise the new message interactions across two independent staff sessions.
const chatReactionPath = "/api/v1/chat/conversations/" + chatDirectId +
  "/messages/" + chatMessageId + "/reaction";
const chatReactionSet = await api(workerCookie, chatReactionPath, "POST", { emoji: "🙏" });
if (chatReactionSet.status !== 200 ||
    !chatReactionSet.payload?.data?.some((item) => item.profile_id === worker.profileId && item.emoji === "🙏")) {
  throw new Error("The second member could not add a message reaction.");
}
const chatReactionVisible = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (!chatReactionVisible.payload?.data?.some((item) => item.id === chatMessageId &&
    item.reactions?.some((reaction) => reaction.profile_id === worker.profileId && reaction.emoji === "🙏"))) {
  throw new Error("Message reactions were not visible to the other conversation member.");
}
const chatReactionToggleOff = await api(workerCookie, chatReactionPath, "POST", { emoji: "🙏" });
if (chatReactionToggleOff.status !== 200 ||
    chatReactionToggleOff.payload?.data?.some((item) => item.profile_id === worker.profileId)) {
  throw new Error("Selecting the same reaction did not remove the member's reaction.");
}

const chatSave = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages/" + chatMessageId + "/save", "POST");
const chatSavedList = await api(workerCookie, "/api/v1/chat/conversations/" + chatDirectId + "/saved");
const chatOtherSavedList = await api(adminCookie, "/api/v1/chat/conversations/" + chatDirectId + "/saved");
if (chatSave.status !== 200 ||
    !chatSavedList.payload?.data?.some((item) => item.message_id === chatMessageId) ||
    chatOtherSavedList.status !== 200 || chatOtherSavedList.payload?.data?.some((item) => item.message_id === chatMessageId)) {
  throw new Error("Personal saved messages were not persisted privately to the saving staff member.");
}

const chatDirectPin = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/pins", "POST", { message_id: chatMessageId });
const chatDirectPinsVisible = await api(adminCookie, "/api/v1/chat/conversations/" + chatDirectId + "/pins");
if (chatDirectPin.status !== 200 ||
    !chatDirectPinsVisible.payload?.data?.some((item) => item.message_id === chatMessageId)) {
  throw new Error("A direct-conversation pin was not visible to both participants.");
}
const chatDirectUnpin = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/pins/" + chatMessageId, "DELETE");
if (chatDirectUnpin.status !== 200 ||
    chatDirectUnpin.payload?.data?.some((item) => item.message_id === chatMessageId)) {
  throw new Error("A direct-conversation pin could not be removed.");
}

const chatReplySend = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages", "POST", {
    body: "Synthetic PCG Chat threaded reply.",
    reply_to_message_id: chatMessageId,
  }, "pcg-chat-acceptance-" + runId + "-reply-001");
if (chatReplySend.status !== 201 ||
    chatReplySend.payload?.data?.reply_to_message_id !== chatMessageId) {
  throw new Error("A reply did not retain its original message reference.");
}
const chatReplyReaction = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages/" +
    chatReplySend.payload.data.id + "/reaction", "POST", { emoji: "✅" });
if (chatReplyReaction.status !== 200 || chatReplyReaction.payload?.data?.length !== 1 ||
    chatReplyReaction.payload.data[0]?.message_id !== chatReplySend.payload.data.id) {
  throw new Error("A reaction update returned reactions belonging to a different message.");
}
const chatReplyVisible = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (!chatReplyVisible.payload?.data?.some((item) => item.id === chatReplySend.payload.data.id &&
    item.reply_to_message_id === chatMessageId)) {
  throw new Error("The other member could not read the threaded reply relationship.");
}

const chatEdited = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages/" + chatMessageId,
  "PATCH", { body: "Synthetic PCG Chat edited acceptance message." });
if (chatEdited.status !== 200 || !chatEdited.payload?.data?.edited_at ||
    chatEdited.payload?.data?.body !== "Synthetic PCG Chat edited acceptance message.") {
  throw new Error("The message author could not edit their own message.");
}
const chatOtherMemberEditVisible = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (!chatOtherMemberEditVisible.payload?.data?.some((item) => item.id === chatMessageId &&
    item.body === "Synthetic PCG Chat edited acceptance message." && item.edited_at)) {
  throw new Error("The other member could not see the canonical edited message.");
}
const chatForeignEditDenied = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages/" + chatMessageId,
  "PATCH", { body: "A non-author must not edit this message." });
if (chatForeignEditDenied.status !== 403) {
  throw new Error("A non-author was not rejected when attempting to edit another staff member's message.");
}
// The read endpoint persists the member's receipt in CHAT_DATA KV; no D1
// chat tables are queried by this acceptance harness.
const chatNonMemberHistory = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (chatNonMemberHistory.status !== 404) {
  throw new Error("A same-branch non-member could read a private direct conversation.");
}
const chatCrossBranchHistory = await api(otherBranchWorkerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages", "GET", undefined, undefined, otherBranchId);
if (chatCrossBranchHistory.status !== 404) {
  throw new Error("A staff member in another branch could read a private direct conversation.");
}

const chatGroupCreate = await api(adminCookie, "/api/v1/chat/conversations/group", "POST", {
  title: "Synthetic Chat Membership Acceptance",
  member_profile_ids: [worker.profileId],
  history_policy: "from_joined_at",
});
if (chatGroupCreate.status !== 201 || !chatGroupCreate.payload?.data?.id) {
  throw new Error("Admin/Pastor could not create a staff group conversation: " +
    chatGroupCreate.status + " " + JSON.stringify(chatGroupCreate.payload?.error?.code));
}
const chatGroupId = chatGroupCreate.payload.data.id;
const chatGroupVisible = await api(workerCookie, "/api/v1/chat/conversations");
if (!chatGroupVisible.payload?.data?.some((item) => item.id === chatGroupId)) {
  throw new Error("The newly added group member could not see the group conversation.");
}

const chatForward = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/forward", "POST", {
    source_conversation_id: chatDirectId,
    source_message_id: chatMessageId,
  }, "pcg-chat-acceptance-" + runId + "-forward-001");
if (chatForward.status !== 201 || !chatForward.payload?.data?.id) {
  throw new Error("A member could not forward a message into another permitted conversation.");
}
const chatGroupHistory = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages");
if (!chatGroupHistory.payload?.data?.some((item) => item.id === chatForward.payload.data.id &&
    item.body.startsWith("↪ Forwarded message\n"))) {
  throw new Error("The forwarded message was not delivered with its forwarded marker.");
}
const chatMemberPinDenied = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/pins", "POST", {
    message_id: chatForward.payload.data.id,
  });
if (chatMemberPinDenied.status !== 403) {
  throw new Error("A regular group member unexpectedly gained permission to pin a message.");
}
const chatGroupPin = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/pins", "POST", {
    message_id: chatForward.payload.data.id,
  });
if (chatGroupPin.status !== 200 ||
    !chatGroupPin.payload?.data?.some((item) => item.message_id === chatForward.payload.data.id)) {
  throw new Error("The group owner could not pin a message.");
}

// A late-added staff member gets the conversation itself, but never the
// messages that existed before their membership began.
const chatLateMemberAdd = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/members", "POST", {
    staff_profile_id: unassigned.profileId,
  });
if (chatLateMemberAdd.status !== 200) {
  throw new Error("Could not add the new staff member to the existing group conversation.");
}
const chatLateMemberBeforeNewMessage = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages");
if (chatLateMemberBeforeNewMessage.status !== 200 ||
    chatLateMemberBeforeNewMessage.payload?.data?.some((item) => item.id === chatForward.payload.data.id)) {
  throw new Error("A newly added staff member could read a message sent before joining the conversation.");
}
const chatLateMemberPins = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/pins");
if (chatLateMemberPins.status !== 200 ||
    chatLateMemberPins.payload?.data?.some((item) => item.message_id === chatForward.payload.data.id)) {
  throw new Error("A newly added staff member could see a pin for a message sent before joining.");
}
const chatLateMemberReaction = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages/" +
    chatForward.payload.data.id + "/reaction", "POST", { emoji: "🙏" });
if (chatLateMemberReaction.status !== 404) {
  throw new Error("A newly added staff member could react to a message sent before joining.");
}
const chatLateMemberSave = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages/" +
    chatForward.payload.data.id + "/save", "POST");
if (chatLateMemberSave.status !== 404) {
  throw new Error("A newly added staff member could save a message sent before joining.");
}
const chatLateMemberReply = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages", "POST", {
    body: "This reply must not target a pre-membership message.",
    reply_to_message_id: chatForward.payload.data.id,
  }, "pcg-chat-acceptance-" + runId + "-late-reply-001");
if (chatLateMemberReply.status !== 404) {
  throw new Error("A newly added staff member could reply to a message sent before joining.");
}
const chatAfterJoinMessage = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages", "POST", {
    body: "Synthetic PCG Chat message after the new staff member joined.",
  }, "pcg-chat-acceptance-" + runId + "-after-join-001");
if (chatAfterJoinMessage.status !== 201) {
  throw new Error("The existing group could not send a message after adding a staff member.");
}
const chatLateMemberAfterNewMessage = await api(unassignedCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages");
if (chatLateMemberAfterNewMessage.status !== 200 ||
    !chatLateMemberAfterNewMessage.payload?.data?.some((item) => item.id === chatAfterJoinMessage.payload?.data?.id) ||
    chatLateMemberAfterNewMessage.payload?.data?.some((item) => item.id === chatForward.payload.data.id)) {
  throw new Error("A newly added staff member did not receive only post-join conversation messages.");
}
const chatLateMemberConversations = await api(unassignedCookie, "/api/v1/chat/conversations");
const lateMemberGroup = chatLateMemberConversations.payload?.data?.find((item) => item.id === chatGroupId);
if (!lateMemberGroup || Number(lateMemberGroup.unread_count) !== 1) {
  throw new Error("Pre-join messages were included in a newly added staff member's unread count.");
}

const chatReactionBeforeDelete = await api(workerCookie, chatReactionPath, "POST", { emoji: "👏" });
const chatPinBeforeDelete = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/pins", "POST", { message_id: chatMessageId });
if (chatReactionBeforeDelete.status !== 200 ||
    !chatReactionBeforeDelete.payload?.data?.some((item) => item.profile_id === worker.profileId) ||
    chatPinBeforeDelete.status !== 200 ||
    !chatPinBeforeDelete.payload?.data?.some((item) => item.message_id === chatMessageId)) {
  throw new Error("Could not re-establish reaction and pin fixtures before testing message deletion cleanup.");
}
const chatDelete = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages/" + chatMessageId, "DELETE");
const chatDeleteVisible = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
const chatPinsAfterDelete = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/pins");
if (chatDelete.status !== 200 || !chatDelete.payload?.data?.deleted_at ||
    chatDelete.payload?.data?.body !== "" ||
    !chatDeleteVisible.payload?.data?.some((item) => item.id === chatMessageId && item.deleted_at && item.body === "" && (item.reactions ?? []).length === 0) ||
    chatPinsAfterDelete.payload?.data?.some((item) => item.message_id === chatMessageId)) {
  throw new Error("Message deletion did not redact the body for both members and remove its pin.");
}
const chatMemberRemove = await api(adminCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/members/" + worker.profileId, "DELETE");
if (chatMemberRemove.status !== 200) {
  throw new Error("The group owner could not revoke the member's access: " +
    chatMemberRemove.status + " " + JSON.stringify(chatMemberRemove.payload?.error?.code));
}
const chatRevokedHistory = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatGroupId + "/messages");
if (chatRevokedHistory.status !== 404) {
  throw new Error("A removed group member retained message-history access.");
}
const chatRevokedList = await api(workerCookie, "/api/v1/chat/conversations");
if (chatRevokedList.status !== 200 ||
    chatRevokedList.payload?.data?.some((item) => item.id === chatGroupId)) {
  throw new Error("A removed group member retained conversation-list visibility.");
}

// Removing the capability while retaining an active role/session is a 403
// authorization denial. This is distinct from revoking the user's final role,
// which intentionally deletes all Better Auth sessions (and must return 401).
const workerChatGrant = await d1(
  "SELECT rc.role_id, rc.capability_id, rc.scope_mode, rc.created_at " +
    "FROM role_capability rc JOIN role r ON r.id=rc.role_id " +
    "JOIN capability cap ON cap.id=rc.capability_id " +
    "WHERE r.code='field_worker' AND cap.code='chat.use' AND rc.scope_mode='branch'",
);
if (workerChatGrant.length !== 1) {
  throw new Error("The synthetic field-worker chat.use grant was not uniquely resolved.");
}
const workerChatGrantRow = workerChatGrant[0];
await d1("DELETE FROM role_capability WHERE role_id=? AND capability_id=? AND scope_mode=?",
  [workerChatGrantRow.role_id, workerChatGrantRow.capability_id, workerChatGrantRow.scope_mode]);
const chatCapabilityRevokedList = await api(workerCookie, "/api/v1/chat/conversations");
if (chatCapabilityRevokedList.status !== 403) {
  throw new Error("Conversation metadata remained visible after chat.use capability revocation: " +
    chatCapabilityRevokedList.status + " " + JSON.stringify(chatCapabilityRevokedList.payload?.error?.code));
}
const chatCapabilityRevokedHistory = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (chatCapabilityRevokedHistory.status !== 403) {
  throw new Error("Message history remained accessible after chat.use capability revocation: " +
    chatCapabilityRevokedHistory.status + " " + JSON.stringify(chatCapabilityRevokedHistory.payload?.error?.code));
}
await d1("INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at) VALUES (?, ?, ?, ?)",
  [workerChatGrantRow.role_id, workerChatGrantRow.capability_id, workerChatGrantRow.scope_mode, workerChatGrantRow.created_at]);
const restoredWorkerChatGrant = await d1(
  "SELECT COUNT(*) AS count FROM role_capability WHERE role_id=? AND capability_id=? AND scope_mode=?",
  [workerChatGrantRow.role_id, workerChatGrantRow.capability_id, workerChatGrantRow.scope_mode],
);
if (Number(restoredWorkerChatGrant[0]?.count) !== 1) {
  throw new Error("The synthetic field-worker chat.use capability grant was not restored.");
}

// The final-role revocation trigger is intentionally stronger: it invalidates
// every existing session immediately, so the former cookie must return 401.
const chatRoleRevokedAt = new Date().toISOString();
await d1("UPDATE staff_role_assignment SET revoked_at=? WHERE staff_profile_id=? AND branch_id=? AND revoked_at IS NULL",
  [chatRoleRevokedAt, worker.profileId, branchId]);
const revokedWorkerSessions = await d1("SELECT COUNT(*) AS count FROM session WHERE userId=?", [worker.userId]);
if (Number(revokedWorkerSessions[0]?.count) !== 0) {
  throw new Error("Revoking the final active role assignment did not delete the staff member's Better Auth sessions.");
}
const chatFinalRoleRevokedList = await api(workerCookie, "/api/v1/chat/conversations");
if (chatFinalRoleRevokedList.status !== 401) {
  throw new Error("A session remained usable after the member's final active role assignment was revoked: " +
    chatFinalRoleRevokedList.status + " " + JSON.stringify(chatFinalRoleRevokedList.payload?.error?.code));
}
const chatFinalRoleRevokedHistory = await api(workerCookie,
  "/api/v1/chat/conversations/" + chatDirectId + "/messages");
if (chatFinalRoleRevokedHistory.status !== 401) {
  throw new Error("Message history remained accessible after final-role session revocation: " +
    chatFinalRoleRevokedHistory.status + " " + JSON.stringify(chatFinalRoleRevokedHistory.payload?.error?.code));
}
await d1("UPDATE staff_role_assignment SET revoked_at=NULL WHERE staff_profile_id=? AND branch_id=? AND revoked_at=?",
  [worker.profileId, branchId, chatRoleRevokedAt]);
// Reassignment must not revive the old session; a fresh authenticated sign-in is required.
workerCookie = await signIn(worker, "Field Worker after role reinstatement");
console.log("PCG_CHAT_AUTHENTICATED_MULTI_USER_ACCEPTANCE_PASSED");


const staffAccountEmail = "pcg-account-create-" + runId + "@example.test";
const staffAccountReason = "Authenticated acceptance verifies valid staff account provisioning.";
const staffAccountCreate = await api(adminCookie, "/api/v1/staff/accounts", "POST", {
  branch_id: branchId,
  full_name: "PCG QA Provisioned Worker",
  email: staffAccountEmail,
  role_code: "field_worker",
  reason: staffAccountReason,
});
if (staffAccountCreate.status !== 201 ||
    staffAccountCreate.payload?.data?.account_created !== true ||
    staffAccountCreate.payload?.data?.email !== staffAccountEmail ||
    staffAccountCreate.payload?.data?.email_sent !== false ||
    staffAccountCreate.payload?.data?.manual_handoff_required !== true ||
    typeof staffAccountCreate.payload?.data?.temporary_password !== "string" ||
    staffAccountCreate.payload.data.temporary_password.length < 12) {
  throw new Error("Valid staff account provisioning did not return the expected private credential handoff contract: " +
    staffAccountCreate.status + " " + JSON.stringify({
      code: staffAccountCreate.payload?.error?.code,
      account_created: staffAccountCreate.payload?.data?.account_created,
      email_sent: staffAccountCreate.payload?.data?.email_sent,
      manual_handoff_required: staffAccountCreate.payload?.data?.manual_handoff_required,
    }));
}
const provisionedStaff = await d1(
  "SELECT " +
    "(SELECT COUNT(*) FROM staff_profile WHERE email=? AND account_status='active' AND must_change_password=1) AS active_profile, " +
    "(SELECT COUNT(*) FROM [user] WHERE email=?) AS auth_user, " +
    "(SELECT COUNT(*) FROM staff_access_audit WHERE action='account_created' AND reason=?) AS creation_audit",
  [staffAccountEmail, staffAccountEmail, staffAccountReason],
);
if (Number(provisionedStaff[0]?.active_profile) !== 1 ||
    Number(provisionedStaff[0]?.auth_user) !== 1 ||
    Number(provisionedStaff[0]?.creation_audit) !== 1) {
  throw new Error("Staff account provisioning did not create the staff profile, Better Auth identity and audit row.");
}
const duplicateStaffAccountCreate = await api(adminCookie, "/api/v1/staff/accounts", "POST", {
  branch_id: branchId,
  full_name: "PCG QA Duplicate Provisioning Attempt",
  email: staffAccountEmail,
  role_code: "field_worker",
  reason: "Acceptance verifies duplicate staff email is safely rejected.",
});
if (duplicateStaffAccountCreate.status !== 409 ||
    duplicateStaffAccountCreate.payload?.error?.code !== "STAFF_EMAIL_ALREADY_IN_USE") {
  throw new Error("Duplicate staff email must return a clear 409 conflict instead of a generic service failure.");
}
const duplicateProvisioningCounts = await d1(
  "SELECT " +
    "(SELECT COUNT(*) FROM staff_profile WHERE email=? AND deleted_at IS NULL) AS profile_count, " +
    "(SELECT COUNT(*) FROM [user] WHERE email=?) AS auth_user_count, " +
    "(SELECT COUNT(*) FROM staff_access_audit WHERE action='account_created' AND reason=?) AS creation_audit_count",
  [staffAccountEmail, staffAccountEmail, staffAccountReason],
);
if (Number(duplicateProvisioningCounts[0]?.profile_count) !== 1 ||
    Number(duplicateProvisioningCounts[0]?.auth_user_count) !== 1 ||
    Number(duplicateProvisioningCounts[0]?.creation_audit_count) !== 1) {
  throw new Error("Duplicate staff email handling created an extra identity, profile, or audit record.");
}
const invalidStaffEmail = "pcg-invalid-email-" + runId + "@example.test" + "\\";
const invalidStaffAccount = await api(adminCookie, "/api/v1/staff/accounts", "POST", {
  branch_id: branchId,
  full_name: "PCG QA Invalid Email",
  email: invalidStaffEmail,
  role_code: "field_worker",
  reason: "Authenticated acceptance rejects invalid trailing email characters.",
});
if (invalidStaffAccount.status !== 400 ||
    invalidStaffAccount.payload?.error?.code !== "INVALID_STAFF_ACCOUNT_DETAILS") {
  throw new Error("Staff account creation did not reject an email address with a trailing backslash.");
}
const rejectedStaffIdentity = await d1(
  "SELECT COUNT(*) AS count FROM [user] WHERE email=?",
  [invalidStaffEmail],
);
if (Number(rejectedStaffIdentity[0]?.count) !== 0) {
  throw new Error("Rejected staff email unexpectedly created an authentication identity.");
}
console.log("STAFF_ACCOUNT_EMAIL_VALIDATION_AND_PROVISIONING_PASSED");

const provisionedStaffCookie = await signIn(
  { email: staffAccountEmail, password: staffAccountCreate.payload.data.temporary_password },
  "Newly provisioned temporary staff credential",
);const provisionedStaffProfile = (await d1(
  "SELECT id FROM staff_profile WHERE email=? AND account_status='active' LIMIT 1",
  [staffAccountEmail],
))[0];
if (!provisionedStaffProfile?.id) throw new Error("Provisioned staff profile could not be located for first-login placement checks.");
const earlyManualTeamPlacement = await api(
  adminCookie,
  "/api/v1/teams/" + teamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: provisionedStaffProfile.id, membership_role: "member" },
);
const earlyManualMembershipCount = (await d1(
  "SELECT COUNT(*) AS count FROM staff_team_membership WHERE staff_profile_id=? AND revoked_at IS NULL AND (ends_at IS NULL OR ends_at>?)",
  [provisionedStaffProfile.id, new Date().toISOString()],
))[0];
if (earlyManualTeamPlacement.status !== 409 ||
    earlyManualTeamPlacement.payload?.error?.code !== "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT" ||
    Number(earlyManualMembershipCount?.count) !== 0) {
  throw new Error("Managers must not place staff in a team before the first-login password change has been completed.");
}
const placementBeforePasswordChange = await api(provisionedStaffCookie, "/api/v1/team-placement", "GET", undefined, undefined, null);
if (placementBeforePasswordChange.status !== 403 ||
    placementBeforePasswordChange.payload?.error?.code !== "FIRST_LOGIN_PASSWORD_CHANGE_REQUIRED") {
  throw new Error("A staff member must not access team placement before replacing the temporary password.");
}
// First-login sessions deliberately have no active branch context until the
// temporary password is changed. Do not send x-branch-id on this session read.
const provisionedStaffSessionResponse = await fetchWithTimeout(workerUrl + "/api/v1/me", {
  headers: { origin, cookie: provisionedStaffCookie },
});
const provisionedStaffSessionText = await provisionedStaffSessionResponse.text();
let provisionedStaffSessionPayload;
try {
  provisionedStaffSessionPayload = provisionedStaffSessionText
    ? JSON.parse(provisionedStaffSessionText)
    : {};
} catch {
  provisionedStaffSessionPayload = { raw: provisionedStaffSessionText };
}
if (provisionedStaffSessionResponse.status !== 200 ||
    provisionedStaffSessionPayload?.data?.must_change_password !== true ||
    provisionedStaffSessionPayload?.data?.branches?.length !== 0) {
  throw new Error("The temporary password returned by staff account creation did not establish a branch-neutral forced-change session: " +
    provisionedStaffSessionResponse.status + " " + JSON.stringify(provisionedStaffSessionPayload?.error?.code ?? null));
}
const provisionedReplacementPassword = "PcgQa-Provisioned-" + randomBytes(18).toString("base64url") + "-9!aA";
const provisionedPasswordChange = await api(provisionedStaffCookie, "/api/v1/auth/password/change", "POST", {
  password: provisionedReplacementPassword,
});
if (provisionedPasswordChange.status !== 200 ||
    provisionedPasswordChange.payload?.data?.password_changed !== true ||
    provisionedPasswordChange.payload?.data?.must_change_password !== false) {
  throw new Error("The newly provisioned staff account could not complete its forced password change.");
}
const placementState = await api(provisionedStaffCookie, "/api/v1/team-placement");
if (placementState.status !== 200 ||
    placementState.payload?.data?.status !== "required" ||
    !(placementState.payload?.data?.teams ?? []).some((team) => team.id === teamId)) {
  throw new Error("First-login team placement was not required and limited to active teams in the staff member's branch.");
}
const placementSubmission = await api(provisionedStaffCookie, "/api/v1/team-placement", "POST", {
  team_id: teamId,
  reason: "I am requesting placement in this ministry team for follow-up service.",
});
if (placementSubmission.status !== 201 || placementSubmission.payload?.data?.status !== "requested") {
  throw new Error("The newly activated staff member could not submit a team placement request: " +
    placementSubmission.status + " " + JSON.stringify(placementSubmission.payload));
}
const lowPrivilegePlacementQueue = await api(workerCookie, "/api/v1/team-placement-requests?branch_id=" + branchId);
const coordinatorPlacementQueue = await api(reviewerCookie, "/api/v1/team-placement-requests?branch_id=" + branchId);
const teamLeaderPlacementQueue = await api(teamLeaderCookie, "/api/v1/team-placement-requests?branch_id=" + branchId);
const fieldWorkerTeams = await api(workerCookie, "/api/v1/teams?branch_id=" + branchId);
const coordinatorTeams = await api(reviewerCookie, "/api/v1/teams?branch_id=" + branchId);
const teamLeaderTeams = await api(teamLeaderCookie, "/api/v1/teams?branch_id=" + branchId);
const coordinatorVisibleTeamIds = (coordinatorTeams.payload?.data?.teams ?? []).map((team) => team.id);
const leaderVisibleTeamIds = (teamLeaderTeams.payload?.data?.teams ?? []).map((team) => team.id);
if (lowPrivilegePlacementQueue.status !== 403 ||
    coordinatorPlacementQueue.status !== 403 ||
    teamLeaderPlacementQueue.status !== 403 ||
    fieldWorkerTeams.status !== 403 ||
    coordinatorTeams.status !== 200 ||
    !coordinatorVisibleTeamIds.includes(teamId) ||
    !coordinatorVisibleTeamIds.includes(outsideTeamId) ||
    teamLeaderTeams.status !== 200 ||
    !leaderVisibleTeamIds.includes(teamId) ||
    leaderVisibleTeamIds.includes(outsideTeamId)) {
  throw new Error("Role and team-scope access was not enforced: Field Workers cannot read team data, Coordinators read branch scope but cannot manage, and Team Leaders read only their own teams.");
}
const managerPlacementQueue = await api(adminCookie, "/api/v1/team-placement-requests?branch_id=" + branchId);
if (managerPlacementQueue.status !== 200 ||
    !(managerPlacementQueue.payload?.data?.requests ?? []).some((item) => item.id === placementSubmission.payload?.data?.id)) {
  throw new Error("An authorised team manager could not review the pending placement request.");
}
const crossBranchPlacementQueue = await api(
  adminCookie,
  "/api/v1/team-placement-requests?branch_id=" + otherBranchId,
  "GET",
  undefined,
  undefined,
  otherBranchId,
);
if (crossBranchPlacementQueue.status !== 403) {
  throw new Error("Team placement requests must remain isolated to the manager's authorised branch.");
}
const placementApproval = await api(
  adminCookie,
  "/api/v1/team-placement-requests/" + placementSubmission.payload.data.id + "/approve?branch_id=" + branchId,
  "POST",
  { review_note: "Approved for the requested ministry team." },
);
if (placementApproval.status !== 200 || placementApproval.payload?.data?.status !== "approved") {
  throw new Error("The authorised manager could not approve the team placement: " +
    placementApproval.status + " " + JSON.stringify(placementApproval.payload));
}
const placementPersisted = (await d1(
  "SELECT p.status,p.assigned_team_id,m.membership_role,m.revoked_at,r.code AS role_code " +
  "FROM staff_team_placement_onboarding p " +
  "JOIN staff_team_membership m ON m.id = ? AND m.staff_profile_id = p.staff_profile_id " +
  "JOIN staff_role_assignment a ON a.staff_profile_id = p.staff_profile_id AND a.branch_id = p.branch_id AND a.revoked_at IS NULL " +
  "JOIN role r ON r.id = a.role_id " +
  "WHERE p.id = ?",
  [placementApproval.payload.data.membership_id, placementSubmission.payload.data.id],
))[0];
const placementAudit = await d1(
  "SELECT action FROM staff_team_placement_audit WHERE request_id=? ORDER BY created_at",
  [placementSubmission.payload.data.id],
);
if (placementPersisted?.status !== "approved" ||
    placementPersisted?.assigned_team_id !== teamId ||
    placementPersisted?.membership_role !== "member" ||
    placementPersisted?.revoked_at !== null ||
    placementPersisted?.role_code !== "field_worker" ||
    !["requested", "approved"].every((action) => placementAudit.some((row) => row.action === action))) {
  throw new Error("Team placement approval did not create an audited member-only affiliation while preserving the staff system role.");
}
await waitForSignInRateLimitSlot();
const provisionedOldPasswordAttempt = await fetchWithTimeout(workerUrl + "/api/auth/sign-in/email", {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ email: staffAccountEmail, password: staffAccountCreate.payload.data.temporary_password, rememberMe: false }),
});
if (provisionedOldPasswordAttempt.status !== 401) {
  throw new Error("The one-time temporary password remained valid after the forced password change: " + provisionedOldPasswordAttempt.status);
}
const provisionedReplacementCookie = await signIn(
  { email: staffAccountEmail, password: provisionedReplacementPassword },
  "Provisioned staff replacement password",
);
const provisionedReplacementSession = await api(provisionedReplacementCookie, "/api/v1/me");
if (provisionedReplacementSession.status !== 200 || provisionedReplacementSession.payload?.ok !== true) {
  throw new Error("The provisioned staff account could not sign in using its replacement password.");
}
console.log("STAFF_ACCOUNT_TEMPORARY_PASSWORD_SIGNIN_AND_FORCED_CHANGE_PASSED");



const flyerStart = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
const flyerEnd = new Date(Date.now() + 25 * 60 * 60_000).toISOString();
const flyerEventCreate = await api(adminCookie, "/api/v1/events", "POST", {
  title: "Synthetic Event Flyer Storage Acceptance",
  description: "Temporary storage integration fixture.",
  starts_at: flyerStart,
  ends_at: flyerEnd,
  timezone: "Africa/Accra",
  location: "Synthetic QA",
});
if (flyerEventCreate.status !== 201 || !flyerEventCreate.payload?.data?.id) {
  throw new Error("Could not create the temporary draft event for flyer-storage acceptance: " + flyerEventCreate.status + " " + JSON.stringify(flyerEventCreate.payload));
}
const flyerEventId = flyerEventCreate.payload.data.id;
const flyerBytes = Buffer.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
const flyerForm = new FormData();
flyerForm.append("file", new Blob([flyerBytes], { type: "image/png" }), "synthetic-acceptance.png");
let flyerUploadPayload;
let flyerDownloadVerified = false;
let flyerSignedUrl;
let flyerRemovePayload;
try {
  const flyerUploadResponse = await fetchWithTimeout(
    `${workerUrl}/api/v1/events/${flyerEventId}/flyer`,
    {
      method: "POST",
      headers: { origin, cookie: adminCookie, "x-branch-id": branchId },
      body: flyerForm,
    },
  );
  const flyerUploadText = await flyerUploadResponse.text();
  try { flyerUploadPayload = flyerUploadText ? JSON.parse(flyerUploadText) : {}; }
  catch { flyerUploadPayload = { raw: flyerUploadText }; }
  if (flyerUploadResponse.status !== 200 || typeof flyerUploadPayload?.data?.signed_url !== "string") {
    throw new Error("Private event flyer upload/signing failed: " + flyerUploadResponse.status + " " + JSON.stringify(flyerUploadPayload));
  }

  const flyerRead = await api(adminCookie, `/api/v1/events/${flyerEventId}/flyer`);
  if (flyerRead.status !== 200 || flyerRead.payload?.data?.object_path !== flyerUploadPayload.data.object_path) {
    throw new Error("Private event flyer metadata readback failed: " + flyerRead.status);
  }
  flyerSignedUrl = flyerRead.payload.data.signed_url;
  const flyerDownload = await fetchWithTimeout(flyerSignedUrl);
  const downloadedFlyerBytes = Buffer.from(await flyerDownload.arrayBuffer());
  flyerDownloadVerified = flyerDownload.ok && downloadedFlyerBytes.equals(flyerBytes);
  if (!flyerDownloadVerified) throw new Error("Signed event flyer URL did not return the uploaded bytes.");
} finally {
  flyerRemovePayload = await api(adminCookie, `/api/v1/events/${flyerEventId}/flyer/remove`, "POST");
  if (flyerRemovePayload.status !== 200) {
    const flyerEventState = await api(adminCookie, `/api/v1/events/${flyerEventId}`);
    throw new Error("Temporary event flyer cleanup failed: HTTP " + flyerRemovePayload.status +
      " response=" + JSON.stringify(flyerRemovePayload.payload) +
      " event=" + JSON.stringify(flyerEventState.payload));
  }
}
const flyerAfterRemoval = await api(adminCookie, `/api/v1/events/${flyerEventId}/flyer`);
const deletedFlyerObject = await fetchWithTimeout(flyerSignedUrl);
if (!flyerDownloadVerified || flyerAfterRemoval.status !== 404 || deletedFlyerObject.ok) {
  throw new Error("Event flyer upload/read/delete lifecycle did not complete cleanly.");
}
console.log("PRIVATE_EVENT_FLYER_STORAGE_LIFECYCLE_PASSED");


const publicFlyerStart = new Date(Date.now() + 48 * 60 * 60_000).toISOString();
const publicFlyerEnd = new Date(Date.now() + 49 * 60 * 60_000).toISOString();
const publicFlyerEventCreate = await api(adminCookie, "/api/v1/events", "POST", {
  title: "Synthetic Public Event Flyer Acceptance",
  description: "Temporary public flyer projection fixture.",
  starts_at: publicFlyerStart,
  ends_at: publicFlyerEnd,
  timezone: "Africa/Accra",
  location: "Synthetic QA",
});
if (publicFlyerEventCreate.status !== 201 || !publicFlyerEventCreate.payload?.data?.id) {
  throw new Error("Could not create the public flyer acceptance event: " +
    publicFlyerEventCreate.status + " " + JSON.stringify(publicFlyerEventCreate.payload));
}
const publicFlyerEventId = publicFlyerEventCreate.payload.data.id;
const publicFlyerBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLx4AAAAASUVORK5CYII=",
  "base64",
);
let publicFlyerWasRemoved = false;
let publicFlyerWasCancelled = false;
let publicFlyerPrimaryError = null;
try {
  const publicFlyerForm = new FormData();
  publicFlyerForm.append(
    "file",
    new Blob([publicFlyerBytes], { type: "image/png" }),
    "public-acceptance.png",
  );
  const uploadResponse = await fetchWithTimeout(
    workerUrl + "/api/v1/events/" + publicFlyerEventId + "/flyer",
    {
      method: "POST",
      headers: { origin, cookie: adminCookie, "x-branch-id": branchId },
      body: publicFlyerForm,
    },
  );
  if (!uploadResponse.ok) {
    throw new Error("Could not upload the synthetic public event flyer: HTTP " + uploadResponse.status);
  }

  const publish = await api(adminCookie, "/api/v1/events/" + publicFlyerEventId + "/publish", "POST", {});
  if (publish.status !== 200) {
    throw new Error("Could not publish the synthetic public event fixture: " +
      publish.status + " " + JSON.stringify(publish.payload));
  }

  const expectedFlyerPath = "/api/v1/public-events/" + publicFlyerEventId + "/flyer";
  const publicListResponse = await fetchWithTimeout(
    workerUrl + "/api/v1/public-content?resource=events&limit=50&offset=0",
    { headers: { origin } },
  );
  const publicListText = await publicListResponse.text();
  let publicListPayload;
  try { publicListPayload = publicListText ? JSON.parse(publicListText) : {}; }
  catch { publicListPayload = { raw: publicListText }; }
  const publicEvent = publicListPayload?.data?.find?.((item) => item.id === publicFlyerEventId);
  if (!publicListResponse.ok || publicEvent?.flyer_url !== expectedFlyerPath ||
      Object.hasOwn(publicEvent ?? {}, "flyer_key") ||
      Object.hasOwn(publicEvent ?? {}, "flyer_content_type")) {
    throw new Error("Anonymous public event projection did not expose only the safe flyer URL: " +
      publicListResponse.status + " " + JSON.stringify(publicEvent ?? publicListPayload));
  }

  const publicImageResponse = await fetchWithTimeout(workerUrl + expectedFlyerPath, {
    headers: { origin },
  });
  const publicImageBytes = Buffer.from(await publicImageResponse.arrayBuffer());
  if (!publicImageResponse.ok ||
      publicImageResponse.headers.get("content-type") !== "image/png" ||
      !publicImageBytes.equals(publicFlyerBytes)) {
    throw new Error("Anonymous visitor could not retrieve the published public event flyer: HTTP " +
      publicImageResponse.status);
  }
  console.log("PUBLIC_EVENT_FLYER_PUBLICATION_AND_ANONYMOUS_DELIVERY_PASSED");

  const removed = await api(
    adminCookie, "/api/v1/events/" + publicFlyerEventId + "/flyer/remove", "POST",
  );
  if (removed.status !== 200) {
    throw new Error("Admin/Pastor could not remove the published event flyer: " +
      removed.status + " " + JSON.stringify(removed.payload));
  }
  publicFlyerWasRemoved = true;

  const revokedImage = await fetchWithTimeout(workerUrl + expectedFlyerPath, {
    headers: { origin },
  });
  const publicListAfterRemoval = await fetchWithTimeout(
    workerUrl + "/api/v1/public-content?resource=events&limit=50&offset=0",
    { headers: { origin } },
  );
  const publicListAfterRemovalPayload = await publicListAfterRemoval.json();
  const eventAfterRemoval = publicListAfterRemovalPayload?.data?.find?.(
    (item) => item.id === publicFlyerEventId,
  );
  if (revokedImage.status !== 404 || eventAfterRemoval?.flyer_url !== null) {
    throw new Error("Removed public flyer remained addressable or in the visitor projection.");
  }
  console.log("PUBLIC_EVENT_FLYER_WITHDRAWAL_AND_PROJECTION_REVOCATION_PASSED");

  const cancelled = await api(
    adminCookie, "/api/v1/events/" + publicFlyerEventId + "/cancel", "POST", {},
  );
  if (cancelled.status !== 200) {
    throw new Error("Synthetic public event fixture could not be cancelled: " +
      cancelled.status + " " + JSON.stringify(cancelled.payload));
  }
  publicFlyerWasCancelled = true;
} catch (error) {
  publicFlyerPrimaryError = error;
  throw error;
} finally {
  const cleanupFailures = [];
  if (!publicFlyerWasRemoved) {
    try {
      const cleanup = await api(
        adminCookie, "/api/v1/events/" + publicFlyerEventId + "/flyer/remove", "POST",
      );
      if (cleanup.status === 200) publicFlyerWasRemoved = true;
      else cleanupFailures.push("flyer remove returned " + cleanup.status + " " + JSON.stringify(cleanup.payload));
    } catch (cleanupError) {
      cleanupFailures.push("flyer remove threw " + String(cleanupError));
    }
  }
  if (!publicFlyerWasCancelled) {
    try {
      const cleanup = await api(
        adminCookie, "/api/v1/events/" + publicFlyerEventId + "/cancel", "POST", {},
      );
      if (cleanup.status === 200) publicFlyerWasCancelled = true;
      else cleanupFailures.push("event cancel returned " + cleanup.status + " " + JSON.stringify(cleanup.payload));
    } catch (cleanupError) {
      cleanupFailures.push("event cancel threw " + String(cleanupError));
    }
  }
  if (cleanupFailures.length) {
    const diagnostic = "Public event flyer fixture cleanup incomplete: " + cleanupFailures.join("; ");
    if (publicFlyerPrimaryError) console.error(diagnostic);
    else throw new Error(diagnostic);
  }
}

for (const [cookie, label] of [
  [adminCookie, "Admin/Pastor"],
  [secondAdminCookie, "Second Admin/Pastor"],
  [elevationTargetCookie, "Admin/Pastor elevation target"],
  [reviewerCookie, "Coordinator"],
  [teamLeaderCookie, "Team Leader"],
  [workerCookie, "Field Worker"],
  [followupVolunteerCookie, "Follow-up Volunteer"],
  [prayerIntercessorCookie, "Prayer Intercessor"],
]) {
  const me = await api(cookie, "/api/v1/me");
  if (me.status !== 200 || me.payload.ok !== true) throw new Error(`${label} authenticated /api/v1/me failed: ${me.status} ${JSON.stringify(me.payload)}`);
}

await d1(
  "INSERT INTO event(id,branch_id,title,description,starts_at,ends_at,timezone,location,visibility,status,transport_enabled,created_by,created_at,updated_at,last_modified_by) VALUES(?,?,?,NULL,?,?,?,'QA Acceptance Venue','staff','published',0,?,?,?,?)",
  [eventId, branchId, "Authenticated Acceptance Event", startsAt, endsAt, "Africa/Accra", admin.userId, nowIso, nowIso, admin.userId],
);

const otherBranchWorkerMe = await api(otherBranchWorkerCookie, "/api/v1/me", "GET", undefined, undefined, otherBranchId);
if (otherBranchWorkerMe.status !== 200 || otherBranchWorkerMe.payload?.ok !== true) {
  throw new Error("Other-branch Field Worker could not establish its own branch context.");
}
console.log("AUTHENTICATED_ME_ENDPOINTS_PASSED");

const standardRoleAssignment = await api(adminCookie, "/api/v1/staff/roles", "POST", {
  target_profile_id: elevationTarget.profileId,
  role_code: "follow_up_volunteer",
  reason: "Synthetic acceptance verifies standard role assignment and revocation.",
});
if (standardRoleAssignment.status !== 201 || !standardRoleAssignment.payload?.data?.id) {
  throw new Error("Admin/Pastor standard role assignment failed: " + standardRoleAssignment.status + " " + JSON.stringify(standardRoleAssignment.payload));
}
const standardRoleAssignmentId = standardRoleAssignment.payload.data.id;
const coordinatorRoleAssignmentDenied = await api(reviewerCookie, "/api/v1/staff/roles", "POST", {
  target_profile_id: elevationTarget.profileId,
  role_code: "team_leader",
  reason: "This coordinator attempt must be denied by role authorization.",
});
if (coordinatorRoleAssignmentDenied.status !== 403) {
  throw new Error("Coordinator unexpectedly gained the staff role-assignment capability.");
}
const standardRoleRevocation = await api(adminCookie, "/api/v1/staff/roles/" + standardRoleAssignmentId, "DELETE", {
  reason: "Synthetic acceptance verifies standard role revocation and its audit record.",
});
if (standardRoleRevocation.status !== 200) {
  throw new Error("Admin/Pastor standard role revocation failed: " + standardRoleRevocation.status + " " + JSON.stringify(standardRoleRevocation.payload));
}
const standardRoleState = (await d1(
  "SELECT revoked_at,revoked_by FROM staff_role_assignment WHERE id=?",
  [standardRoleAssignmentId],
))[0];
const standardRoleAudit = await d1(
  "SELECT action FROM staff_access_audit WHERE target_profile_id=? AND json_extract(metadata,'$.assignment_id')=? ORDER BY created_at",
  [elevationTarget.profileId, standardRoleAssignmentId],
);
if (!standardRoleState?.revoked_at || standardRoleState.revoked_by !== admin.profileId ||
    !standardRoleAudit.some((row) => row.action === "role_assigned") ||
    !standardRoleAudit.some((row) => row.action === "role_revoked")) {
  throw new Error("Standard role assignment/revocation did not persist its exact assignment and audit trail.");
}

const elevationRequest = await api(adminCookie, "/api/v1/staff/role-elevations", "POST", {
  target_profile_id: elevationTarget.profileId,
  reason: "Synthetic acceptance verifies two-person Admin/Pastor elevation approval.",
});
if (elevationRequest.status !== 201 || !elevationRequest.payload?.data?.id) {
  throw new Error("Admin/Pastor elevation request creation failed: " + elevationRequest.status + " " + JSON.stringify(elevationRequest.payload));
}
const elevationRequestId = elevationRequest.payload.data.id;
const selfElevationApproval = await api(adminCookie, "/api/v1/staff/role-elevations/" + elevationRequestId + "/approve", "POST", {
  review_reason: "The requesting administrator must not approve their own elevation request.",
});
if (selfElevationApproval.status !== 409) {
  throw new Error("Admin/Pastor elevation self-approval was not rejected.");
}
const secondAdminPendingElevations = await api(secondAdminCookie, "/api/v1/staff/role-elevations");
const pendingElevations = secondAdminPendingElevations.payload?.data ?? secondAdminPendingElevations.payload?.requests ?? [];
if (secondAdminPendingElevations.status !== 200 ||
    !pendingElevations.some((item) => item.id === elevationRequestId)) {
  throw new Error("A distinct Admin/Pastor reviewer could not see the pending elevation request.");
}
const elevationApproval = await api(secondAdminCookie, "/api/v1/staff/role-elevations/" + elevationRequestId + "/approve", "POST", {
  review_reason: "Distinct Admin/Pastor reviewer approves the synthetic role elevation.",
});
if (elevationApproval.status !== 200) {
  throw new Error("Distinct Admin/Pastor elevation approval failed: " + elevationApproval.status + " " + JSON.stringify(elevationApproval.payload));
}
const elevationState = (await d1(
  "SELECT status,requested_by,reviewed_by FROM staff_role_elevation_request WHERE id=?",
  [elevationRequestId],
))[0];
const elevatedAdminAssignment = (await d1(
  "SELECT a.id FROM staff_role_assignment a JOIN role r ON r.id=a.role_id WHERE a.staff_profile_id=? AND a.branch_id=? AND r.code='admin_pastor' AND a.revoked_at IS NULL AND a.starts_at<=? AND (a.ends_at IS NULL OR a.ends_at>?)",
  [elevationTarget.profileId, branchId, new Date().toISOString(), new Date().toISOString()],
))[0];
if (elevationState?.status !== "applied" ||
    elevationState.requested_by !== admin.profileId ||
    elevationState.reviewed_by !== secondAdmin.profileId ||
    !elevatedAdminAssignment?.id) {
  throw new Error("Admin/Pastor elevation was not applied by a distinct reviewer.");
}

const secondAdminAssignment = (await d1(
  "SELECT a.id FROM staff_role_assignment a JOIN role r ON r.id=a.role_id WHERE a.staff_profile_id=? AND a.branch_id=? AND r.code='admin_pastor' AND a.revoked_at IS NULL",
  [secondAdmin.profileId, branchId],
))[0];
if (!secondAdminAssignment?.id) throw new Error("Second synthetic Admin/Pastor assignment was not found for revocation acceptance.");
const adminRevocationRequest = await api(adminCookie, "/api/v1/staff/role-revocations", "POST", {
  assignment_id: secondAdminAssignment.id,
  reason: "Synthetic acceptance verifies two-person Admin/Pastor revocation approval.",
});
if (adminRevocationRequest.status !== 201 || !adminRevocationRequest.payload?.data?.id) {
  throw new Error("Admin/Pastor revocation request creation failed: " + adminRevocationRequest.status + " " + JSON.stringify(adminRevocationRequest.payload));
}
const adminRevocationRequestId = adminRevocationRequest.payload.data.id;
const selfRevocationApproval = await api(adminCookie, "/api/v1/staff/role-revocations/" + adminRevocationRequestId + "/approve", "POST", {
  review_reason: "The requesting administrator must not approve their own revocation request.",
});
if (selfRevocationApproval.status !== 409) {
  throw new Error("Admin/Pastor revocation self-approval was not rejected.");
}
const adminRevocationApproval = await api(elevationTargetCookie, "/api/v1/staff/role-revocations/" + adminRevocationRequestId + "/approve", "POST", {
  review_reason: "A distinct elevated Admin/Pastor approves the synthetic revocation.",
});
if (adminRevocationApproval.status !== 200) {
  throw new Error("Distinct Admin/Pastor revocation approval failed: " + adminRevocationApproval.status + " " + JSON.stringify(adminRevocationApproval.payload));
}
const adminRevocationState = (await d1(
  "SELECT status,requested_by,reviewed_by FROM staff_role_revocation_request WHERE id=?",
  [adminRevocationRequestId],
))[0];
const revokedAdminAssignment = (await d1(
  "SELECT revoked_at,revoked_by,revocation_request_id FROM staff_role_assignment WHERE id=?",
  [secondAdminAssignment.id],
))[0];
if (adminRevocationState?.status !== "applied" ||
    adminRevocationState.requested_by !== admin.profileId ||
    adminRevocationState.reviewed_by !== elevationTarget.profileId ||
    !revokedAdminAssignment?.revoked_at ||
    revokedAdminAssignment.revoked_by !== elevationTarget.profileId ||
    revokedAdminAssignment.revocation_request_id !== adminRevocationRequestId) {
  throw new Error("Admin/Pastor revocation was not applied with distinct request/reviewer identities and an audit link.");
}
console.log("STAFF_ROLE_LIFECYCLE_AND_DUAL_CONTROL_PASSED");



const contactCapture = await api(workerCookie, "/api/v1/contacts", "POST", {
  first_name: "Synthetic",
  last_name: "Acceptance",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-test" },
}, "qa-contact-" + runId);
if (contactCapture.status !== 201) throw new Error("Field Worker contact capture failed: " + contactCapture.status + " " + JSON.stringify(contactCapture.payload));
const contactId = contactCapture.payload?.data?.id;
if (!contactId) throw new Error("Contact capture response did not include a contact id");

// Model a contact captured under the previous behavior. Its legacy automatic
// assignment must not be treated as an authorised follow-up assignment.
await d1(
  "INSERT INTO contact_assignment(id,contact_id,branch_id,assignee_user_id,assigned_by,starts_at,reason,created_at) VALUES(?,?,?,?,?,?,?,?)",
  [randomUUID(), contactId, branchId, worker.userId, worker.userId, nowIso, "Auto-assigned to the capturing staff member", nowIso],
);
const registrarAssignmentView = await api(adminCookie, "/api/v1/contacts?status=all&limit=100&offset=0");
const capturedContactInAdminView = registrarAssignmentView.payload?.data?.find((contact) => contact.id === contactId);
if (registrarAssignmentView.status !== 200 || !capturedContactInAdminView ||
    capturedContactInAdminView.current_assignment !== null) {
  throw new Error("Legacy automatic capture assignment was still reported as an active assignment.");
}
const assignmentSummaryView = await api(adminCookie, "/api/v1/contacts/assignment-summary");
const unassignedAssignmentSummary = assignmentSummaryView.payload?.data?.find((row) => row.assignee_type === "unassigned");
if (assignmentSummaryView.status !== 200 || !unassignedAssignmentSummary || unassignedAssignmentSummary.contact_count < 1) {
  throw new Error("Assignment summary did not include the legacy automatic capture as unassigned.");
}
const unassignedContactRead = await api(workerCookie, "/api/v1/contacts/" + contactId);
if (![403, 404].includes(unassignedContactRead.status)) {
  throw new Error("Contact creator received record access before an explicit assignment.");
}
const unassignedReportAttempt = await api(workerCookie, "/api/v1/contacts/" + contactId + "/reports", "POST", {
  interaction_type: "call",
  outcome_code: "connected",
  report_body: "This unassigned report attempt must be rejected before a supervisor assigns the contact.",
}, "qa-unassigned-report-" + runId);
if (![403, 404].includes(unassignedReportAttempt.status)) {
  throw new Error("Contact creator could submit a report before an explicit assignment: " +
    unassignedReportAttempt.status + " " + JSON.stringify(unassignedReportAttempt.payload));
}
if ((await d1("SELECT COUNT(*) AS count FROM contact_followup_report WHERE contact_id=?", [contactId]))[0]?.count !== 0) {
  throw new Error("A denied unassigned report attempt created a report record.");
}
const prayerReportAttempt = await api(prayerIntercessorCookie, "/api/v1/contacts/" + contactId + "/reports");
if (prayerReportAttempt.status !== 403) {
  throw new Error("Prayer Intercessor unexpectedly read an ordinary visitor follow-up report.");
}

const unassignedFollowupCreate = await api(workerCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: contactId,
  assignee_user_id: worker.userId,
  priority: 2,
  due_at: endsAt,
  task_note: "Must be denied until a supervisor assigns the contact.",
}, "qa-unassigned-followup-" + runId);
if (unassignedFollowupCreate.status !== 403 ||
    unassignedFollowupCreate.payload?.error?.code !== "FOLLOWUP_CREATE_NOT_AUTHORIZED") {
  throw new Error("Field Worker without manual task-creation authority was not denied before contact assignment: " +
    unassignedFollowupCreate.status + " " + JSON.stringify(unassignedFollowupCreate.payload));
}
const contactAssignment = await api(adminCookie, "/api/v1/contacts/" + contactId + "/assign", "POST", {
  assignee_profile_id: worker.profileId,
  reason: "Explicit supervisor assignment for visitor follow-up.",
});
if (contactAssignment.status !== 201) {
  throw new Error("Authorised supervisor could not assign the captured contact: " + contactAssignment.status + " " + JSON.stringify(contactAssignment.payload));
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const assignedContactRead = await api(workerCookie, "/api/v1/contacts/" + contactId);
if (assignedContactRead.status !== 200) {
  throw new Error("Assigned follow-up worker could not read the contact after explicit assignment.");
}

// Explicit contact assignment grants execution/report access, not authority to
// create another task queue item. The Worker must reject even a valid self-target.
const assignedWorkerManualTaskAttempt = await api(workerCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: contactId,
  assignee_user_id: worker.userId,
  priority: 2,
  due_at: endsAt,
  task_note: "An assigned Field Worker still cannot manually create queue items.",
}, "qa-assigned-worker-manual-task-" + runId);
if (assignedWorkerManualTaskAttempt.status !== 403 ||
    assignedWorkerManualTaskAttempt.payload?.error?.code !== "FOLLOWUP_CREATE_NOT_AUTHORIZED") {
  throw new Error("Assigned Field Worker unexpectedly created a manual follow-up task: " +
    assignedWorkerManualTaskAttempt.status + " " + JSON.stringify(assignedWorkerManualTaskAttempt.payload));
}
const tasksAfterDeniedWorkerCreate = await d1(
  "SELECT COUNT(*) AS count FROM followup_task WHERE contact_id=? AND branch_id=?",
  [contactId, branchId],
);
if (Number(tasksAfterDeniedWorkerCreate[0]?.count ?? 0) !== 0) {
  throw new Error("Denied Field Worker task creation left a persisted follow-up task.");
}

const contactNoteInput = { body: "Arranged a follow-up call and confirmed the visitor's preferred contact time." };
const contactNoteIdempotencyKey = "qa-contact-note-" + runId;
const firstContactNote = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/notes", "POST",
  contactNoteInput, contactNoteIdempotencyKey,
);
const replayContactNote = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/notes", "POST",
  contactNoteInput, contactNoteIdempotencyKey,
);
const changedContactNote = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/notes", "POST",
  { body: "Changed note content after the first save." }, contactNoteIdempotencyKey,
);
const contactNoteCount = (await d1(
  "SELECT COUNT(*) AS count FROM contact_note WHERE branch_id=? AND author_user_id=? AND client_request_id=?",
  [branchId, worker.userId, contactNoteIdempotencyKey],
))[0]?.count;
if (firstContactNote.status !== 201 ||
    firstContactNote.payload?.idempotent_replay !== false ||
    replayContactNote.status !== 200 ||
    replayContactNote.payload?.idempotent_replay !== true ||
    replayContactNote.payload?.data?.id !== firstContactNote.payload?.data?.id ||
    changedContactNote.status !== 409 ||
    changedContactNote.payload?.error?.code !== "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" ||
    Number(contactNoteCount) !== 1) {
  throw new Error("Contact note retry did not return the original committed note exactly once.");
}

const contactInteractionInput = {
  interaction_type: "call",
  occurred_at: nowIso,
  outcome_code: "answered",
  summary: "Spoke with the visitor and confirmed a suitable time for the next contact.",
};
const contactInteractionIdempotencyKey = "qa-contact-interaction-" + runId;
const firstContactInteraction = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/interactions", "POST",
  contactInteractionInput, contactInteractionIdempotencyKey,
);
const replayContactInteraction = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/interactions", "POST",
  contactInteractionInput, contactInteractionIdempotencyKey,
);
const changedContactInteraction = await api(
  workerCookie, "/api/v1/contacts/" + contactId + "/interactions", "POST",
  { ...contactInteractionInput, summary: "Changed interaction after first save." },
  contactInteractionIdempotencyKey,
);
const contactInteractionCount = (await d1(
  "SELECT COUNT(*) AS count FROM contact_interaction WHERE branch_id=? AND actor_user_id=? AND client_request_id=?",
  [branchId, worker.userId, contactInteractionIdempotencyKey],
))[0]?.count;
if (firstContactInteraction.status !== 201 ||
    firstContactInteraction.payload?.idempotent_replay !== false ||
    replayContactInteraction.status !== 200 ||
    replayContactInteraction.payload?.idempotent_replay !== true ||
    replayContactInteraction.payload?.data?.id !== firstContactInteraction.payload?.data?.id ||
    changedContactInteraction.status !== 409 ||
    changedContactInteraction.payload?.error?.code !== "IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD" ||
    Number(contactInteractionCount) !== 1) {
  throw new Error("Contact interaction retry did not return the original committed interaction exactly once.");
}
console.log("CONTACT_ACTIVITY_IDEMPOTENCY_PASSED");
const invalidUnscheduledFollowUpReport = await api(
  workerCookie,
  "/api/v1/contacts/" + contactId + "/reports",
  "POST",
  {
    interaction_type: "call",
    outcome_code: "follow_up_required",
    report_body: "This required follow-up outcome has no scheduled next action.",
  },
  "qa-invalid-unscheduled-report-" + runId,
);
if (invalidUnscheduledFollowUpReport.status !== 400) {
  throw new Error("A follow-up-required report without a next action and due time was accepted.");
}
const firstFollowUpReportInput = {
  interaction_type: "visit",
  outcome_code: "follow_up_required",
  report_body: "Visited the contact, discussed next steps and agreed to continue the follow-up.",
  next_action: "Call to confirm the next meeting",
  next_action_at: endsAt,
};
const firstFollowUpReportIdempotencyKey = "qa-contact-report-" + runId;
const firstFollowUpReport = await api(
  workerCookie,
  "/api/v1/contacts/" + contactId + "/reports",
  "POST",
  firstFollowUpReportInput,
  firstFollowUpReportIdempotencyKey,
);
if (firstFollowUpReport.status !== 201 || !firstFollowUpReport.payload?.data?.id) {
  throw new Error("Assigned Field Worker could not submit a follow-up report: " +
    firstFollowUpReport.status + " " + JSON.stringify(firstFollowUpReport.payload));
}
const firstFollowUpReportId = firstFollowUpReport.payload.data.id;
const firstFollowUpTaskId = firstFollowUpReport.payload.data.followup_task_id;
if (!firstFollowUpTaskId) {
  throw new Error("A report with a scheduled next action did not return its generated follow-up task.");
}
const generatedNextActionRows = await d1(
  "SELECT ft.id,ft.contact_id,ft.branch_id,ft.assignee_user_id,ft.team_id,ft.due_at,ft.status,ft.task_note," +
    "json_extract(fte.details,'$.source_report_id') AS source_report_id " +
    "FROM followup_task ft JOIN followup_task_event fte ON fte.task_id=ft.id " +
    "WHERE fte.event_type='created' AND json_extract(fte.details,'$.source_report_id')=?",
  [firstFollowUpReportId],
);
if (generatedNextActionRows.length !== 1 ||
    generatedNextActionRows[0].id !== firstFollowUpTaskId ||
    generatedNextActionRows[0].contact_id !== contactId ||
    generatedNextActionRows[0].assignee_user_id !== worker.userId ||
    generatedNextActionRows[0].team_id !== null ||
    generatedNextActionRows[0].due_at !== endsAt ||
    generatedNextActionRows[0].status !== "open" ||
    generatedNextActionRows[0].task_note !== firstFollowUpReportInput.next_action) {
  throw new Error("The report's next action was not atomically linked to one correctly owned, scheduled open task.");
}
const retriedFollowUpReport = await api(
  workerCookie,
  "/api/v1/contacts/" + contactId + "/reports",
  "POST",
  firstFollowUpReportInput,
  firstFollowUpReportIdempotencyKey,
);
if (retriedFollowUpReport.status !== 200 ||
    retriedFollowUpReport.payload?.idempotent_replay !== true ||
    retriedFollowUpReport.payload?.data?.id !== firstFollowUpReportId ||
    retriedFollowUpReport.payload?.data?.followup_task_id !== firstFollowUpTaskId) {
  throw new Error("A repeated identical report submission did not return the original report safely.");
}
const adminReportHistory = await api(adminCookie, "/api/v1/contacts/" + contactId + "/reports");
const coordinatorReportHistory = await api(reviewerCookie, "/api/v1/contacts/" + contactId + "/reports");
const workerReportHistory = await api(workerCookie, "/api/v1/contacts/" + contactId + "/reports");
if ([adminReportHistory, coordinatorReportHistory, workerReportHistory].some((result) =>
  result.status !== 200 || !result.payload?.data?.some((report) =>
    report.id === firstFollowUpReportId && report.followup_task_id === firstFollowUpTaskId)
)) {
  throw new Error("A currently permitted Admin/Pastor, Coordinator or assigned Field Worker could not read the new report.");
}
const reportNotifications = await Promise.all([
  api(adminCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50"),
  api(reviewerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50"),
  api(workerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50"),
  api(teamLeaderCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50"),
  api(followupVolunteerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50"),
  api(otherBranchAdminCookie, "/api/v1/notifications?branch_id=" + otherBranchId + "&limit=50", "GET", undefined, undefined, otherBranchId),
]);
for (const [index, result] of reportNotifications.entries()) {
  if (result.status !== 200) throw new Error("A report notification recipient inbox could not be read.");
  const matching = result.payload?.data?.notifications?.filter((item) =>
    item.category === "contact_report_submitted" &&
    item.target_type === "contact" &&
    item.target_id === contactId
  ) ?? [];
  if (index < 2 && matching.length === 0) {
    throw new Error("A permitted branch reviewer did not receive a generic follow-up report notification.");
  }
  if (index >= 2 && matching.length > 0) {
    throw new Error("An author, unrelated team member or other-branch user received a report notification.");
  }
}
const reportNotificationKeys = [
  admin, reviewer, worker, teamLeader, followupVolunteer, prayerIntercessor, otherBranchAdmin,
].map((recipient) =>
  "contact-followup-report:" + firstFollowUpReportId + ":" + recipient.userId
);
const reportNotificationRows = await d1(
  "SELECT branch_id,recipient_user_id,title,body,target_type,target_id,idempotency_key " +
    "FROM staff_notification WHERE idempotency_key IN (" +
    reportNotificationKeys.map(() => "?").join(",") + ")",
  reportNotificationKeys,
);
if (!reportNotificationRows.some((row) => row.recipient_user_id === admin.userId) ||
    !reportNotificationRows.some((row) => row.recipient_user_id === reviewer.userId) ||
    reportNotificationRows.some((row) => [
      worker.userId, teamLeader.userId, followupVolunteer.userId,
      prayerIntercessor.userId, otherBranchAdmin.userId,
    ].includes(row.recipient_user_id)) ||
    reportNotificationRows.some((row) =>
      row.branch_id !== branchId ||
      row.body.includes("Visited the contact") || row.body.includes(contactId) ||
      row.target_type !== "contact" || row.target_id !== contactId
    )) {
  throw new Error("Follow-up report notifications were not branch-scoped, permission-filtered, author-excluded and privacy-safe.");
}
const prayerReportRead = await api(prayerIntercessorCookie, "/api/v1/contacts/" + contactId + "/reports");
if (prayerReportRead.status !== 403) {
  throw new Error("Prayer Intercessor unexpectedly gained report-history access after contact assignment.");
}
const crossBranchReportRead = await api(
  otherBranchAdminCookie,
  "/api/v1/contacts/" + contactId + "/reports",
  "GET", undefined, undefined, otherBranchId,
);
if (![403, 404].includes(crossBranchReportRead.status)) {
  throw new Error("Another branch could read this contact's follow-up reports.");
}

// An author must lose report history and cannot replay an old idempotency key
// after contact responsibility has moved away from them.
const moveReportContactAway = await api(adminCookie, "/api/v1/contacts/" + contactId + "/assign", "POST", {
  assignee_profile_id: unassigned.profileId,
  reason: "Reassign contact to verify previous report author access is revoked.",
});
if (moveReportContactAway.status !== 201) {
  throw new Error("Could not reassign the report contact for stale-author access verification.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const staleAuthorRead = await api(workerCookie, "/api/v1/contacts/" + contactId + "/reports");
const staleAuthorReplay = await api(
  workerCookie,
  "/api/v1/contacts/" + contactId + "/reports",
  "POST",
  firstFollowUpReportInput,
  firstFollowUpReportIdempotencyKey,
);
if (![403, 404].includes(staleAuthorRead.status) || staleAuthorReplay.status !== 403) {
  throw new Error("A previous report author retained read or idempotent replay access after reassignment.");
}
const restoreOriginalReportAssignment = await api(adminCookie, "/api/v1/contacts/" + contactId + "/assign", "POST", {
  assignee_profile_id: worker.profileId,
  reason: "Restore the synthetic field worker assignment for follow-up lifecycle tests.",
});
if (restoreOriginalReportAssignment.status !== 201) {
  throw new Error("Could not restore the synthetic field worker assignment after stale-author verification.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));

// The Team Leader may report for a contact explicitly assigned to their team.
// An ordinary team member must not inherit that report-writing permission.
const teamContactCapture = await api(adminCookie, "/api/v1/contacts", "POST", {
  first_name: "Team",
  last_name: "Report",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-team-report-acceptance" },
}, "qa-team-report-contact-" + runId);
if (teamContactCapture.status !== 201 || !teamContactCapture.payload?.data?.id) {
  throw new Error("Could not create the synthetic team-assigned report contact.");
}
const teamContactId = teamContactCapture.payload.data.id;
const teamContactAssignment = await api(adminCookie, "/api/v1/contacts/" + teamContactId + "/assign", "POST", {
  team_id: teamId,
  reason: "Explicit assignment to the QA Follow-up Team for team leader report acceptance.",
});
if (teamContactAssignment.status !== 201) {
  throw new Error("Admin/Pastor could not assign a contact to the active follow-up team.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const teamLeaderContactRead = await api(teamLeaderCookie, "/api/v1/contacts/" + teamContactId);
if (teamLeaderContactRead.status !== 200) {
  throw new Error("The active Team Leader could not read a contact assigned to their team.");
}
const teamLeaderReportInput = {
  interaction_type: "visit",
  outcome_code: "connected",
  report_body: "The team leader met the contact and recorded the agreed next steps.",
  next_action: "Confirm the follow-up visit with the team",
  next_action_at: endsAt,
};
const teamLeaderReport = await api(
  teamLeaderCookie,
  "/api/v1/contacts/" + teamContactId + "/reports",
  "POST",
  teamLeaderReportInput,
  "qa-team-contact-report-" + runId,
);
if (teamLeaderReport.status !== 201 || !teamLeaderReport.payload?.data?.id) {
  throw new Error("The active Team Leader could not submit a report for their assigned team contact.");
}
const teamGeneratedTaskId = teamLeaderReport.payload.data.followup_task_id;
if (!teamGeneratedTaskId) {
  throw new Error("The Team Leader report did not create its promised team follow-up task.");
}
const teamGeneratedTasks = await d1(
  "SELECT ft.id,ft.contact_id,ft.assignee_user_id,ft.team_id,ft.due_at,ft.status,ft.task_note " +
    "FROM followup_task ft JOIN followup_task_event fte ON fte.task_id=ft.id " +
    "WHERE fte.event_type='created' AND json_extract(fte.details,'$.source_report_id')=?",
  [teamLeaderReport.payload.data.id],
);
if (teamGeneratedTasks.length !== 1 ||
    teamGeneratedTasks[0].id !== teamGeneratedTaskId ||
    teamGeneratedTasks[0].contact_id !== teamContactId ||
    teamGeneratedTasks[0].assignee_user_id !== null ||
    teamGeneratedTasks[0].team_id !== teamId ||
    teamGeneratedTasks[0].due_at !== endsAt ||
    teamGeneratedTasks[0].status !== "open" ||
    teamGeneratedTasks[0].task_note !== teamLeaderReportInput.next_action) {
  throw new Error("A team-leader report did not generate one task owned by the same active team.");
}
const teamTaskAssignmentAlerts = await d1(
  "SELECT recipient_user_id,target_id FROM staff_notification " +
    "WHERE category='followup_assigned' AND target_type='followup_task' AND target_id=?",
  [teamGeneratedTaskId],
);
if (!teamTaskAssignmentAlerts.some((row) => row.recipient_user_id === teamLeader.userId)) {
  throw new Error("The active Team Leader did not receive the task assignment notification.");
}
const teamMemberRead = await api(followupVolunteerCookie, "/api/v1/contacts/" + teamContactId);
const teamMemberReportAttempt = await api(
  followupVolunteerCookie,
  "/api/v1/contacts/" + teamContactId + "/reports",
  "POST",
  teamLeaderReportInput,
  "qa-team-member-report-" + runId,
);
if (![403, 404].includes(teamMemberRead.status) || ![403, 404].includes(teamMemberReportAttempt.status)) {
  throw new Error("Ordinary team membership incorrectly granted access to team-assigned contact reports.");
}
const teamReportNotificationKeys = [
  admin, reviewer, teamLeader, followupVolunteer, worker, otherBranchAdmin, prayerIntercessor,
].map((recipient) =>
  "contact-followup-report:" + teamLeaderReport.payload.data.id + ":" + recipient.userId
);
const teamReportRows = await d1(
  "SELECT branch_id,recipient_user_id,body,target_type,target_id,idempotency_key " +
    "FROM staff_notification WHERE idempotency_key IN (" +
    teamReportNotificationKeys.map(() => "?").join(",") + ")",
  teamReportNotificationKeys,
);
if (!teamReportRows.some((row) => row.recipient_user_id === admin.userId) ||
    !teamReportRows.some((row) => row.recipient_user_id === reviewer.userId) ||
    teamReportRows.some((row) => [
      teamLeader.userId, followupVolunteer.userId, worker.userId,
      otherBranchAdmin.userId, prayerIntercessor.userId,
    ].includes(row.recipient_user_id)) ||
    teamReportRows.some((row) =>
      row.branch_id !== branchId || row.target_type !== "contact" ||
      row.target_id !== teamContactId || row.body.includes(teamContactId)
    )) {
  throw new Error("Team-assigned report notifications did not respect team, branch, author and content privacy boundaries.");
}

// A Follow-up Volunteer may write when explicitly assigned the contact directly;
// role membership by itself does not make the volunteer a report author.
const volunteerContactCapture = await api(adminCookie, "/api/v1/contacts", "POST", {
  first_name: "Volunteer",
  last_name: "Report",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-volunteer-report-acceptance" },
}, "qa-volunteer-report-contact-" + runId);
if (volunteerContactCapture.status !== 201 || !volunteerContactCapture.payload?.data?.id) {
  throw new Error("Could not create the synthetic Follow-up Volunteer report contact.");
}
const volunteerContactId = volunteerContactCapture.payload.data.id;
const volunteerContactAssignment = await api(adminCookie, "/api/v1/contacts/" + volunteerContactId + "/assign", "POST", {
  assignee_profile_id: followupVolunteer.profileId,
  reason: "Explicit direct assignment to the Follow-up Volunteer for report acceptance.",
});
if (volunteerContactAssignment.status !== 201) {
  throw new Error("Admin/Pastor could not assign a contact directly to a Follow-up Volunteer.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const volunteerContactRead = await api(followupVolunteerCookie, "/api/v1/contacts/" + volunteerContactId);
if (volunteerContactRead.status !== 200) {
  throw new Error("The explicitly assigned Follow-up Volunteer could not read the contact.");
}
const volunteerManualTaskAttempt = await api(followupVolunteerCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: volunteerContactId,
  assignee_user_id: followupVolunteer.userId,
  priority: 2,
  due_at: endsAt,
  task_note: "A Follow-up Volunteer cannot manually create a new queue item.",
}, "qa-volunteer-manual-task-" + runId);
if (volunteerManualTaskAttempt.status !== 403 ||
    volunteerManualTaskAttempt.payload?.error?.code !== "FOLLOWUP_CREATE_NOT_AUTHORIZED") {
  throw new Error("Follow-up Volunteer unexpectedly created a manual task: " +
    volunteerManualTaskAttempt.status + " " + JSON.stringify(volunteerManualTaskAttempt.payload));
}
const volunteerTasksBeforeReport = await d1(
  "SELECT COUNT(*) AS count FROM followup_task WHERE contact_id=? AND branch_id=?",
  [volunteerContactId, branchId],
);
if (Number(volunteerTasksBeforeReport[0]?.count ?? 0) !== 0) {
  throw new Error("Denied Follow-up Volunteer task creation left a persisted follow-up task.");
}
const volunteerReport = await api(
  followupVolunteerCookie,
  "/api/v1/contacts/" + volunteerContactId + "/reports",
  "POST",
  {
    interaction_type: "call",
    outcome_code: "follow_up_required",
    report_body: "The volunteer spoke with the contact and agreed to another call.",
    next_action: "Call again to confirm progress",
    next_action_at: endsAt,
  },
  "qa-volunteer-contact-report-" + runId,
);
if (volunteerReport.status !== 201 || !volunteerReport.payload?.data?.id) {
  throw new Error("The explicitly assigned Follow-up Volunteer could not submit a contact report.");
}
const reportGeneratedTask = (await d1(
  "SELECT ft.id,ft.assignee_user_id,ft.created_by,fte.details " +
    "FROM followup_task ft JOIN followup_task_event fte ON fte.task_id=ft.id AND fte.event_type='created' " +
    "WHERE ft.contact_id=? AND ft.branch_id=? AND json_extract(fte.details,'$.source_report_id')=? LIMIT 1",
  [volunteerContactId, branchId, volunteerReport.payload.data.id],
))[0];
if (!reportGeneratedTask || reportGeneratedTask.assignee_user_id !== followupVolunteer.userId ||
    reportGeneratedTask.created_by !== followupVolunteer.userId) {
  throw new Error("Authorised next-action reporting did not create its linked task for the existing contact assignee.");
}
const volunteerReportHistory = await api(
  followupVolunteerCookie,
  "/api/v1/contacts/" + volunteerContactId + "/reports",
);
if (volunteerReportHistory.status !== 200 ||
    !volunteerReportHistory.payload?.data?.some((report) => report.id === volunteerReport.payload.data.id)) {
  throw new Error("The assigned Follow-up Volunteer could not read the report they submitted.");
}
const volunteerReportNotificationKeys = [
  admin, reviewer, followupVolunteer, worker, teamLeader, otherBranchAdmin, prayerIntercessor,
].map((recipient) =>
  "contact-followup-report:" + volunteerReport.payload.data.id + ":" + recipient.userId
);
const volunteerReportRows = await d1(
  "SELECT branch_id,recipient_user_id,body,target_type,target_id,idempotency_key " +
    "FROM staff_notification WHERE idempotency_key IN (" +
    volunteerReportNotificationKeys.map(() => "?").join(",") + ")",
  volunteerReportNotificationKeys,
);
if (!volunteerReportRows.some((row) => row.recipient_user_id === admin.userId) ||
    !volunteerReportRows.some((row) => row.recipient_user_id === reviewer.userId) ||
    volunteerReportRows.some((row) => [
      followupVolunteer.userId, worker.userId, teamLeader.userId,
      otherBranchAdmin.userId, prayerIntercessor.userId,
    ].includes(row.recipient_user_id)) ||
    volunteerReportRows.some((row) =>
      row.branch_id !== branchId || row.target_type !== "contact" ||
      row.target_id !== volunteerContactId || row.body.includes(volunteerContactId)
    )) {
  throw new Error("Follow-up Volunteer report notifications were not recipient-scoped and privacy-safe.");
}
console.log("ASSIGNED_CONTACT_REPORT_AND_NOTIFICATION_ACCEPTANCE_PASSED");

const followupCreate = await api(adminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: contactId,
  assignee_user_id: worker.userId,
  priority: 2,
  due_at: endsAt,
  task_note: "Synthetic authenticated acceptance follow-up",
}, "qa-followup-" + runId);
if (followupCreate.status !== 201) throw new Error("Authorised Admin/Pastor could not create a task for the assigned Field Worker: " + followupCreate.status + " " + JSON.stringify(followupCreate.payload));
const followupTaskId = followupCreate.payload?.data?.id;
if (!followupTaskId) throw new Error("Follow-up creation response did not include a task id");

const initialReminderDueAt = new Date(Date.now() - 60_000).toISOString();
const scheduledReminderTaskCreate = await api(adminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: contactId,
  assignee_user_id: worker.userId,
  priority: 2,
  due_at: initialReminderDueAt,
  task_note: "Synthetic due-reminder acceptance task",
}, "qa-scheduled-reminder-" + runId);
if (scheduledReminderTaskCreate.status !== 201) {
  throw new Error("Authorised Admin/Pastor could not create the scheduled reminder fixture: " + scheduledReminderTaskCreate.status + " " + JSON.stringify(scheduledReminderTaskCreate.payload));
}
const scheduledReminderTaskId = scheduledReminderTaskCreate.payload?.data?.id;
if (!scheduledReminderTaskId) throw new Error("Scheduled reminder fixture did not return a task id");

const followupList = await api(workerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open");
if (followupList.status !== 200 || !followupList.payload?.data?.some((task) => task.id === followupTaskId)) {
  throw new Error("Assigned follow-up list did not return the new task: " + followupList.status + " " + JSON.stringify(followupList.payload));
}
const followupStarted = await api(workerCookie, "/api/v1/followup/tasks/" + followupTaskId, "PATCH", { status: "in_progress" });
if (followupStarted.status !== 200) throw new Error("Follow-up start failed: " + followupStarted.status + " " + JSON.stringify(followupStarted.payload));
const followupCompleted = await api(workerCookie, "/api/v1/followup/tasks/" + followupTaskId, "PATCH", { status: "completed" });
if (followupCompleted.status !== 200) throw new Error("Follow-up completion failed: " + followupCompleted.status + " " + JSON.stringify(followupCompleted.payload));
console.log("CONTACT_AND_FOLLOWUP_LIFECYCLE_PASSED");

const otherBranchContactCapture = await api(otherBranchWorkerCookie, "/api/v1/contacts", "POST", {
  first_name: "Other",
  last_name: "Branch",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-cross-branch-test" },
}, "qa-other-branch-contact-" + runId, otherBranchId);
if (otherBranchContactCapture.status !== 201 || !otherBranchContactCapture.payload?.data?.id) {
  throw new Error("Other-branch contact capture failed: " + otherBranchContactCapture.status + " " + JSON.stringify(otherBranchContactCapture.payload));
}
const otherBranchContactId = otherBranchContactCapture.payload.data.id;
const otherBranchContactAssignment = await api(otherBranchAdminCookie, "/api/v1/contacts/" + otherBranchContactId + "/assign", "POST", {
  assignee_profile_id: otherBranchWorker.profileId,
  reason: "Explicit supervisor assignment in the second branch.",
}, undefined, otherBranchId);
if (otherBranchContactAssignment.status !== 201) {
  throw new Error("Other-branch supervisor could not explicitly assign the contact.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const otherBranchTaskCreate = await api(otherBranchAdminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: otherBranchContactId,
  assignee_user_id: otherBranchWorker.userId,
  priority: 2,
  due_at: endsAt,
  task_note: "Synthetic other-branch follow-up for isolation acceptance.",
}, "qa-other-branch-followup-" + runId, otherBranchId);
if (otherBranchTaskCreate.status !== 201 || !otherBranchTaskCreate.payload?.data?.id) {
  throw new Error("Other-branch Admin/Pastor could not create work for the assigned Field Worker: " + otherBranchTaskCreate.status + " " + JSON.stringify(otherBranchTaskCreate.payload));
}
const otherBranchTaskId = otherBranchTaskCreate.payload.data.id;
const otherBranchContactRead = await api(otherBranchWorkerCookie, "/api/v1/contacts/" + otherBranchContactId, "GET", undefined, undefined, otherBranchId);
if (otherBranchContactRead.status !== 200) {
  throw new Error("Other-branch worker could not read its own branch contact.");
}
const otherBranchTaskList = await api(otherBranchWorkerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open", "GET", undefined, undefined, otherBranchId);
if (otherBranchTaskList.status !== 200 || !otherBranchTaskList.payload?.data?.some((task) => task.id === otherBranchTaskId)) {
  throw new Error("Other-branch worker could not read its own branch follow-up task.");
}
const branchOneCannotReadOtherContact = await api(adminCookie, "/api/v1/contacts/" + otherBranchContactId, "GET", undefined, undefined, branchId);
if (![403, 404].includes(branchOneCannotReadOtherContact.status)) {
  throw new Error("Branch-one Admin/Pastor read a contact from another branch.");
}
const branchTwoCannotReadBranchOneContact = await api(otherBranchWorkerCookie, "/api/v1/contacts/" + contactId, "GET", undefined, undefined, otherBranchId);
if (![403, 404].includes(branchTwoCannotReadBranchOneContact.status)) {
  throw new Error("Other-branch worker read a contact from the primary branch.");
}
const branchOneCannotReadOtherTask = await api(workerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open", "GET");
if (branchOneCannotReadOtherTask.status !== 200 ||
    branchOneCannotReadOtherTask.payload?.data?.some((task) => task.id === otherBranchTaskId)) {
  throw new Error("Primary-branch follow-up listing exposed an other-branch task.");
}
const branchOneCrossContactAssign = await api(adminCookie, "/api/v1/contacts/" + otherBranchContactId + "/assign", "POST", {
  assignee_profile_id: worker.profileId,
  reason: "This cross-branch contact assignment must be denied.",
});
if (![403, 404].includes(branchOneCrossContactAssign.status)) {
  throw new Error("Primary-branch Admin/Pastor assigned a contact from another branch.");
}
const branchOneCrossTaskMutation = await api(adminCookie, "/api/v1/followup/tasks/" + otherBranchTaskId, "PATCH", {
  status: "in_progress",
});
if (![403, 404].includes(branchOneCrossTaskMutation.status)) {
  throw new Error("Primary-branch Admin/Pastor modified a follow-up task from another branch.");
}
const otherBranchContactAfterDeniedMutation = (await d1("SELECT branch_id,first_name FROM contact WHERE id=?", [otherBranchContactId]))[0];
const otherBranchTaskAfterDeniedMutation = (await d1("SELECT status FROM followup_task WHERE id=?", [otherBranchTaskId]))[0];
if (otherBranchContactAfterDeniedMutation?.branch_id !== otherBranchId ||
    otherBranchContactAfterDeniedMutation?.first_name !== "Other" ||
    otherBranchTaskAfterDeniedMutation?.status !== "open") {
  throw new Error("A denied cross-branch mutation changed business data.");
}
console.log("CROSS_BRANCH_CONTACT_AND_FOLLOWUP_READ_MUTATION_ISOLATION_PASSED");



// Record only aggregate state before the handoff so a D1 trigger conflict can be diagnosed
// without logging visitor identity, staff credentials, or contact details.
const assignmentPrecheck = await d1(
  `SELECT
     (SELECT COUNT(*) FROM contact_assignment WHERE contact_id=? AND branch_id=?) AS assignment_count,
     (SELECT COUNT(*) FROM contact_assignment WHERE contact_id=? AND branch_id=?
       AND starts_at<=? AND (ends_at IS NULL OR ends_at>?)) AS current_assignments,
     (SELECT COUNT(*) FROM contact_assignment WHERE contact_id=? AND branch_id=?
       AND starts_at>? AND (ends_at IS NULL OR ends_at>?)) AS future_assignments,
     (SELECT COUNT(*) FROM team WHERE id=? AND branch_id=? AND is_active=1) AS target_team_active,
     (SELECT COUNT(*) FROM staff_role_assignment ra
       JOIN role r ON r.id=ra.role_id AND r.code='admin_pastor'
       JOIN role_capability rc ON rc.role_id=r.id
       JOIN capability c ON c.id=rc.capability_id AND c.code='contacts.assign' AND c.is_active=1
       WHERE ra.staff_profile_id=? AND ra.branch_id=? AND ra.revoked_at IS NULL
         AND ra.starts_at<=? AND (ra.ends_at IS NULL OR ra.ends_at>?)) AS admin_assign_grants,
     (SELECT COUNT(*) FROM staff_profile WHERE id=? AND auth_user_id=? AND account_status='active') AS admin_identity_active,
     (SELECT COUNT(*) FROM contact WHERE id=? AND branch_id=? AND contact_status='active') AS contact_active,
     (SELECT COUNT(*) FROM branch WHERE id=? AND is_active=1) AS branch_active`,
  [contactId, branchId, contactId, branchId, new Date().toISOString(), new Date().toISOString(),
   contactId, branchId, new Date().toISOString(), new Date().toISOString(),
   teamId, branchId, admin.profileId, branchId, new Date().toISOString(), new Date().toISOString(),
   admin.profileId, admin.userId, contactId, branchId, branchId],
);
console.log("CONTACT_ASSIGNMENT_PRECHECK", JSON.stringify(assignmentPrecheck[0] ?? {}));

// Verify team-scoped allocation, handoff, and assigned-only privacy across all six roles.
const adminTeamAssign = await api(adminCookie, `/api/v1/contacts/${contactId}/assign`, "POST", {
  team_id: teamId,
  reason: "Admin routes the captured visitor to the responsible ministry team.",
});
if (adminTeamAssign.status !== 201 || adminTeamAssign.payload?.data?.team_id !== teamId) {
  const assignmentFailureState = await d1(
    `SELECT
       COUNT(*) AS assignment_count,
       SUM(CASE WHEN team_id=? THEN 1 ELSE 0 END) AS assignments_for_target_team,
       SUM(CASE WHEN assignee_user_id IS NOT NULL THEN 1 ELSE 0 END) AS assignments_with_user,
       SUM(CASE WHEN ends_at IS NULL THEN 1 ELSE 0 END) AS open_ended_assignments,
       SUM(CASE WHEN ended_by IS NOT NULL THEN 1 ELSE 0 END) AS assignments_with_end_actor,
       (SELECT COUNT(*) FROM contact_assignment_audit WHERE contact_id=? AND branch_id=?) AS audit_rows
     FROM contact_assignment WHERE contact_id=? AND branch_id=?`,
    [teamId, contactId, branchId, contactId, branchId],
  );
  console.log("CONTACT_ASSIGNMENT_FAILURE_STATE", JSON.stringify(assignmentFailureState[0] ?? {}));
  throw new Error("Admin/Pastor could not assign the contact to a branch team: " + adminTeamAssign.status + " " + JSON.stringify(adminTeamAssign.payload));
}
const assignmentHistory = await api(adminCookie, `/api/v1/contacts/${contactId}/assignment-history`);
const adminAssignmentHistoryEntry = assignmentHistory.payload?.data?.find(
  (entry) => entry.assignment_id === adminTeamAssign.payload?.data?.assignment_id,
);
if (assignmentHistory.status !== 200 ||
    adminAssignmentHistoryEntry?.action !== "assigned" ||
    !adminAssignmentHistoryEntry.actor_name ||
    adminAssignmentHistoryEntry.assignee_type !== "team" ||
    !adminAssignmentHistoryEntry.team_name ||
    adminAssignmentHistoryEntry.reason !== "Admin routes the captured visitor to the responsible ministry team.") {
  throw new Error("Contact assignment history did not return the correct actor, team, action and reason.");
}
await new Promise((resolve) => setTimeout(resolve, 1250));
const teamLeaderContacts = await api(teamLeaderCookie, "/api/v1/contacts?limit=50&offset=0");
if (teamLeaderContacts.status !== 200 || !teamLeaderContacts.payload?.data?.some((contact) => contact.id === contactId)) {
  const teamLeaderContactScopeState = await d1(
    `SELECT c.id AS contact_id, c.contact_status, c.branch_id,
            ca.team_id AS active_assignment_team_id, ca.assignee_user_id,
            ca.starts_at AS assignment_starts_at, ca.ends_at AS assignment_ends_at,
            tm.membership_role, tm.starts_at AS membership_starts_at, tm.ends_at AS membership_ends_at,
            tm.revoked_at AS membership_revoked_at, t.is_active AS team_is_active,
            sp.account_status AS leader_account_status, sp.deactivated_at AS leader_deactivated_at
       FROM contact c
       LEFT JOIN contact_assignment ca ON ca.contact_id=c.id AND ca.branch_id=c.branch_id
         AND ca.starts_at<=? AND (ca.ends_at IS NULL OR ca.ends_at>?)
       LEFT JOIN staff_team_membership tm ON tm.team_id=ca.team_id AND tm.branch_id=ca.branch_id
         AND tm.staff_profile_id=? AND tm.starts_at<=? AND (tm.ends_at IS NULL OR tm.ends_at>?)
       LEFT JOIN team t ON t.id=ca.team_id AND t.branch_id=ca.branch_id
       LEFT JOIN staff_profile sp ON sp.id=?
      WHERE c.id=? AND c.branch_id=?`,
    [new Date().toISOString(), new Date().toISOString(), teamLeader.profileId,
     new Date().toISOString(), new Date().toISOString(), teamLeader.profileId, contactId, branchId],
  );
  console.log("TEAM_LEADER_CONTACT_READ_FAILURE", JSON.stringify({
    status: teamLeaderContacts.status,
    payload: teamLeaderContacts.payload,
    expectedContactId: contactId,
    returnedContactIds: teamLeaderContacts.payload?.data?.map((contact) => contact.id) ?? [],
    scopeState: teamLeaderContactScopeState,
  }));
  throw new Error("Team Leader could not read a contact assigned to their active team: " +
    teamLeaderContacts.status + " " + JSON.stringify(teamLeaderContacts.payload));
}
const crossTeamContactAssign = await api(teamLeaderCookie, `/api/v1/contacts/${contactId}/assign`, "POST", {
  team_id: outsideTeamId,
  reason: "Attempted to assign a visitor outside the Team Leader's own team.",
});
if (crossTeamContactAssign.status !== 403 || crossTeamContactAssign.payload?.error?.code !== "TEAM_OUTSIDE_SCOPE") {
  throw new Error("Team Leader was not blocked from assigning a contact outside their team.");
}
const teamLeaderStaffAssign = await api(teamLeaderCookie, `/api/v1/contacts/${contactId}/assign`, "POST", {
  assignee_profile_id: followupVolunteer.profileId,
  reason: "Team Leader hands this visitor to the assigned Follow-up Volunteer.",
});
if (teamLeaderStaffAssign.status !== 201) {
  throw new Error("Team Leader could not hand off a contact to an active member of their team: " + teamLeaderStaffAssign.status + " " + JSON.stringify(teamLeaderStaffAssign.payload));
}
await new Promise((resolve) => setTimeout(resolve, 1250));
const volunteerReportHistoryAfterHandoff = await api(followupVolunteerCookie, "/api/v1/contacts/" + contactId + "/reports");
if (volunteerReportHistoryAfterHandoff.status !== 200 ||
    !volunteerReportHistoryAfterHandoff.payload?.data?.some((report) => report.id === firstFollowUpReportId)) {
  throw new Error("New Follow-up Volunteer could not read report history after contact responsibility was handed off.");
}
const previousWorkerReportHistory = await api(workerCookie, "/api/v1/contacts/" + contactId + "/reports");
if (![403, 404].includes(previousWorkerReportHistory.status)) {
  throw new Error("Previous Field Worker retained report access after contact responsibility was transferred.");
}
const volunteerFollowUpReport = await api(followupVolunteerCookie, "/api/v1/contacts/" + contactId + "/reports", "POST", {
  interaction_type: "message",
  outcome_code: "connected",
  report_body: "The assigned volunteer made contact and confirmed the next practical step.",
  next_action: "Complete the agreed follow-up visit",
  next_action_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
}, "qa-volunteer-report-" + runId);
if (volunteerFollowUpReport.status !== 201 || !volunteerFollowUpReport.payload?.data?.id) {
  throw new Error("Newly assigned Follow-up Volunteer could not submit a report for the contact: " + volunteerFollowUpReport.status + " " + JSON.stringify(volunteerFollowUpReport.payload));
}
const volunteerReportHistoryAfterSubmit = await api(followupVolunteerCookie, "/api/v1/contacts/" + contactId + "/reports");
if (volunteerReportHistoryAfterSubmit.status !== 200 ||
    !volunteerReportHistoryAfterSubmit.payload?.data?.some((report) => report.id === volunteerFollowUpReport.payload.data.id)) {
  throw new Error("Follow-up Volunteer report was not added to the contact's immutable report history.");
}
console.log("REPORT_HISTORY_HANDOFF_AND_REVOKED_ACCESS_PASSED");

const volunteerContacts = await api(followupVolunteerCookie, "/api/v1/contacts?limit=50&offset=0");
if (volunteerContacts.status !== 200 || !volunteerContacts.payload?.data?.some((contact) => contact.id === contactId)) {
  throw new Error("Follow-up Volunteer could not read the contact currently assigned to them.");
}
const fieldWorkerAfterHandoff = await api(workerCookie, "/api/v1/contacts?limit=50&offset=0");
if (fieldWorkerAfterHandoff.status !== 200 || fieldWorkerAfterHandoff.payload?.data?.some((contact) => contact.id === contactId)) {
  throw new Error("Previous Field Worker retained contact access after responsibility was transferred.");
}
// The contact handoff base transfers open tasks to the new contact owner.
 // Keep this regression check strict: the former owner must no longer see the task.
const fieldWorkerTasksAfterHandoff = await api(workerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=all");
if (fieldWorkerTasksAfterHandoff.status !== 200 ||
    fieldWorkerTasksAfterHandoff.payload?.data?.some((task) => task.id === followupTaskId)) {
  throw new Error("The previous contact owner must lose follow-up task visibility after the contact handoff.");
}
const prayerAssignmentHistory = await api(
  prayerIntercessorCookie,
  `/api/v1/contacts/${contactId}/assignment-history`,
);
if (prayerAssignmentHistory.status !== 403) {
  throw new Error("Prayer Intercessor unexpectedly received visitor assignment history.");
}
// Confirm the new contact owner receives the transferred open task in their own scope.
const volunteerTasksAfterContactHandoff = await api(followupVolunteerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=all");
const transferredReminderTask = (await d1(
  "SELECT assignee_user_id, team_id, status FROM followup_task WHERE id=? AND branch_id=?",
  [scheduledReminderTaskId, branchId],
))[0];
const teamHandoffEvent = (await d1(
  "SELECT actor_user_id, event_type, details FROM followup_task_event WHERE task_id=? AND event_type='reassigned' AND actor_user_id=? ORDER BY created_at ASC LIMIT 1",
  [scheduledReminderTaskId, admin.userId],
))[0];
const handoffEvent = (await d1(
  "SELECT actor_user_id, event_type, details FROM followup_task_event WHERE task_id=? AND event_type='reassigned' AND actor_user_id=? ORDER BY created_at DESC LIMIT 1",
  [scheduledReminderTaskId, teamLeader.userId],
))[0];
const handoffNotification = (await d1(
  "SELECT recipient_user_id, category, target_type, target_id, idempotency_key FROM staff_notification WHERE branch_id=? AND recipient_user_id=? AND category='followup_assigned' AND target_type='followup_task' AND target_id=? AND idempotency_key LIKE 'contact-assignment:%' LIMIT 1",
  [branchId, followupVolunteer.userId, scheduledReminderTaskId],
))[0];
const teamHandoffNotificationRows = await d1(
  "SELECT branch_id,recipient_user_id,body,target_type,target_id,idempotency_key FROM staff_notification " +
    "WHERE branch_id=? AND target_id=? AND category='followup_assigned' " +
    "AND instr(idempotency_key, 'contact-assignment:' || ? || ':task:' || ? || ':team:') = 1 ORDER BY recipient_user_id",
  [branchId, scheduledReminderTaskId, adminTeamAssign.payload.data.assignment_id, scheduledReminderTaskId],
);
let teamHandoffDetails = null;
let handoffDetails = null;
try { teamHandoffDetails = teamHandoffEvent ? JSON.parse(teamHandoffEvent.details) : null; } catch { teamHandoffDetails = null; }
try { handoffDetails = handoffEvent ? JSON.parse(handoffEvent.details) : null; } catch { handoffDetails = null; }
// The task moves in two legitimate stages: Field Worker -> team, then team ->
// Follow-up Volunteer. The second immutable event must therefore name the
// previous team, not the original individual assignee.
const handoffAcceptanceState = {
  taskListStatus: volunteerTasksAfterContactHandoff.status === 200,
  taskVisibleToRecipient: volunteerTasksAfterContactHandoff.payload?.data?.some((task) => task.id === scheduledReminderTaskId) === true,
  taskAssigneeMatches: transferredReminderTask?.assignee_user_id === followupVolunteer.userId,
  taskTeamCleared: transferredReminderTask?.team_id === null,
  taskRemainsOpen: transferredReminderTask?.status === "open",
  firstHandoffActorMatches: teamHandoffEvent?.actor_user_id === admin.userId,
  firstHandoffPreviousAssigneeMatches: teamHandoffDetails?.previous_assignee_user_id === worker.userId,
  firstHandoffTeamMatches: teamHandoffDetails?.team_id === teamId,
  secondHandoffActorMatches: handoffEvent?.actor_user_id === teamLeader.userId,
  secondHandoffPreviousTeamMatches: handoffDetails?.previous_team_id === teamId,
  secondHandoffHasNoPreviousIndividualAssignee: handoffDetails?.previous_assignee_user_id === null,
  secondHandoffProfileMatches: handoffDetails?.assignee_profile_id === followupVolunteer.profileId,
  secondHandoffSourceMatches: handoffDetails?.source === "contact_assignment_handoff",
  notificationRecipientMatches: handoffNotification?.recipient_user_id === followupVolunteer.userId,
  notificationTargetMatches: handoffNotification?.target_id === scheduledReminderTaskId,
  teamHandoffNotifiedEligibleLeader: teamHandoffNotificationRows.length === 1 &&
    teamHandoffNotificationRows[0].recipient_user_id === teamLeader.userId &&
    teamHandoffNotificationRows[0].target_type === "followup_task" &&
    teamHandoffNotificationRows[0].target_id === scheduledReminderTaskId &&
    !teamHandoffNotificationRows[0].body.includes(contactId),
  teamHandoffExcludedOrdinaryMember: !teamHandoffNotificationRows.some((row) =>
    row.recipient_user_id === followupVolunteer.userId),
};
if (Object.values(handoffAcceptanceState).some((value) => value !== true)) {
  console.error("CONTACT_HANDOFF_ACCEPTANCE_STATE", JSON.stringify({
    checks: handoffAcceptanceState,
    task: transferredReminderTask ?? null,
    teamHandoffEvent: teamHandoffEvent ?? null,
    teamHandoffDetails,
    handoffEvent: handoffEvent ?? null,
    handoffDetails,
    notification: handoffNotification ?? null,
  }));
  throw new Error("Active follow-up work, its audit event, or its recipient notification was not transferred with the contact owner.");
}
const prayerContactBoundary = await api(prayerIntercessorCookie, "/api/v1/contacts?limit=50&offset=0");
if (prayerContactBoundary.status !== 403) {
  throw new Error("Prayer Intercessor unexpectedly received ordinary visitor-contact access.");
}
const volunteerTask = await api(adminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: contactId,
  team_id: teamId,
  priority: 2,
  due_at: endsAt,
  task_note: "Synthetic team-assigned follow-up for authenticated role acceptance.",
}, "qa-team-followup-" + runId);
if (volunteerTask.status !== 201) {
  throw new Error("Admin/Pastor could not create a team-assigned follow-up task: " + volunteerTask.status + " " + JSON.stringify(volunteerTask.payload));
}
const teamTaskId = volunteerTask.payload?.data?.id;
const teamTaskInitialNotificationRows = await d1(
  "SELECT branch_id,recipient_user_id,body,target_type,target_id,idempotency_key FROM staff_notification " +
    "WHERE branch_id=? AND target_id=? AND category='followup_assigned' " +
    "AND instr(idempotency_key, 'followup-task:' || ? || ':team-assigned:') = 1 ORDER BY recipient_user_id",
  [branchId, teamTaskId, teamTaskId],
);
if (teamTaskInitialNotificationRows.length !== 1 ||
    teamTaskInitialNotificationRows[0].recipient_user_id !== teamLeader.userId ||
    teamTaskInitialNotificationRows[0].target_type !== "followup_task" ||
    teamTaskInitialNotificationRows[0].target_id !== teamTaskId ||
    teamTaskInitialNotificationRows[0].body.includes(contactId) ||
    teamTaskInitialNotificationRows.some((row) => row.recipient_user_id === followupVolunteer.userId)) {
  throw new Error("A newly team-assigned task did not notify only its eligible Team Leader with privacy-safe content.");
}
const teamLeaderTaskInbox = await api(teamLeaderCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
const teamLeaderNewTaskNotice = (teamLeaderTaskInbox.payload?.data?.notifications ?? []).find((notice) =>
  notice.target_id === teamTaskId && notice.category === "followup_assigned");
const teamMemberTaskInbox = await api(followupVolunteerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
const teamMemberNewTaskNotice = (teamMemberTaskInbox.payload?.data?.notifications ?? []).find((notice) =>
  notice.target_id === teamTaskId && notice.category === "followup_assigned");
if (teamLeaderTaskInbox.status !== 200 || !teamLeaderNewTaskNotice ||
    teamMemberTaskInbox.status !== 200 || teamMemberNewTaskNotice) {
  throw new Error("The team task assignment did not appear in the eligible leader's inbox only.");
}
const teamLeaderTasks = await api(teamLeaderCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open");
if (teamLeaderTasks.status !== 200 || !teamLeaderTasks.payload?.data?.some((task) => task.id === teamTaskId)) {
  throw new Error("Team Leader could not read a task assigned to their active team.");
}
const outOfTeamHandoff = await api(teamLeaderCookie, `/api/v1/followup/tasks/${teamTaskId}/assign`, "POST", {
  assignee_profile_id: worker.profileId,
  reason: "Attempted handoff to a Field Worker outside the leader's team.",
});
if (outOfTeamHandoff.status !== 403 || outOfTeamHandoff.payload?.error?.code !== "FOLLOWUP_ASSIGNEE_OUTSIDE_TEAM") {
  throw new Error("Team Leader was not blocked from handing off a task outside their team.");
}
const teamHandoffPrecheck = await d1(
  `SELECT
     (SELECT COUNT(*) FROM followup_task WHERE id=? AND branch_id=? AND team_id=? AND assignee_user_id IS NULL) AS task_on_team,
     (SELECT COUNT(*) FROM staff_profile WHERE id=? AND account_status='active' AND deactivated_at IS NULL) AS target_active,
     (SELECT COUNT(*) FROM staff_team_membership WHERE staff_profile_id=? AND team_id=? AND branch_id=?
       AND revoked_at IS NULL AND starts_at<=? AND (ends_at IS NULL OR ends_at>?)) AS target_membership,
     (SELECT COUNT(*) FROM staff_role_assignment ra JOIN role r ON r.id=ra.role_id
       WHERE ra.staff_profile_id=? AND ra.branch_id=? AND r.is_active=1 AND ra.revoked_at IS NULL
       AND ra.starts_at<=? AND (ra.ends_at IS NULL OR ra.ends_at>?)) AS target_role,
     (SELECT COUNT(*) FROM staff_profile actor
       JOIN staff_role_assignment aa ON aa.staff_profile_id=actor.id
       JOIN role ar ON ar.id=aa.role_id AND ar.is_active=1
       JOIN role_capability ac ON ac.role_id=ar.id
       JOIN capability cap ON cap.id=ac.capability_id AND cap.code='followup.assign' AND cap.is_active=1
       WHERE actor.auth_user_id=? AND actor.account_status='active'
         AND aa.branch_id=? AND aa.revoked_at IS NULL AND aa.starts_at<=?
         AND (aa.ends_at IS NULL OR aa.ends_at>?) AND ac.scope_mode='team') AS actor_team_assign_grant`,
  [teamTaskId, branchId, teamId, followupVolunteer.profileId, followupVolunteer.profileId,
   teamId, branchId, new Date().toISOString(), new Date().toISOString(),
   followupVolunteer.profileId, branchId, new Date().toISOString(), new Date().toISOString(),
   teamLeader.userId, branchId, new Date().toISOString(), new Date().toISOString()],
);
console.log("FOLLOWUP_REASSIGNMENT_PRECHECK", JSON.stringify(teamHandoffPrecheck[0] ?? {}));

const teamTaskHandoff = await api(teamLeaderCookie, `/api/v1/followup/tasks/${teamTaskId}/assign`, "POST", {
  assignee_profile_id: followupVolunteer.profileId,
  reason: "Team Leader transfers this task to the responsible Follow-up Volunteer.",
});
if (teamTaskHandoff.status !== 200) {
  throw new Error("Team Leader could not hand off a team task to an active team member: " + teamTaskHandoff.status + " " + JSON.stringify(teamTaskHandoff.payload));
}
const volunteerTasks = await api(followupVolunteerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open");
if (volunteerTasks.status !== 200 || !volunteerTasks.payload?.data?.some((task) => task.id === teamTaskId)) {
  throw new Error("Follow-up Volunteer could not read the task handed off to them.");
}
const volunteerHandoffDenied = await api(followupVolunteerCookie, `/api/v1/followup/tasks/${teamTaskId}/assign`, "POST", {
  team_id: teamId,
  reason: "Attempted a handoff without the assignment capability.",
});
if (volunteerHandoffDenied.status !== 403) {
  throw new Error("Follow-up Volunteer unexpectedly gained the task-assignment capability.");
}
const teamTaskReturnedToTeam = await api(
  teamLeaderCookie,
  `/api/v1/followup/tasks/${teamTaskId}/assign`,
  "POST",
  {
    team_id: teamId,
    reason: "The Team Leader returns delegated work to the shared team queue.",
  },
);
if (teamTaskReturnedToTeam.status !== 200) {
  throw new Error("Team Leader could not return an individually assigned task to the team queue: " +
    teamTaskReturnedToTeam.status + " " + JSON.stringify(teamTaskReturnedToTeam.payload));
}
const teamTaskReassignmentNotificationRows = await d1(
  "SELECT branch_id,recipient_user_id,body,target_type,target_id,idempotency_key FROM staff_notification " +
    "WHERE branch_id=? AND target_id=? AND category='followup_assigned' " +
    "AND instr(idempotency_key, 'followup-task:' || ? || ':assignment:') = 1 " +
    "AND instr(idempotency_key, ':team:') > 0 ORDER BY recipient_user_id",
  [branchId, teamTaskId, teamTaskId],
);
if (teamTaskReassignmentNotificationRows.length !== 1 ||
    teamTaskReassignmentNotificationRows[0].recipient_user_id !== teamLeader.userId ||
    teamTaskReassignmentNotificationRows[0].target_type !== "followup_task" ||
    teamTaskReassignmentNotificationRows[0].target_id !== teamTaskId ||
    teamTaskReassignmentNotificationRows[0].body.includes(contactId) ||
    teamTaskReassignmentNotificationRows.some((row) => row.recipient_user_id === followupVolunteer.userId)) {
  throw new Error("Returning a direct task to a team did not notify only its eligible Team Leader.");
}
const teamTaskCompletedByLeader = await api(
  teamLeaderCookie,
  `/api/v1/followup/tasks/${teamTaskId}`,
  "PATCH",
  { status: "completed" },
);
if (teamTaskCompletedByLeader.status !== 200 || teamTaskCompletedByLeader.payload?.data?.status !== "completed") {
  throw new Error("Team Leader could not complete the team-owned follow-up task.");
}
const prayerTaskBoundary = await api(prayerIntercessorCookie, "/api/v1/followup/tasks?limit=50&offset=0");
if (prayerTaskBoundary.status !== 403) {
  throw new Error("Prayer Intercessor unexpectedly received ordinary follow-up task access.");
}
console.log("SIX_ROLE_CONTACT_AND_TEAM_HANDOFF_BOUNDARIES_PASSED");

const assignment = await api(adminCookie, `/api/v1/events/${eventId}/staff-assignments`, "POST", {
  staff_auth_user_id: worker.userId,
  assignment_role: "owner",
  starts_at: startsAt,
  ends_at: endsAt,
});
if (assignment.status !== 201) throw new Error(`Event assignment failed: ${assignment.status} ${JSON.stringify(assignment.payload)}`);

const eventAttendance = await runDirectAttendanceAcceptance({
  api,
  d1,
  eventId,
  runId,
  branchId,
  otherBranchId,
  otherBranchWorkerCookie,
  unassignedCookie,
  workerCookie,
});

const closeoutSubmit = await api(adminCookie, `/api/v1/events/${eventId}/closeout/submit`, "POST", {
  idempotency_key: `qa-closeout-submit-${runId}`,
  summary_notes: "Synthetic authenticated acceptance run",
});
if (closeoutSubmit.status !== 201) throw new Error(`Event closeout submission failed: ${closeoutSubmit.status} ${JSON.stringify(closeoutSubmit.payload)}`);

const closeoutReturn = await api(reviewerCookie, `/api/v1/events/${eventId}/closeout/review`, "POST", {
  idempotency_key: `qa-closeout-return-${runId}`,
  decision: "returned",
  reason: "Synthetic acceptance return: clarify final attendance count.",
});
if (closeoutReturn.status !== 200 || closeoutReturn.payload?.data?.closeout?.status !== "returned") {
  throw new Error(`Event closeout return failed: ${closeoutReturn.status} ${JSON.stringify(closeoutReturn.payload)}`);
}

const closeoutResubmit = await api(adminCookie, `/api/v1/events/${eventId}/closeout/submit`, "POST", {
  idempotency_key: `qa-closeout-resubmit-${runId}`,
  summary_notes: "Corrected synthetic closeout after reviewer feedback.",
});
if (closeoutResubmit.status !== 201 || closeoutResubmit.payload?.data?.closeout?.status !== "submitted") {
  throw new Error(`Event closeout resubmission failed: ${closeoutResubmit.status} ${JSON.stringify(closeoutResubmit.payload)}`);
}

const closeoutReview = await api(reviewerCookie, `/api/v1/events/${eventId}/closeout/review`, "POST", {
  idempotency_key: `qa-closeout-approve-${runId}`,
  decision: "approved",
  reason: null,
});
if (closeoutReview.status !== 200 || closeoutReview.payload?.data?.closeout?.status !== "approved") {
  throw new Error(`Event closeout review failed: ${closeoutReview.status} ${JSON.stringify(closeoutReview.payload)}`);
}

console.log("EVENT_DIRECT_ATTENDANCE_CLOSEOUT_RETURN_RESUBMIT_PASSED");

const checkinCount = (await d1("SELECT COUNT(*) AS count FROM event_checkin WHERE event_id=?", [eventId]))[0]?.count;
const closeoutState = (await d1("SELECT status FROM event_closeout WHERE event_id=?", [eventId]))[0];
const closeoutHistory = (await d1("SELECT action FROM event_closeout_event e JOIN event_closeout c ON c.id=e.closeout_id WHERE c.event_id=? ORDER BY e.created_at ASC", [eventId])).map((row) => row.action);
const eventNotice = (await d1("SELECT target_type,target_id FROM staff_notification WHERE recipient_user_id=? AND category='event_assigned' ORDER BY created_at DESC LIMIT 1", [worker.userId]))[0];
const followupState = (await d1("SELECT status FROM followup_task WHERE id=?", [followupTaskId]))[0];
const followupEventCount = (await d1("SELECT COUNT(*) AS count FROM followup_task_event WHERE task_id=?", [followupTaskId]))[0]?.count;
const followupNotice = (await d1("SELECT target_type,target_id FROM staff_notification WHERE recipient_user_id=? AND category='followup_assigned' AND target_id=? ORDER BY created_at DESC LIMIT 1", [worker.userId, followupTaskId]))[0];

// The owner-approved six-role policy deliberately grants no staff role the
// ability to create or share prayer requests. Verify that default before adding
// temporary grants to this disposable D1 fixture so assigned-inbox reads can
// still be exercised end-to-end without changing production authorization.
const prayerDefaultPolicy = await d1(
  `SELECT COUNT(*) AS count
   FROM role_capability rc
   JOIN role r ON r.id=rc.role_id
   JOIN capability c ON c.id=rc.capability_id
   WHERE r.code='admin_pastor'
     AND c.code IN ('prayer.request.create','prayer.request.share')`,
);
if (Number(prayerDefaultPolicy[0]?.count) !== 0) {
  throw new Error("Production-safe default unexpectedly grants prayer creation or sharing to Admin/Pastor.");
}
const defaultPrayerShareDenied = await api(
  adminCookie,
  "/api/v1/pastoral/prayer/requests/" + randomUUID() + "/shares",
  "POST",
  {},
);
if (defaultPrayerShareDenied.status !== 403) {
  throw new Error("Admin/Pastor unexpectedly received prayer-sharing access under the default role policy.");
}
console.log("PRAYER_DEFAULT_POLICY_DENIAL_PASSED");

await d1(
  `INSERT OR IGNORE INTO role_capability(role_id,capability_id,scope_mode,created_at)
   SELECT r.id,c.id,'branch',?
   FROM role r
   JOIN capability c ON c.code IN ('prayer.request.create','prayer.request.share')
   WHERE r.code='admin_pastor'`,
  [new Date().toISOString()],
);
// The share trigger separately requires the recipient to hold the explicit-share
// read scope. Grant it only in this disposable acceptance database; the live
// six-role policy remains assigned-only and is restored away with the fixture.
await d1(
  `INSERT OR IGNORE INTO role_capability(role_id,capability_id,scope_mode,created_at)
   SELECT r.id,c.id,'explicit_share',?
   FROM role r
   JOIN capability c ON c.code='prayer.request.read'
   WHERE r.code='prayer_intercessor'`,
  [new Date().toISOString()],
);
const prayerTestGrantCount = await d1(
  `SELECT COUNT(*) AS count
   FROM role_capability rc
   JOIN role r ON r.id=rc.role_id
   JOIN capability c ON c.id=rc.capability_id
   WHERE r.code='admin_pastor'
     AND c.code IN ('prayer.request.create','prayer.request.share')
     AND rc.scope_mode='branch'`,
);
if (Number(prayerTestGrantCount[0]?.count) !== 2) {
  throw new Error("Disposable prayer acceptance fixture did not receive its two temporary grants.");
}

const prayerRequestId = randomUUID();
const unassignedPrayerRequestId = randomUUID();
const prayerCreatedAt = new Date().toISOString();
const assignedPrayerNarrative = "Synthetic confidential prayer request for assigned-intercessor acceptance.";
const unassignedPrayerNarrative = "Synthetic prayer request that must remain outside the assigned inbox.";
await d1(
  "INSERT INTO prayer_request(id,branch_id,contact_id,created_by,request_text,status,sensitivity,expires_at,answered_at,created_at,updated_at) VALUES(?,?,NULL,?,?,'open','highly_restricted',NULL,NULL,?,?)",
  [prayerRequestId, branchId, admin.userId, assignedPrayerNarrative, prayerCreatedAt, prayerCreatedAt],
);
await d1(
  "INSERT INTO prayer_request(id,branch_id,contact_id,created_by,request_text,status,sensitivity,expires_at,answered_at,created_at,updated_at) VALUES(?,?,NULL,?,?,'open','highly_restricted',NULL,NULL,?,?)",
  [unassignedPrayerRequestId, branchId, admin.userId, unassignedPrayerNarrative, prayerCreatedAt, prayerCreatedAt],
);
const prayerShareStartsAt = new Date(Date.now() + 3000).toISOString();
const prayerShare = await api(adminCookie, "/api/v1/pastoral/prayer/requests/" + prayerRequestId + "/shares", "POST", {
  staff_profile_id: prayerIntercessor.profileId,
  purpose: "Assigned prayer support for the confidential acceptance request.",
  starts_at: prayerShareStartsAt,
});
if (prayerShare.status !== 201 || !prayerShare.payload?.assignment_id || !prayerShare.payload?.share_id) {
  throw new Error("Temporary Admin/Pastor prayer fixture grant could not assign the synthetic request: " + prayerShare.status + " " + JSON.stringify(prayerShare.payload));
}
await new Promise((resolve) => setTimeout(resolve, 3200));
const assignedPrayerInbox = await api(prayerIntercessorCookie, "/api/v1/pastoral/prayer/assigned?limit=25&offset=0");
const assignedPrayerRows = assignedPrayerInbox.payload?.data?.requests ?? [];
if (assignedPrayerInbox.status !== 200 ||
    !assignedPrayerRows.some((request) => request.id === prayerRequestId) ||
    assignedPrayerRows.some((request) => request.id === unassignedPrayerRequestId)) {
  throw new Error("Prayer Intercessor assigned inbox did not enforce live assignment scope.");
}
const assignedPrayerRead = await api(
  prayerIntercessorCookie,
  "/api/v1/pastoral/prayer/requests/" + prayerRequestId + "/read",
  "POST",
  { branch_id: branchId, access_mode: "assigned" },
);
if (assignedPrayerRead.status !== 200 ||
    assignedPrayerRead.payload?.data?.request?.request_text !== assignedPrayerNarrative) {
  throw new Error("Assigned Prayer Intercessor could not read the assigned prayer narrative.");
}
const unassignedPrayerRead = await api(
  prayerIntercessorCookie,
  "/api/v1/pastoral/prayer/requests/" + unassignedPrayerRequestId + "/read",
  "POST",
  { branch_id: branchId, access_mode: "assigned" },
);
if (unassignedPrayerRead.status !== 404) {
  throw new Error("Prayer Intercessor read a prayer request without a live assignment.");
}
const crossRolePrayerRead = await api(
  workerCookie,
  "/api/v1/pastoral/prayer/requests/" + prayerRequestId + "/read",
  "POST",
  { branch_id: branchId, access_mode: "assigned" },
);
if (crossRolePrayerRead.status !== 403) {
  throw new Error("Field Worker unexpectedly read an assigned prayer narrative.");
}
const prayerAssignmentState = (await d1(
  "SELECT intercessor_user_id,revoked_at FROM prayer_assignment WHERE id=?",
  [prayerShare.payload.assignment_id],
))[0];
const prayerAuditCount = (await d1(
  "SELECT COUNT(*) AS count FROM prayer_access_audit WHERE prayer_request_id=? AND actor_user_id=?",
  [prayerRequestId, prayerIntercessor.userId],
))[0]?.count;
const sensitivePrayerAuditCount = (await d1(
  "SELECT COUNT(*) AS count FROM sensitive_record_access_audit WHERE record_type='prayer_request' AND record_id=? AND actor_profile_id=?",
  [prayerRequestId, prayerIntercessor.profileId],
))[0]?.count;
if (prayerAssignmentState?.intercessor_user_id !== prayerIntercessor.userId ||
    prayerAssignmentState?.revoked_at !== null ||
    Number(prayerAuditCount) < 1 ||
    Number(sensitivePrayerAuditCount) < 1) {
  throw new Error("Assigned prayer workflow did not persist its assignment and both sensitive-read audit records.");
}
await d1(
  `DELETE FROM role_capability
   WHERE role_id=(SELECT id FROM role WHERE code='admin_pastor')
     AND capability_id IN (SELECT id FROM capability WHERE code IN ('prayer.request.create','prayer.request.share'))
     AND scope_mode='branch'`,
);
const prayerGrantsAfterCleanup = await d1(
  `SELECT COUNT(*) AS count
   FROM role_capability rc
   JOIN role r ON r.id=rc.role_id
   JOIN capability c ON c.id=rc.capability_id
   WHERE r.code='admin_pastor'
     AND c.code IN ('prayer.request.create','prayer.request.share')`,
);
const prayerShareAfterCleanup = await api(
  adminCookie,
  "/api/v1/pastoral/prayer/requests/" + prayerRequestId + "/shares",
  "POST",
  {},
);
if (Number(prayerGrantsAfterCleanup[0]?.count) !== 0 || prayerShareAfterCleanup.status !== 403) {
  throw new Error("Temporary prayer fixture grants were not fully removed after acceptance.");
}
console.log("PRAYER_TEST_GRANTS_REMOVED");
console.log("ASSIGNED_PRAYER_ACCESS_AND_CROSS_ROLE_DENIAL_PASSED");

const scheduledReminderDb = {
  prepare(sql) {
    let values = [];
    return {
      bind(...nextValues) { values = nextValues; return this; },
      async all() { return { results: await d1(sql, values) }; },
      async run() {
        await d1(sql, values);
        return { success: true, meta: { changes: 1 } };
      },
    };
  },
  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  },
};
// The previous contact handoff moved the active task to the Follow-up Volunteer.
// The scheduler must follow the transferred task and current contact owner.
await new Promise((resolve) => setTimeout(resolve, 1250));
const scheduledReminderFirstRun = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
if (scheduledReminderFirstRun.due_tasks_found !== 1 ||
    scheduledReminderFirstRun.notifications_created !== 1) {
  throw new Error("Scheduled follow-up processor did not create exactly one due-task reminder: " + JSON.stringify(scheduledReminderFirstRun));
}
const scheduledReminderReplay = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
if (scheduledReminderReplay.due_tasks_found !== 0 ||
    scheduledReminderReplay.notifications_created !== 0) {
  throw new Error("Repeated scheduled invocation created or selected a duplicate reminder: " + JSON.stringify(scheduledReminderReplay));
}

const rescheduledReminderDueAt = new Date(Date.now() - 30_000).toISOString();
// Rescheduling is supervisory queue management. The assigned Follow-up
// Volunteer may progress the task but cannot change its due date.
const reminderReschedule = await api(
  adminCookie,
  "/api/v1/followup/tasks/" + scheduledReminderTaskId,
  "PATCH",
  { due_at: rescheduledReminderDueAt },
);
if (reminderReschedule.status !== 200 ||
    reminderReschedule.payload?.data?.due_at !== rescheduledReminderDueAt) {
  throw new Error("Scheduled reminder fixture could not be rescheduled through the authenticated follow-up workflow.");
}
const scheduledReminderAfterReschedule = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
if (scheduledReminderAfterReschedule.due_tasks_found !== 1 ||
    scheduledReminderAfterReschedule.notifications_created !== 1) {
  throw new Error("Rescheduling a due task did not produce one new idempotent reminder: " + JSON.stringify(scheduledReminderAfterReschedule));
}

const reminderContactHandoff = await api(
  adminCookie,
  "/api/v1/contacts/" + contactId + "/assign",
  "POST",
  {
    assignee_profile_id: worker.profileId,
    reason: "Synthetic acceptance transfers contact ownership back to the Field Worker.",
  },
);
if (reminderContactHandoff.status !== 201) {
  throw new Error("Admin/Pastor could not transfer contact ownership for reminder acceptance: " + reminderContactHandoff.status + " " + JSON.stringify(reminderContactHandoff.payload));
}
await new Promise((resolve) => setTimeout(resolve, 1250));
const workerTasksAfterContactHandoff = await api(workerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=all");
if (workerTasksAfterContactHandoff.status !== 200 ||
    !workerTasksAfterContactHandoff.payload?.data?.some((task) => task.id === scheduledReminderTaskId)) {
  throw new Error("Field Worker did not receive the active follow-up task after contact ownership handoff.");
}
const volunteerTasksAfterReminderOwnerHandoff = await api(followupVolunteerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=all");
if (volunteerTasksAfterReminderOwnerHandoff.status !== 200 ||
    volunteerTasksAfterReminderOwnerHandoff.payload?.data?.some((task) => task.id === scheduledReminderTaskId)) {
  throw new Error("Previous Follow-up Volunteer retained task access after contact ownership handoff.");
}
const scheduledReminderAfterReassignment = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
if (scheduledReminderAfterReassignment.due_tasks_found !== 1 ||
    scheduledReminderAfterReassignment.notifications_created !== 1) {
  throw new Error("Reassigning a due task did not create one reminder for the new assignee: " + JSON.stringify(scheduledReminderAfterReassignment));
}

const teamReminderContactCapture = await api(workerCookie, "/api/v1/contacts", "POST", {
  first_name: "Team Reminder",
  last_name: "Recipient",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-team-reminder-test" },
}, "qa-team-reminder-contact-" + runId);
if (teamReminderContactCapture.status !== 201 || !teamReminderContactCapture.payload?.data?.id) {
  throw new Error("Could not create the team-reminder contact fixture.");
}
const teamReminderContactId = teamReminderContactCapture.payload.data.id;
const teamReminderContactAssignment = await api(
  adminCookie,
  "/api/v1/contacts/" + teamReminderContactId + "/assign",
  "POST",
  {
    team_id: teamId,
    reason: "Assign synthetic reminder contact to the QA follow-up team.",
  },
);
if (teamReminderContactAssignment.status !== 201) {
  throw new Error("Could not assign team-reminder contact to the QA follow-up team: " + teamReminderContactAssignment.status);
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const teamReminderTaskCreate = await api(teamLeaderCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: teamReminderContactId,
  team_id: teamId,
  priority: 2,
  due_at: new Date(Date.now() - 10_000).toISOString(),
  task_note: "Synthetic team-assigned due-reminder acceptance task",
}, "qa-team-due-reminder-" + runId);
if (teamReminderTaskCreate.status !== 201 || !teamReminderTaskCreate.payload?.data?.id) {
  throw new Error("Team Leader could not create the team-assigned reminder task: " + teamReminderTaskCreate.status + " " + JSON.stringify(teamReminderTaskCreate.payload));
}
const teamReminderTaskId = teamReminderTaskCreate.payload.data.id;
const scheduledTeamReminder = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
if (scheduledTeamReminder.due_tasks_found !== 1 ||
    scheduledTeamReminder.notifications_created !== 1) {
  throw new Error("Team-assigned due reminder was not delivered only to its authorised team leader: " + JSON.stringify(scheduledTeamReminder));
}
const teamReminderRows = await d1(
  "SELECT branch_id,recipient_user_id,category,target_type,target_id,idempotency_key FROM staff_notification WHERE target_type='followup_task' AND target_id=? AND category='system'",
  [teamReminderTaskId],
);
if (teamReminderRows.length !== 1 ||
    teamReminderRows[0].recipient_user_id !== teamLeader.userId ||
    teamReminderRows[0].branch_id !== branchId) {
  throw new Error("Team reminder recipient set included anyone other than the active authorised team leader: " + JSON.stringify(teamReminderRows));
}
const teamLeaderTaskList = await api(teamLeaderCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open");
if (teamLeaderTaskList.status !== 200 ||
    !teamLeaderTaskList.payload?.data?.some((task) => task.id === teamReminderTaskId)) {
  throw new Error("Team reminder recipient could not open the team-assigned task.");
}
const volunteerTaskList = await api(followupVolunteerCookie, "/api/v1/followup/tasks?limit=50&offset=0&status=open");
if (volunteerTaskList.status !== 200 ||
    volunteerTaskList.payload?.data?.some((task) => task.id === teamReminderTaskId)) {
  throw new Error("Team-assigned reminder targeted a team member who cannot read that task.");
}
console.log("TEAM_ASSIGNED_FOLLOWUP_REMINDER_RECIPIENT_SCOPE_PASSED");

const reminderControlContactCapture = await api(workerCookie, "/api/v1/contacts", "POST", {
  first_name: "Reminder",
  last_name: "Control",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-reminder-test" },
}, "qa-reminder-control-contact-" + runId);
if (reminderControlContactCapture.status !== 201 || !reminderControlContactCapture.payload?.data?.id) {
  throw new Error("Could not create the reminder-control contact fixture.");
}
const reminderControlContactId = reminderControlContactCapture.payload.data.id;
const revokedReminderUser = await insertUser(null, "revoked-reminder", admin.profileId);
const revokedReminderRole = await api(adminCookie, "/api/v1/staff/roles", "POST", {
  target_profile_id: revokedReminderUser.profileId,
  role_code: "field_worker",
  reason: "Synthetic acceptance creates a role assignment that is revoked before due-reminder processing.",
});
if (revokedReminderRole.status !== 201 || !revokedReminderRole.payload?.data?.id) {
  throw new Error("Could not create the revoked-role reminder fixture: " + revokedReminderRole.status + " " + JSON.stringify(revokedReminderRole.payload));
}
const revokedReminderRoleId = revokedReminderRole.payload.data.id;
const revokedReminderContactAssignment = await api(adminCookie, "/api/v1/contacts/" + reminderControlContactId + "/assign", "POST", {
  assignee_profile_id: revokedReminderUser.profileId,
  reason: "Explicitly assign the reminder fixture before revoking its role.",
});
if (revokedReminderContactAssignment.status !== 201) {
  throw new Error("Could not assign reminder fixture to the soon-to-be-revoked staff member.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const revokedAssigneeTaskCreate = await api(adminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: reminderControlContactId,
  assignee_profile_id: revokedReminderUser.profileId,
  priority: 2,
  due_at: new Date(Date.now() - 10_000).toISOString(),
  task_note: "Synthetic revoked-assignee reminder exclusion fixture",
}, "qa-revoked-reminder-" + runId);
if (revokedAssigneeTaskCreate.status !== 201 || !revokedAssigneeTaskCreate.payload?.data?.id) {
  throw new Error("Could not create the revoked-assignee follow-up fixture before role revocation: " + revokedAssigneeTaskCreate.status + " " + JSON.stringify(revokedAssigneeTaskCreate.payload));
}
const revokedAssigneeTaskId = revokedAssigneeTaskCreate.payload.data.id;
const revokedReminderRoleResult = await api(
  adminCookie,
  "/api/v1/staff/roles/" + revokedReminderRoleId,
  "DELETE",
  { reason: "Synthetic acceptance verifies revoked staff cannot receive scheduled reminders." },
);
if (revokedReminderRoleResult.status !== 200) {
  throw new Error("Could not revoke the reminder fixture role before scheduled processing.");
}

const scheduledReminderForRevokedAssignee = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
const revokedAssigneeReminderCount = (await d1(
  "SELECT COUNT(*) AS count FROM staff_notification WHERE target_type='followup_task' AND target_id=? AND category='system'",
  [revokedAssigneeTaskId],
))[0]?.count;
if (scheduledReminderForRevokedAssignee.due_tasks_found !== 0 ||
    scheduledReminderForRevokedAssignee.notifications_created !== 0 ||
    Number(revokedAssigneeReminderCount) !== 0) {
  throw new Error("Scheduled follow-up processor notified a user whose role assignment had been revoked.");
}

const inactiveReminderUser = await insertUser("field_worker", "inactive-reminder", admin.profileId);
const inactiveReminderContactAssignment = await api(adminCookie, "/api/v1/contacts/" + reminderControlContactId + "/assign", "POST", {
  assignee_profile_id: inactiveReminderUser.profileId,
  reason: "Explicitly assign reminder fixture before account deactivation.",
});
if (inactiveReminderContactAssignment.status !== 201) {
  throw new Error("Could not assign reminder fixture to the soon-to-be-inactive staff member.");
}
await new Promise((resolve) => setTimeout(resolve, 1100));
const inactiveAssigneeTaskCreate = await api(adminCookie, "/api/v1/followup/tasks", "POST", {
  contact_id: reminderControlContactId,
  assignee_profile_id: inactiveReminderUser.profileId,
  priority: 2,
  due_at: new Date(Date.now() - 10_000).toISOString(),
  task_note: "Synthetic inactive-assignee reminder exclusion fixture",
}, "qa-inactive-reminder-" + runId);
if (inactiveAssigneeTaskCreate.status !== 201 || !inactiveAssigneeTaskCreate.payload?.data?.id) {
  throw new Error("Could not create the inactive-assignee follow-up fixture before deactivation: " + inactiveAssigneeTaskCreate.status + " " + JSON.stringify(inactiveAssigneeTaskCreate.payload));
}
const inactiveAssigneeTaskId = inactiveAssigneeTaskCreate.payload.data.id;
const inactiveReminderAt = new Date().toISOString();
await d1(
  "UPDATE staff_profile SET account_status='inactive',deactivated_at=?,account_status_changed_by=?,account_status_changed_branch_id=?,account_status_reason=?,updated_at=? WHERE id=?",
  [inactiveReminderAt, admin.profileId, branchId, "Synthetic acceptance deactivates this account to verify reminder suppression.", inactiveReminderAt, inactiveReminderUser.profileId],
);
const scheduledReminderForInactiveAssignee = await processDueFollowupReminders(
  { DB: scheduledReminderDb },
  Date.now(),
);
const inactiveAssigneeReminderCount = (await d1(
  "SELECT COUNT(*) AS count FROM staff_notification WHERE target_type='followup_task' AND target_id=? AND category='system'",
  [inactiveAssigneeTaskId],
))[0]?.count;
if (scheduledReminderForInactiveAssignee.due_tasks_found !== 0 ||
    scheduledReminderForInactiveAssignee.notifications_created !== 0 ||
    Number(inactiveAssigneeReminderCount) !== 0) {
  throw new Error("Scheduled follow-up processor notified an inactive staff profile.");
}

const scheduledReminderRows = await d1(
  "SELECT id,branch_id,recipient_user_id,category,target_type,target_id,idempotency_key FROM staff_notification WHERE target_type='followup_task' AND target_id=? AND category='system' ORDER BY created_at,id",
  [scheduledReminderTaskId],
);
const teamLeaderReminderInbox = await api(teamLeaderCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
const teamLeaderTeamReminderNotification = (teamLeaderReminderInbox.payload?.data?.notifications ?? []).find((notice) =>
  notice.target_id === teamReminderTaskId && notice.category === "system");
const volunteerTeamReminderInbox = await api(followupVolunteerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
const volunteerTeamReminderNotification = (volunteerTeamReminderInbox.payload?.data?.notifications ?? []).find((notice) =>
  notice.target_id === teamReminderTaskId && notice.category === "system");
const workerReminderRows = scheduledReminderRows.filter((row) => row.recipient_user_id === worker.userId);
const volunteerReminderRows = scheduledReminderRows.filter((row) => row.recipient_user_id === followupVolunteer.userId);
const scheduledReminderDebug = {
  firstRun: scheduledReminderFirstRun,
  replay: scheduledReminderReplay,
  afterReschedule: scheduledReminderAfterReschedule,
  afterContactHandoff: scheduledReminderAfterReassignment,
  teamReminder: scheduledTeamReminder,
  revokedAssignee: scheduledReminderForRevokedAssignee,
  inactiveAssignee: scheduledReminderForInactiveAssignee,
  rows: scheduledReminderRows,
  workerRows: workerReminderRows.length,
  volunteerRows: volunteerReminderRows.length,
  task: await d1("SELECT assignee_user_id, team_id, due_at, status FROM followup_task WHERE id=?", [scheduledReminderTaskId]),
};
console.log("SCHEDULED_REMINDER_ACCEPTANCE_DIAGNOSTICS", JSON.stringify(scheduledReminderDebug));
if (scheduledReminderRows.length !== 3 || workerReminderRows.length !== 1 ||
    volunteerReminderRows.length !== 2 ||
    scheduledReminderRows.some((row) => row.branch_id !== branchId ||
      row.target_type !== "followup_task" || row.category !== "system") ||
    new Set(scheduledReminderRows.map((row) => row.idempotency_key)).size !== 3) {
  throw new Error("Scheduled reminders did not follow due-time and current-assignee idempotency boundaries.");
}
console.log("SCHEDULED_FOLLOWUP_REMINDER_IDEMPOTENCY_RESCHEDULE_AND_REASSIGNMENT_PASSED");

const inbox = await api(workerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
if (inbox.status !== 200) throw new Error("Worker notification inbox failed: " + inbox.status + " " + JSON.stringify(inbox.payload));
const workerNotifications = inbox.payload?.data?.notifications ?? [];
const followupNotification = workerNotifications.find((notice) => notice.target_id === followupTaskId);
if (!followupNotification) throw new Error("Follow-up assignment notification was not present in the assigned worker inbox");
const scheduledReminderNotification = workerNotifications.find((notice) =>
  notice.target_id === scheduledReminderTaskId && notice.category === "system");
if (!scheduledReminderNotification) {
  throw new Error("Scheduled due reminder was not present in the current assignee's in-app inbox.");
}
const volunteerInbox = await api(followupVolunteerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
const volunteerNotifications = volunteerInbox.payload?.data?.notifications ?? [];
const reassignedReminderNotification = volunteerNotifications.find((notice) =>
  notice.target_id === scheduledReminderTaskId && notice.category === "system");
if (volunteerInbox.status !== 200 || !reassignedReminderNotification) {
  throw new Error("The new assignee did not receive the due reminder in their own in-app inbox.");
}
const adminInbox = await api(adminCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
if (adminInbox.status !== 200 ||
    (adminInbox.payload?.data?.notifications ?? []).some((notice) =>
      notice.id === followupNotification.id || notice.id === scheduledReminderNotification.id ||
      notice.id === reassignedReminderNotification.id)) {
  throw new Error("Notification inbox exposed a worker notification to another staff member");
}
const readNotice = await api(workerCookie, "/api/v1/notifications/" + followupNotification.id + "/read", "POST", { branch_id: branchId });
if (readNotice.status !== 200 || readNotice.payload?.data?.updated !== true) throw new Error("Recipient could not mark their notification as read");
const crossReadNotice = await api(adminCookie, "/api/v1/notifications/" + followupNotification.id + "/read", "POST", { branch_id: branchId });
if (crossReadNotice.status !== 200 || crossReadNotice.payload?.data?.updated !== false) throw new Error("A different staff member was able to mark another recipient's notification as read");
const readAll = await api(workerCookie, "/api/v1/notifications/read-all", "POST", { branch_id: branchId });
if (readAll.status !== 200) throw new Error("Recipient could not mark all notifications as read");
const inboxAfterReadAll = await api(workerCookie, "/api/v1/notifications?branch_id=" + branchId + "&limit=50");
if (inboxAfterReadAll.payload?.data?.unread_count !== 0) throw new Error("Notification unread count did not reach zero after read-all");



const authenticatedSessionResponse = await fetchWithTimeout(workerUrl + "/api/auth/get-session", {
  headers: { origin, cookie: adminCookie },
});
const authenticatedSessionPayload = await authenticatedSessionResponse.json().catch(() => null);
if (authenticatedSessionResponse.status !== 200 ||
    authenticatedSessionPayload?.user?.id !== admin.userId ||
    !authenticatedSessionPayload?.session?.id) {
  throw new Error("Authenticated Better Auth session retrieval failed.");
}
console.log("AUTHENTICATED_SESSION_RETRIEVAL_PASSED");

// Exercise Better Auth's deferred refresh contract against the real temporary D1 session.
const adminSessionId = authenticatedSessionPayload.session.id;
const refreshDueExpiry = Date.now() + 5 * 24 * 60 * 60 * 1000;
await d1("UPDATE session SET expiresAt=? WHERE id=?", [refreshDueExpiry, adminSessionId]);
const sessionNeedsRefreshResponse = await fetchWithTimeout(workerUrl + "/api/auth/get-session", {
  headers: { origin, cookie: adminCookie },
});
const sessionNeedsRefreshPayload = await sessionNeedsRefreshResponse.json().catch(() => null);
const sessionAfterRead = (await d1("SELECT expiresAt FROM session WHERE id=?", [adminSessionId]))[0];
if (sessionNeedsRefreshResponse.status !== 200 ||
    sessionNeedsRefreshPayload?.needsRefresh !== true ||
    Number(sessionAfterRead?.expiresAt) !== refreshDueExpiry) {
  throw new Error("Deferred session refresh GET did not remain read-only and report needsRefresh.");
}
const sessionRefreshResponse = await fetchWithTimeout(workerUrl + "/api/auth/get-session", {
  method: "POST",
  headers: { origin, cookie: adminCookie, "content-type": "application/json" },
  body: JSON.stringify({}),
});
const sessionRefreshPayload = await sessionRefreshResponse.json().catch(() => null);
const refreshedSessionRow = (await d1(
  "SELECT expiresAt,updatedAt FROM session WHERE id=?",
  [adminSessionId],
))[0];
const refreshedSetCookies = typeof sessionRefreshResponse.headers.getSetCookie === "function"
  ? sessionRefreshResponse.headers.getSetCookie()
  : [sessionRefreshResponse.headers.get("set-cookie") || ""];
const refreshedAdminCookie = refreshedSetCookies.map((value) => value.split(";", 1)[0]).filter(Boolean).join("; ");
if (sessionRefreshResponse.status !== 200 ||
    sessionRefreshPayload?.session?.id !== adminSessionId ||
    Number(refreshedSessionRow?.expiresAt) <= refreshDueExpiry ||
    !refreshedAdminCookie.includes("session_token=")) {
  throw new Error("Deferred session refresh POST did not extend the session and issue a replacement cookie.");
}
adminCookie = refreshedAdminCookie;
console.log("DEFERRED_SESSION_REFRESH_PASSED");



// Exercise a genuine first-login password gate and prove that the old credential is no longer valid.
const firstLoginCookie = await signIn(firstLoginUser, "First-login Field Worker");
const firstLoginSessionResponse = await fetchWithTimeout(workerUrl + "/api/v1/me", {
  headers: { origin, cookie: firstLoginCookie },
});
const firstLoginSessionPayload = await firstLoginSessionResponse.json().catch(() => null);
if (firstLoginSessionResponse.status !== 200 ||
    firstLoginSessionPayload?.data?.must_change_password !== true ||
    !Array.isArray(firstLoginSessionPayload?.data?.branches) ||
    firstLoginSessionPayload.data.branches.length !== 0) {
  throw new Error("First-login session hydration did not preserve the forced-password-change state.");
}
const firstLoginProtectedRead = await api(
  firstLoginCookie,
  "/api/v1/notifications?branch_id=" + branchId + "&limit=50",
);
if (firstLoginProtectedRead.status !== 403 ||
    firstLoginProtectedRead.payload?.error?.code !== "BRANCH_NOT_AUTHORIZED") {
  throw new Error("First-login account was not blocked from branch-scoped staff operations before password replacement: HTTP " +
    firstLoginProtectedRead.status + " code=" + (firstLoginProtectedRead.payload?.error?.code ?? "unexpected_response"));
}
const firstLoginPassword = "PcgQa-First-" + randomBytes(18).toString("base64url") + "-9!aA";
const firstLoginChange = await api(firstLoginCookie, "/api/v1/auth/password/change", "POST", {
  password: firstLoginPassword,
});
if (firstLoginChange.status !== 200 ||
    firstLoginChange.payload?.data?.password_changed !== true ||
    firstLoginChange.payload?.data?.must_change_password !== false) {
  throw new Error("Forced first-login password change failed: " + firstLoginChange.status + " " + JSON.stringify(firstLoginChange.payload));
}
const firstLoginState = (await d1(
  "SELECT must_change_password,password_setup_expires_at FROM staff_profile WHERE id=?",
  [firstLoginUser.profileId],
))[0];
if (Number(firstLoginState?.must_change_password) !== 0 || firstLoginState?.password_setup_expires_at !== null) {
  throw new Error("Forced first-login password gate was not cleared after password replacement.");
}
await waitForSignInRateLimitSlot();
const firstLoginOldAttempt = await fetchWithTimeout(workerUrl + "/api/auth/sign-in/email", {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ email: firstLoginUser.email, password: firstLoginUser.password, rememberMe: false }),
});
if (firstLoginOldAttempt.status !== 401) {
  throw new Error("Old first-login credential was not rejected after password change: " + firstLoginOldAttempt.status);
}
const firstLoginUpdatedCookie = await signIn(
  { ...firstLoginUser, password: firstLoginPassword },
  "First-login replacement credential",
);
const firstLoginUpdatedMe = await api(firstLoginUpdatedCookie, "/api/v1/me");
if (firstLoginUpdatedMe.status !== 200 || firstLoginUpdatedMe.payload?.ok !== true) {
  throw new Error("Replacement first-login credential could not establish an authenticated staff session.");
}
console.log("FORCED_FIRST_PASSWORD_CHANGE_PASSED");

// A reset request for an Admin/Pastor must not be reviewed by that same identity.
const selfResetRequest = await fetchWithTimeout(workerUrl + "/api/v1/auth/password-reset-requests", {
  method: "POST",
  headers: {
    origin,
    "content-type": "application/json",
    "cf-connecting-ip": "192.0.2.24",
  },
  body: JSON.stringify({ email: admin.email }),
});
const selfResetBody = await selfResetRequest.json().catch(() => null);
if (selfResetRequest.status !== 200 || selfResetBody?.ok !== true) {
  throw new Error("Admin/Pastor self-reset request was not accepted through the generic recovery response.");
}
const selfPendingList = await api(adminCookie, "/api/v1/admin/password-reset-requests");
const selfPending = selfPendingList.payload?.data?.find((item) => item.email === admin.email);
if (selfPendingList.status !== 200 || !selfPending?.id) {
  throw new Error("Admin/Pastor self-reset request was not listed for independent review.");
}
const selfApprovalAttempt = await api(
  adminCookie,
  "/api/v1/admin/password-reset-requests/" + selfPending.id + "/approve",
  "POST",
  {
    branch_id: branchId,
    reason: "A self-review attempt must be blocked by the Worker authorization boundary.",
  },
);
if (selfApprovalAttempt.status !== 403 ||
    selfApprovalAttempt.payload?.error?.code !== "RESET_SELF_REVIEW_FORBIDDEN") {
  throw new Error("The Worker did not reject password-reset self-approval.");
}
const selfReviewState = (await d1(
  "SELECT status FROM staff_password_reset_request WHERE id=?",
  [selfPending.id],
))[0];
const adminPasswordGate = (await d1(
  "SELECT must_change_password FROM staff_profile WHERE id=?",
  [admin.profileId],
))[0];
const adminSessionAfterSelfReview = await api(adminCookie, "/api/v1/me");
if (selfReviewState?.status !== "pending" ||
    Number(adminPasswordGate?.must_change_password) !== 0 ||
    adminSessionAfterSelfReview.status !== 200) {
  throw new Error("Rejected password-reset self-review changed the target credentials or session.");
}
const independentReviewerSession = await api(elevationTargetCookie, "/api/v1/me");
if (independentReviewerSession.status !== 200 || independentReviewerSession.payload?.ok !== true) {
  throw new Error("The independent Admin/Pastor reviewer session is not active: " +
    independentReviewerSession.status + " " + JSON.stringify(independentReviewerSession.payload));
}
const independentDenial = await api(
  elevationTargetCookie,
  "/api/v1/admin/password-reset-requests/" + selfPending.id + "/deny",
  "POST",
  {
    branch_id: branchId,
    reason: "A separate active Admin/Pastor independently reviewed the synthetic self-reset request.",
  },
);
if (independentDenial.status !== 200 || independentDenial.payload?.data?.status !== "denied") {
  throw new Error("A separate Admin/Pastor could not independently deny the self-reset request: " +
    independentDenial.status + " " + JSON.stringify(independentDenial.payload));
}
console.log("PASSWORD_RESET_SELF_REVIEW_BLOCKED_PASSED");

// Exercise the complete staff-request -> Admin/Pastor approval -> one-time credential -> forced-change flow.
const resetTargetCookie = await signIn(resetTarget, "Password-reset target");
const resetRequestResponse = await fetchWithTimeout(workerUrl + "/api/v1/auth/password-reset-requests", {
  method: "POST",
  headers: {
    origin,
    "content-type": "application/json",
    "cf-connecting-ip": "192.0.2.23",
  },
  body: JSON.stringify({ email: resetTarget.email }),
});
const resetRequestPayload = await resetRequestResponse.json().catch(() => null);
if (resetRequestResponse.status !== 200 || resetRequestPayload?.ok !== true) {
  throw new Error("Staff password-reset request failed: " + resetRequestResponse.status + " " + JSON.stringify(resetRequestPayload));
}
const duplicateResetResponse = await fetchWithTimeout(workerUrl + "/api/v1/auth/password-reset-requests", {
  method: "POST",
  headers: {
    origin,
    "content-type": "application/json",
    "cf-connecting-ip": "192.0.2.25",
  },
  body: JSON.stringify({ email: resetTarget.email }),
});
const duplicateResetPayload = await duplicateResetResponse.json().catch(() => null);
if (duplicateResetResponse.status !== 200 ||
    duplicateResetPayload?.message !== resetRequestPayload?.message) {
  throw new Error("Repeated password-reset request did not preserve the generic non-enumerating response.");
}
const pendingResetList = await api(adminCookie, "/api/v1/admin/password-reset-requests");
if (pendingResetList.status !== 200 || !Array.isArray(pendingResetList.payload?.data)) {
  throw new Error("Admin/Pastor could not list pending password-reset requests.");
}
const pendingReset = pendingResetList.payload.data.find((item) => item.email === resetTarget.email);
if (!pendingReset?.id) throw new Error("Staff password-reset request was not visible to the Admin/Pastor.");
const resetApproval = await api(
  adminCookie,
  "/api/v1/admin/password-reset-requests/" + pendingReset.id + "/approve",
  "POST",
  {
    branch_id: branchId,
    reason: "Synthetic acceptance verifies the approved password recovery lifecycle.",
  },
);
const temporaryPassword = resetApproval.payload?.data?.temporary_password;
if (resetApproval.status !== 200 ||
    resetApproval.payload?.data?.status !== "approved" ||
    typeof temporaryPassword !== "string" ||
    resetApproval.payload?.data?.temporary_password_sent !== false ||
    resetApproval.payload?.data?.manual_handoff_required !== true ||
    resetApproval.payload?.data?.must_change_password !== true) {
  throw new Error("Admin/Pastor password-reset approval failed or returned an unsafe handoff result: HTTP " +
    resetApproval.status + " code=" + (resetApproval.payload?.error?.code ?? "unexpected_response"));
}
const resetOldSession = await api(resetTargetCookie, "/api/v1/me");
if (resetOldSession.status !== 401) {
  throw new Error("Password reset did not revoke the target staff member's pre-existing session.");
}
await waitForSignInRateLimitSlot();
const resetOldCredentialAttempt = await fetchWithTimeout(workerUrl + "/api/auth/sign-in/email", {
  method: "POST",
  headers: { origin, "content-type": "application/json" },
  body: JSON.stringify({ email: resetTarget.email, password: resetTarget.password, rememberMe: false }),
});
if (resetOldCredentialAttempt.status !== 401) {
  throw new Error("Old password was not rejected after Admin/Pastor reset: " + resetOldCredentialAttempt.status);
}
const temporaryCookie = await signIn(
  { ...resetTarget, password: temporaryPassword },
  "Admin-approved temporary password",
);
const resetPassword = "PcgQa-Reset-" + randomBytes(18).toString("base64url") + "-9!aA";
const resetPasswordChange = await api(temporaryCookie, "/api/v1/auth/password/change", "POST", {
  password: resetPassword,
});
if (resetPasswordChange.status !== 200 ||
    resetPasswordChange.payload?.data?.password_changed !== true ||
    resetPasswordChange.payload?.data?.must_change_password !== false) {
  throw new Error("Admin-approved temporary password could not be replaced: " +
    resetPasswordChange.status + " " + JSON.stringify(resetPasswordChange.payload));
}
const resetTargetState = (await d1(
  "SELECT must_change_password,password_setup_expires_at FROM staff_profile WHERE id=?",
  [resetTarget.profileId],
))[0];
const resetRequestState = (await d1(
  "SELECT status FROM staff_password_reset_request WHERE id=?",
  [pendingReset.id],
))[0];
const resetAuditEvents = await d1(
  "SELECT event_type FROM staff_password_reset_audit WHERE request_id=? ORDER BY created_at",
  [pendingReset.id],
);
if (Number(resetTargetState?.must_change_password) !== 0 ||
    resetTargetState?.password_setup_expires_at !== null ||
    resetRequestState?.status !== "completed" ||
    !["requested", "approved", "reset_completed"].every((eventType) =>
      resetAuditEvents.some((row) => row.event_type === eventType))) {
  throw new Error("Password-reset completion, forced-change flag or audit history did not persist correctly.");
}
const resetUpdatedCookie = await signIn(
  { ...resetTarget, password: resetPassword },
  "Password-reset replacement credential",
);
const resetUpdatedMe = await api(resetUpdatedCookie, "/api/v1/me");
if (resetUpdatedMe.status !== 200 || resetUpdatedMe.payload?.ok !== true) {
  throw new Error("Replacement password could not establish a staff session after recovery.");
}
console.log("ADMIN_APPROVED_PASSWORD_RESET_AND_FORCED_CHANGE_PASSED");

// A successful UI logout must be backed by server-side session revocation.
const signOutResponse = await fetchWithTimeout(workerUrl + "/api/auth/sign-out", {
  method: "POST",
  headers: { origin, cookie: resetUpdatedCookie, "content-type": "application/json" },
  body: JSON.stringify({}),
});
if (!signOutResponse.ok) {
  throw new Error("Better Auth server sign-out failed: " + signOutResponse.status + " " + await signOutResponse.text());
}
const afterSignOut = await api(resetUpdatedCookie, "/api/v1/me");
if (afterSignOut.status !== 401) {
  throw new Error("Server-confirmed sign-out did not revoke the authenticated session.");
}

console.log("SERVER_CONFIRMED_SIGN_OUT_PASSED");

// Exercise retained team and membership administration through the Worker routes
// used by the staff workspace, including audited membership and coverage changes.
const createdTeam = await api(adminCookie, "/api/v1/teams", "POST", {
  branch_id: branchId,
  name: "QA Acceptance Team " + runId,
  description: "Temporary API acceptance team",
});
if (createdTeam.status !== 201 || !createdTeam.payload?.data?.id) {
  throw new Error("Admin/Pastor could not create a team through the staff API: HTTP " +
    createdTeam.status + " code=" + (createdTeam.payload?.error?.code ?? "unexpected_response"));
}
const managedTeamId = createdTeam.payload.data.id;
const nonLeaderMembership = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: worker.profileId, membership_role: "leader" },
);
if (nonLeaderMembership.status !== 409 ||
    nonLeaderMembership.payload?.error?.code !== "TEAM_LEADER_ROLE_REQUIRED") {
  throw new Error("A non-Team-Leader account must receive a clear 409 response instead of a server error when selected as a team leader.");
}
const nonLeaderMembershipCount = await d1(
  "SELECT COUNT(*) AS count FROM staff_team_membership WHERE team_id=? AND staff_profile_id=? AND revoked_at IS NULL",
  [managedTeamId, worker.profileId],
);
if (Number(nonLeaderMembershipCount[0]?.count) !== 0) {
  throw new Error("A non-Team-Leader account was incorrectly added with leader membership.");
}

const nonLeaderMemberAdd = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: worker.profileId, membership_role: "member" },
);
if (nonLeaderMemberAdd.status !== 201 || !nonLeaderMemberAdd.payload?.data?.id) {
  throw new Error("A valid non-leader team member could not be added before testing leader promotion.");
}
const nonLeaderMembershipId = nonLeaderMemberAdd.payload.data.id;
const nonLeaderCreateAudit = await d1(
  "SELECT action FROM team_management_audit WHERE target_id=? AND action='team.member.added'",
  [nonLeaderMembershipId],
);
if (nonLeaderCreateAudit.length !== 1) {
  throw new Error("A persisted team membership must have exactly one team.member.added audit record.");
}
const duplicateNonLeaderAdd = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: worker.profileId, membership_role: "member" },
);
if (duplicateNonLeaderAdd.status !== 409 ||
    duplicateNonLeaderAdd.payload?.error?.code !== "TEAM_MEMBER_ALREADY_ACTIVE") {
  throw new Error("A repeated active team membership was not rejected with a clear conflict.");
}
const duplicateCreateAudit = await d1(
  "SELECT action FROM team_management_audit WHERE target_id=? AND action='team.member.added'",
  [nonLeaderMembershipId],
);
if (duplicateCreateAudit.length !== 1) {
  throw new Error("A duplicate membership request created a second membership audit record.");
}
const nonLeaderPromotion = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members/" + nonLeaderMembershipId + "?branch_id=" + branchId,
  "PATCH",
  { membership_role: "leader" },
);
if (nonLeaderPromotion.status !== 409 ||
    nonLeaderPromotion.payload?.error?.code !== "TEAM_LEADER_ROLE_REQUIRED") {
  throw new Error("A non-Team-Leader account must not be promoted through the membership role-update endpoint: " +
    nonLeaderPromotion.status + " " + JSON.stringify(nonLeaderPromotion.payload));
}
const nonLeaderPromotionState = await d1(
  "SELECT membership_role FROM staff_team_membership WHERE id=?",
  [nonLeaderMembershipId],
);
if (nonLeaderPromotionState[0]?.membership_role !== "member") {
  throw new Error("Rejected Team Leader promotion changed the existing membership role.");
}
const nonLeaderPromotionAudit = await d1(
  "SELECT action FROM team_management_audit WHERE target_id=? ORDER BY created_at",
  [nonLeaderMembershipId],
);
if (nonLeaderPromotionAudit.some((item) => item.action === "team.member.role_changed")) {
  throw new Error("Rejected Team Leader promotion incorrectly emitted a role-changed audit event.");
}
const nonLeaderMembershipRevokes = await Promise.all([
  api(
    adminCookie,
    "/api/v1/teams/" + managedTeamId + "/members/" + nonLeaderMembershipId + "/revoke?branch_id=" + branchId,
    "POST",
  ),
  api(
    adminCookie,
    "/api/v1/teams/" + managedTeamId + "/members/" + nonLeaderMembershipId + "/revoke?branch_id=" + branchId,
    "POST",
  ),
]);
const successfulRevokes = nonLeaderMembershipRevokes.filter((result) => result.status === 200);
const duplicateRevokes = nonLeaderMembershipRevokes.filter((result) =>
  result.status === 404 ||
  (result.status === 409 && result.payload?.error?.code === "TEAM_MEMBER_REVOKE_CONFLICT"),
);
if (successfulRevokes.length !== 1 || duplicateRevokes.length !== 1 ||
    nonLeaderMembershipRevokes.some((result) => ![200, 404, 409].includes(result.status))) {
  throw new Error("Concurrent team membership revocations must yield one successful transition and one safe conflict: " +
    JSON.stringify(nonLeaderMembershipRevokes.map((result) => ({ status: result.status, code: result.payload?.error?.code }))));
}
const nonLeaderMembershipFinalState = await d1(
  "SELECT revoked_at FROM staff_team_membership WHERE id=?",
  [nonLeaderMembershipId],
);
const nonLeaderMembershipFinalAudit = await d1(
  "SELECT action FROM team_management_audit WHERE target_id=? ORDER BY created_at",
  [nonLeaderMembershipId],
);
if (!nonLeaderMembershipFinalState[0]?.revoked_at ||
    nonLeaderMembershipFinalAudit.map((item) => item.action).join(",") !== "team.member.added,team.member.revoked") {
  throw new Error("The non-leader membership revocation did not preserve one creation and one revocation audit record.");
}
const listedTeams = await api(adminCookie, "/api/v1/teams?branch_id=" + branchId);
if (listedTeams.status !== 200 ||
    !(listedTeams.payload?.data?.teams ?? []).some((team) => team.id === managedTeamId)) {
  throw new Error("Created team did not appear in the authenticated team directory.");
}
// The schema-31 trigger requires an active team_leader role assignment
// before a membership can be promoted from member to leader. Use the
// already-authorized synthetic Team Leader account for this lifecycle.
const memberAdd = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: teamLeader.profileId, membership_role: "member" },
);
if (memberAdd.status !== 201 || !memberAdd.payload?.data?.id) {
  throw new Error("Admin/Pastor could not add an active branch staff member to a team.");
}
const managedMembershipId = memberAdd.payload.data.id;
const memberRoleUpdate = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members/" + managedMembershipId + "?branch_id=" + branchId,
  "PATCH",
  { membership_role: "leader" },
);
if (memberRoleUpdate.status !== 200 || memberRoleUpdate.payload?.data?.membership_role !== "leader") {
  throw new Error(
    "Team membership role update did not persist: HTTP " +
      memberRoleUpdate.status + " " + JSON.stringify(memberRoleUpdate.payload),
  );
}
const memberRevoke = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members/" + managedMembershipId + "/revoke?branch_id=" + branchId,
  "POST",
);
if (memberRevoke.status !== 200) throw new Error("Team membership revocation failed.");
const membershipAudit = await d1(
  "SELECT action FROM team_management_audit WHERE target_id=? ORDER BY created_at",
  [managedMembershipId],
);
const membershipState = (await d1(
  "SELECT revoked_at FROM staff_team_membership WHERE id=?",
  [managedMembershipId],
))[0];
if (!membershipState?.revoked_at ||
    !["team.member.added", "team.member.role_changed", "team.member.revoked"].every((action) =>
      membershipAudit.some((item) => item.action === action))) {
  throw new Error("Team membership history or audit trail was not preserved after revocation.");
}
const sourceLeaderMembership = await api(
  adminCookie,
  "/api/v1/teams/" + managedTeamId + "/members?branch_id=" + branchId,
  "POST",
  { staff_profile_id: teamLeader.profileId, membership_role: "leader" },
);
if (sourceLeaderMembership.status !== 201 || !sourceLeaderMembership.payload?.data?.id) {
  throw new Error("Could not restore an eligible source-team leader for the handover acceptance fixture.");
}

console.log("TEAM_AND_MEMBERSHIP_ADMINISTRATION_PASSED");

// Verify that deactivation cannot orphan live responsibilities, then exercise
// the full branch-scoped, audited transfer transaction.
const handoverSourceTeamId = managedTeamId;
const handoverTargetTeamId = teamId;
const handoverContactCapture = await api(workerCookie, "/api/v1/contacts", "POST", {
  first_name: "Handover",
  last_name: "Acceptance",
  preferred_name: null,
  phone_e164: null,
  email: null,
  age_range: null,
  preferred_language: null,
  source_metadata: { device_type: "automated-test" },
}, "qa-handover-contact-" + runId);
if (handoverContactCapture.status !== 201 || !handoverContactCapture.payload?.data?.id) {
  throw new Error("Could not create the synthetic contact for team-handover acceptance: " +
    handoverContactCapture.status + " " + JSON.stringify(handoverContactCapture.payload));
}
const handoverContactId = handoverContactCapture.payload.data.id;
const handoverNow = new Date().toISOString();
const handoverEventId = randomUUID();
const handoverEventStart = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
const handoverEventEnd = new Date(Date.now() + 25 * 60 * 60_000).toISOString();
const handoverReason = "Authenticated acceptance verifies a full team handover transaction.";
const handoverContactAssignmentId = randomUUID();
await d1(
  "INSERT INTO contact_assignment(id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,starts_at,reason,created_at) " +
    "VALUES(?,?,?,?,?,?,?,?,?)",
  [handoverContactAssignmentId, handoverContactId, branchId, null, handoverSourceTeamId, admin.userId, handoverNow, "Initial synthetic team assignment for handover.", handoverNow],
);
const handoverTaskId = randomUUID();
await d1(
  "INSERT INTO followup_task(id,contact_id,branch_id,team_id,priority,due_at,status,task_note,created_by,created_at,updated_at) " +
    "VALUES(?,?,?,?,3,?,'open','Synthetic task for team handover acceptance.',?,?,?)",
  [handoverTaskId, handoverContactId, branchId, handoverSourceTeamId, new Date(Date.now() + 48 * 60 * 60_000).toISOString(), admin.userId, handoverNow, handoverNow],
);
const individuallyAssignedTaskId = randomUUID();
await d1(
  "INSERT INTO followup_task(id,contact_id,branch_id,assignee_user_id,team_id,priority,due_at,status,task_note,created_by,created_at,updated_at) " +
    "VALUES(?,?,?,?,NULL,3,?,'in_progress','Individually assigned task must remain with its staff owner during team handover.',?,?,?)",
  [individuallyAssignedTaskId, handoverContactId, branchId, worker.userId, new Date(Date.now() + 72 * 60 * 60_000).toISOString(), admin.userId, handoverNow, handoverNow],
);
const eventRegistrationField = ["registration", "state"].join("_");
const eventCapacityField = ["capa", "city"].join("");
const handoverEventInsertSql =
  "INSERT INTO event(id,branch_id,title,description,starts_at,ends_at,timezone,location," +
  eventCapacityField + "," + eventRegistrationField +
  ",visibility,status,transport_enabled,created_by,created_at,updated_at,last_modified_by) " +
  "VALUES(?,?,?,NULL,?,?,'Africa/Accra','Synthetic QA',NULL,'closed','staff','published',0,?,?,?,?)";
await d1(handoverEventInsertSql, [
  handoverEventId, branchId, "Synthetic Team Handover Event", handoverEventStart,
  handoverEventEnd, admin.userId, handoverNow, handoverNow, admin.userId,
]);
const handoverEventAssignmentId = randomUUID();
await d1(
  "INSERT INTO event_team_assignment(id,event_id,branch_id,team_id,assignment_role,assigned_by,starts_at,created_at) " +
    "VALUES(?,?,?,?,'support',?,?,?)",
  [handoverEventAssignmentId, handoverEventId, branchId, handoverSourceTeamId, admin.userId, handoverNow, handoverNow],
);

const directDeactivationAttempt = await api(
  adminCookie,
  "/api/v1/teams/" + handoverSourceTeamId + "?branch_id=" + branchId,
  "PATCH",
  { is_active: false },
);
const directDeactivationBlockedBy = directDeactivationAttempt.payload?.error?.code;
if (directDeactivationAttempt.status !== 409 ||
    !["TEAM_HAS_ACTIVE_MEMBERS", "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS",
      "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS", "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS"].includes(directDeactivationBlockedBy)) {
  throw new Error("A team with active operational dependencies was deactivated without the handover workflow: " +
    directDeactivationAttempt.status + " " + JSON.stringify(directDeactivationAttempt.payload));
}

const handoverMember = sourceLeaderMembership;

const handoverResult = await api(
  adminCookie,
  "/api/v1/teams/" + handoverSourceTeamId + "/handover?branch_id=" + branchId,
  "POST",
  {
    target_team_id: handoverTargetTeamId,
    reason: handoverReason,
    confirm_end_memberships: true,
  },
);
if (handoverResult.status !== 200 || handoverResult.payload?.data?.deactivated !== true) {
  throw new Error("The authenticated full team handover did not complete: " +
    handoverResult.status + " " + JSON.stringify(handoverResult.payload));
}

const handoverSourceState = (await d1(
  "SELECT is_active FROM team WHERE id=? AND branch_id=?",
  [handoverSourceTeamId, branchId],
))[0];
const handoverContactState = (await d1(
  "SELECT " +
    "(SELECT COUNT(*) FROM contact_assignment WHERE contact_id=? AND branch_id=? AND team_id=? AND starts_at<=? AND (ends_at IS NULL OR ends_at>?)) AS target_assignment_count, " +
    "(SELECT COUNT(*) FROM contact_assignment WHERE id=? AND ends_at IS NOT NULL AND ended_by=?) AS ended_source_assignment_count",
  [handoverContactId, branchId, handoverTargetTeamId, new Date(Date.now() + 3000).toISOString(), new Date(Date.now() + 3000).toISOString(), handoverContactAssignmentId, admin.userId],
))[0];
const handoverTaskState = (await d1(
  "SELECT team_id,assignee_user_id,status FROM followup_task WHERE id=?",
  [handoverTaskId],
))[0];
const individuallyAssignedTaskState = (await d1(
  "SELECT team_id,assignee_user_id,status FROM followup_task WHERE id=?",
  [individuallyAssignedTaskId],
))[0];
const handoverEventState = (await d1(
  "SELECT " +
    "(SELECT COUNT(*) FROM event_team_assignment WHERE event_id=? AND team_id=? AND revoked_at IS NULL) AS target_assignment_count, " +
    "(SELECT revoked_at FROM event_team_assignment WHERE id=?) AS source_revoked_at",
  [handoverEventId, handoverTargetTeamId, handoverEventAssignmentId],
))[0];
const handoverMembershipState = (await d1(
  "SELECT revoked_at FROM staff_team_membership WHERE id=?",
  [handoverMember.payload.data.id],
))[0];
const handoverAudit = await d1(
  "SELECT action,metadata FROM team_management_audit WHERE target_type='team' AND target_id=? AND action='team.handover_deactivated'",
  [handoverSourceTeamId],
);
const handoverTaskEvents = await d1(
  "SELECT event_type,details FROM followup_task_event WHERE task_id=? AND json_extract(details,'$.source')='team_handover'",
  [handoverTaskId],
);
if (Number(handoverSourceState?.is_active) !== 0 ||
    Number(handoverContactState?.target_assignment_count) !== 1 ||
    Number(handoverContactState?.ended_source_assignment_count) !== 1 ||
    handoverTaskState?.team_id !== handoverTargetTeamId ||
    handoverTaskState?.assignee_user_id !== null ||
    handoverTaskState?.status !== "open" ||
    individuallyAssignedTaskState?.team_id !== null ||
    individuallyAssignedTaskState?.assignee_user_id !== worker.userId ||
    individuallyAssignedTaskState?.status !== "in_progress" ||
    Number(handoverEventState?.target_assignment_count) !== 1 ||
    !handoverEventState?.source_revoked_at ||
    !handoverMembershipState?.revoked_at ||
    handoverAudit.length !== 1 ||
    handoverTaskEvents.length !== 1 ||
    handoverResult.payload?.data?.transferred?.contacts !== 1 ||
    handoverResult.payload?.data?.transferred?.followup_tasks !== 1 ||
    handoverResult.payload?.data?.transferred?.event_responsibilities !== 1 ||
    handoverResult.payload?.data?.ended_memberships !== 1) {
  throw new Error("Team handover did not transfer every expected responsibility and preserve its audit history.");
}
console.log("TEAM_HANDOVER_TRANSFER_AND_DEACTIVATION_PASSED");

if (process.env.PCG_SKIP_TEAM_SOFT_DELETE_ACCEPTANCE !== "1") {
  // Exercise the guarded team soft-delete endpoint after handover has ended
  // every live responsibility. The confirmation must be exact and all history
  // must remain available after the team disappears from the active directory.
  const sourceTeamBeforeDelete = (await d1(
    "SELECT name FROM team WHERE id=? AND branch_id=?",
    [handoverSourceTeamId, branchId],
  ))[0];
  if (!sourceTeamBeforeDelete?.name) {
    throw new Error("The handed-over source team could not be located for soft-delete acceptance.");
  }
  const sourceTeamDeletePath = "/api/v1/teams/" + handoverSourceTeamId + "?branch_id=" + branchId;
  const wrongTeamDeleteConfirmation = await api(adminCookie, sourceTeamDeletePath, "DELETE", {
    reason: "Acceptance verifies exact team-name confirmation.",
    confirmation: "Incorrect team confirmation",
  });
  if (wrongTeamDeleteConfirmation.status !== 422 ||
      wrongTeamDeleteConfirmation.payload?.error?.code !== "TEAM_DELETE_CONFIRMATION_MISMATCH") {
    throw new Error("Team soft deletion did not reject a mismatched typed confirmation.");
  }
  const sourceTeamDelete = await api(adminCookie, sourceTeamDeletePath, "DELETE", {
    reason: "Authenticated acceptance verifies audited team deletion after full handover.",
    confirmation: sourceTeamBeforeDelete.name,
  });
  const deletedTeamState = (await d1(
    "SELECT name,is_active,deleted_at,deleted_by_profile_id FROM team WHERE id=? AND branch_id=?",
    [handoverSourceTeamId, branchId],
  ))[0];
  const teamDeleteAudit = await d1(
    "SELECT action,metadata FROM team_management_audit WHERE target_type='team' AND target_id=? AND action='team.deleted'",
    [handoverSourceTeamId],
  );
  const retainedTeamHistory = (await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM staff_team_membership WHERE team_id=?) AS membership_history, " +
      "(SELECT COUNT(*) FROM contact_assignment WHERE team_id=?) AS contact_assignment_history, " +
      "(SELECT COUNT(*) FROM event_team_assignment WHERE team_id=?) AS event_assignment_history, " +
      "(SELECT COUNT(*) FROM team_management_audit WHERE target_type='team' AND target_id=?) AS team_audit_history",
    [handoverSourceTeamId, handoverSourceTeamId, handoverSourceTeamId, handoverSourceTeamId],
  ))[0];
  const teamsAfterSoftDelete = await api(adminCookie, "/api/v1/teams?branch_id=" + branchId);
  if (sourceTeamDelete.status !== 200 ||
      sourceTeamDelete.payload?.data?.deleted !== true ||
      sourceTeamDelete.payload?.data?.historical_records_preserved !== true ||
      deletedTeamState?.name !== sourceTeamBeforeDelete.name ||
      Number(deletedTeamState?.is_active) !== 0 ||
      !deletedTeamState?.deleted_at ||
      deletedTeamState?.deleted_by_profile_id !== admin.profileId ||
      teamDeleteAudit.length !== 1 ||
      teamDeleteAudit[0]?.action !== "team.deleted" ||
      JSON.parse(teamDeleteAudit[0]?.metadata ?? "{}")?.historical_records_preserved !== true ||
      Number(retainedTeamHistory?.membership_history) < 1 ||
      Number(retainedTeamHistory?.contact_assignment_history) < 1 ||
      Number(retainedTeamHistory?.event_assignment_history) < 1 ||
      Number(retainedTeamHistory?.team_audit_history) < 2 ||
      teamsAfterSoftDelete.status !== 200 ||
      (teamsAfterSoftDelete.payload?.data?.teams ?? []).some((team) => team.id === handoverSourceTeamId)) {
    throw new Error("Authenticated team soft deletion failed, stayed visible, or removed retained membership/assignment/audit history: " +
      JSON.stringify({ status: sourceTeamDelete.status, code: sourceTeamDelete.payload?.error?.code }));
  }
  console.log("AUTHENTICATED_TEAM_SOFT_DELETE_AND_HISTORY_PASSED");
  
  } else {
  console.log("TEAM_SOFT_DELETE_ACCEPTANCE_COVERED_BY_DEDICATED_TEAMS_API_JOB");
}

// Exercise the authenticated team soft-delete endpoint end to end. The new team
// has no active responsibilities, so deletion is expected to succeed only after
// exact-name confirmation and a recorded reason.
const softDeleteTeamName = "QA Soft Delete Team " + runId;
const softDeleteReason = "Synthetic acceptance verifies audited team soft deletion.";
const softDeleteTeamCreate = await api(adminCookie, "/api/v1/teams", "POST", {
  branch_id: branchId,
  name: softDeleteTeamName,
  description: "Disposable team used by authenticated deletion acceptance.",
});
if (softDeleteTeamCreate.status !== 201 || !softDeleteTeamCreate.payload?.data?.id) {
  throw new Error("The isolated acceptance team could not be created: " +
    softDeleteTeamCreate.status + " " + JSON.stringify(softDeleteTeamCreate.payload?.error?.code));
}
const softDeleteTeamId = softDeleteTeamCreate.payload.data.id;
const softDeleteWrongConfirmation = await api(
  adminCookie,
  "/api/v1/teams/" + softDeleteTeamId + "?branch_id=" + branchId,
  "DELETE",
  { reason: softDeleteReason, confirmation: "Wrong team name" },
);
const softDeleteResult = await api(
  adminCookie,
  "/api/v1/teams/" + softDeleteTeamId + "?branch_id=" + branchId,
  "DELETE",
  { reason: softDeleteReason, confirmation: softDeleteTeamName },
);
const softDeleteReplay = await api(
  adminCookie,
  "/api/v1/teams/" + softDeleteTeamId + "?branch_id=" + branchId,
  "DELETE",
  { reason: softDeleteReason, confirmation: softDeleteTeamName },
);
const softDeleteEditAfterRemoval = await api(
  adminCookie,
  "/api/v1/teams/" + softDeleteTeamId + "?branch_id=" + branchId,
  "PATCH",
  { name: "Must not be editable after deletion" },
);
const softDeleteDirectory = await api(adminCookie, "/api/v1/teams?branch_id=" + branchId);
const softDeleteState = (await d1(
  "SELECT is_active,deleted_at,deleted_by_profile_id FROM team WHERE id=? AND branch_id=?",
  [softDeleteTeamId, branchId],
))[0];
const softDeleteAudit = await d1(
  "SELECT action,metadata FROM team_management_audit WHERE branch_id=? AND target_type='team' AND target_id=? ORDER BY created_at",
  [branchId, softDeleteTeamId],
);

// Exercise permanent staff deletion through the authenticated API using a fresh,
// disposable identity with no open work or sensitive assignments.
const deletionTarget = await insertUser("field_worker", "deletion-target", admin.profileId);
const deletionCookie = await signIn(deletionTarget, "Permanent deletion target");
const deletionTargetMe = await api(deletionCookie, "/api/v1/me");
if (deletionTargetMe.status !== 200 || deletionTargetMe.payload?.data?.staff?.id !== deletionTarget.profileId) {
  throw new Error("Synthetic deletion target could not establish its expected staff session.");
}
const deletionResponse = await api(
  adminCookie,
  "/api/v1/staff/" + deletionTarget.profileId,
  "DELETE",
  { reason: "Approved isolated acceptance deletion of synthetic test staff account" },
);
if (deletionResponse.status !== 200 || deletionResponse.payload?.data?.account_deleted !== true) {
  throw new Error("Permanent staff deletion API failed: HTTP " + deletionResponse.status + " " + JSON.stringify(deletionResponse.payload));
}
const deletedProfile = (await d1(
  "SELECT full_name,email,phone_e164,account_status,deleted_at,deleted_by_profile_id,deletion_branch_id FROM staff_profile WHERE id=?",
  [deletionTarget.profileId],
))[0];
const deletedUser = (await d1(
  'SELECT name,email,emailVerified,image FROM "user" WHERE id=?',
  [deletionTarget.userId],
))[0];
const deletedCredentials = await d1(
  "SELECT (SELECT COUNT(*) FROM account WHERE userId=?) AS account_count, (SELECT COUNT(*) FROM session WHERE userId=?) AS session_count, (SELECT COUNT(*) FROM verification WHERE lower(identifier)=lower(?)) AS verification_count",
  [deletionTarget.userId, deletionTarget.userId, deletionTarget.email],
);
const deletedAssignments = await d1(
  "SELECT revoked_at,revoked_by,reason FROM staff_role_assignment WHERE staff_profile_id=? AND branch_id=?",
  [deletionTarget.profileId, branchId],
);
const deletedRoleAudit = await d1(
  "SELECT action FROM staff_access_audit WHERE target_profile_id=? AND action='role_revoked'",
  [deletionTarget.profileId],
);
const deletedAccountAudit = await d1(
  "SELECT action,metadata FROM staff_account_deletion_audit WHERE target_profile_id=?",
  [deletionTarget.profileId],
);
const revokedTargetSession = await api(deletionCookie, "/api/v1/me");
const deletionReplay = await api(
  adminCookie,
  "/api/v1/staff/" + deletionTarget.profileId,
  "DELETE",
  { reason: "Approved isolated acceptance deletion of synthetic staff account replay" },
);
if (
  deletedProfile?.full_name !== "Deleted staff member" ||
  deletedProfile?.email !== null ||
  deletedProfile?.phone_e164 !== null ||
  deletedProfile?.account_status !== "inactive" ||
  !deletedProfile?.deleted_at ||
  deletedProfile?.deleted_by_profile_id !== admin.profileId ||
  deletedProfile?.deletion_branch_id !== branchId ||
  deletedUser?.name !== "Deleted staff member" ||
  deletedUser?.email?.endsWith("@deleted.invalid") !== true ||
  Number(deletedUser?.emailVerified) !== 0 ||
  deletedUser?.image !== null ||
  Number(deletedCredentials[0]?.account_count) !== 0 ||
  Number(deletedCredentials[0]?.session_count) !== 0 ||
  Number(deletedCredentials[0]?.verification_count) !== 0 ||
  deletedAssignments.length === 0 ||
  !deletedAssignments.every((assignment) => assignment.revoked_at && assignment.revoked_by === admin.profileId) ||
  !deletedRoleAudit.some((entry) => entry.action === "role_revoked") ||
  deletedAccountAudit.length !== 1 ||
  deletedAccountAudit[0]?.action !== "account_deleted" ||
  revokedTargetSession.status !== 401 ||
  deletionReplay.status !== 409 ||
  deletionReplay.payload?.error?.code !== "STAFF_ACCOUNT_ALREADY_DELETED"
) {
  throw new Error("Permanent staff deletion did not remove identity/access and preserve its anonymized audit history.");
}
console.log("PERMANENT_STAFF_ACCOUNT_DELETION_PASSED");

const checks = {
  privateEventFlyerStorageLifecycle: flyerUploadPayload?.data?.object_path?.startsWith("events/") === true && flyerDownloadVerified && flyerRemovePayload?.status === 200 && flyerRemovePayload?.payload?.data?.removed === true && flyerAfterRemoval.status === 404,
  eventDirectAttendanceRecorded: eventAttendance.attendanceId.length > 0 && eventAttendance.attendanceCount === 1,
  eventCheckinPersisted: Number(checkinCount) === 1,
  eventCloseoutApproved: closeoutState?.status === "approved",
  eventCloseoutReturnedAndResubmitted: closeoutHistory.length === 4 &&
    closeoutHistory.filter((action) => action === "submitted").length === 2 &&
    closeoutHistory.includes("returned") && closeoutHistory.includes("approved"),
  eventCloseoutAudit: closeoutHistory.length === 4,
  eventAssignmentNotificationTargetsEvent: eventNotice?.target_type === "event" && eventNotice?.target_id === eventId,
  contactNoteIdempotency: firstContactNote.status === 201 &&
    replayContactNote.status === 200 && replayContactNote.payload?.idempotent_replay === true &&
    changedContactNote.status === 409 && Number(contactNoteCount) === 1,
  contactInteractionIdempotency: firstContactInteraction.status === 201 &&
    replayContactInteraction.status === 200 && replayContactInteraction.payload?.idempotent_replay === true &&
    changedContactInteraction.status === 409 && Number(contactInteractionCount) === 1,
  followupTaskCompleted: followupState?.status === "completed" && Number(followupEventCount) === 3,
  followupNotificationTargetsTask: followupNotice?.target_type === "followup_task" && followupNotice?.target_id === followupTaskId,
  scheduledFollowupReminderIdempotency: scheduledReminderFirstRun.notifications_created === 1 &&
    scheduledReminderReplay.notifications_created === 0 &&
    scheduledReminderAfterReschedule.notifications_created === 1 &&
    scheduledReminderAfterReassignment.notifications_created === 1 &&
    scheduledTeamReminder.notifications_created === 1 &&
    teamReminderRows.length === 1 &&
    teamReminderRows[0].recipient_user_id === teamLeader.userId &&
    Boolean(teamLeaderTeamReminderNotification) &&
    !volunteerTeamReminderNotification &&
    scheduledReminderForRevokedAssignee.notifications_created === 0 &&
    Number(revokedAssigneeReminderCount) === 0 &&
    scheduledReminderForInactiveAssignee.notifications_created === 0 &&
    Number(inactiveAssigneeReminderCount) === 0 &&
    scheduledReminderRows.length === 3 &&
    workerReminderRows.length === 1 && volunteerReminderRows.length === 2,
  scheduledReminderRecipientScoped: Boolean(scheduledReminderNotification) &&
    Boolean(reassignedReminderNotification) &&
    Boolean(teamLeaderTeamReminderNotification) &&
    !volunteerTeamReminderNotification &&
    !(adminInbox.payload?.data?.notifications ?? []).some((notice) =>
      notice.id === scheduledReminderNotification.id || notice.id === reassignedReminderNotification.id),
  notificationInboxRecipientScoped: workerNotifications.some((notice) => notice.id === followupNotification.id) &&
    !(adminInbox.payload?.data?.notifications ?? []).some((notice) => notice.id === followupNotification.id),
  notificationReadIsolation: readNotice.payload?.data?.updated === true && crossReadNotice.payload?.data?.updated === false,
  notificationReadAll: inboxAfterReadAll.payload?.data?.unread_count === 0,
  crossBranchAttendanceDenied: eventAttendance.crossBranchDenied === true,
  unassignedAttendanceDenied: eventAttendance.unassignedDenied === true,
  directAttendanceReplayPassed: eventAttendance.sameKeyReplayPassed === true,
  conflictingAttendanceKeyRejected: eventAttendance.conflictingKeyRejected === true,
  authenticatedSessionRetrieved: authenticatedSessionResponse.status === 200 && Boolean(authenticatedSessionPayload?.session?.id),
  firstLoginSessionGate: firstLoginSessionResponse.status === 200 && firstLoginSessionPayload?.data?.must_change_password === true && firstLoginProtectedRead.status === 403,
  firstLoginPasswordChanged: Number(firstLoginState?.must_change_password) === 0 && firstLoginState?.password_setup_expires_at === null,
  firstLoginOldPasswordRejected: firstLoginOldAttempt.status === 401,
  passwordResetCompleted: resetRequestState?.status === "completed" &&
    ["requested", "approved", "reset_completed"].every((eventType) => resetAuditEvents.some((row) => row.event_type === eventType)),
  passwordResetRevokedOldSession: resetOldSession.status === 401,
  passwordResetOldPasswordRejected: resetOldCredentialAttempt.status === 401,
  passwordResetReplacementAccepted: resetUpdatedMe.status === 200,
  serverConfirmedSignOut: signOutResponse.ok && afterSignOut.status === 401,
  firstLoginTeamPlacementWorkflow: placementBeforePasswordChange.status === 403 &&
    placementState.payload?.data?.status === "required" &&
    placementSubmission.status === 201 &&
    lowPrivilegePlacementQueue.status === 403 &&
    coordinatorPlacementQueue.status === 403 &&
    teamLeaderPlacementQueue.status === 403 &&
    fieldWorkerTeams.status === 403 &&
    coordinatorTeams.status === 200 &&
    coordinatorVisibleTeamIds.includes(teamId) &&
    coordinatorVisibleTeamIds.includes(outsideTeamId) &&
    teamLeaderTeams.status === 200 &&
    leaderVisibleTeamIds.includes(teamId) &&
    !leaderVisibleTeamIds.includes(outsideTeamId) &&
    managerPlacementQueue.status === 200 &&
    crossBranchPlacementQueue.status === 403 &&
    placementApproval.status === 200 &&
    placementPersisted?.status === "approved" &&
    placementPersisted?.membership_role === "member" &&
    placementPersisted?.role_code === "field_worker" &&
    ["requested", "approved"].every((action) => placementAudit.some((row) => row.action === action)),
  teamHandoverTransfersAllOperationalWork: directDeactivationAttempt.status === 409 &&
    ["TEAM_HAS_ACTIVE_MEMBERS", "TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS",
      "TEAM_HAS_ACTIVE_FOLLOWUP_TASKS", "TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS"].includes(directDeactivationBlockedBy) &&
    handoverResult.status === 200 &&
    Number(handoverSourceState?.is_active) === 0 &&
    Number(handoverContactState?.target_assignment_count) === 1 &&
    Number(handoverContactState?.ended_source_assignment_count) === 1 &&
    handoverTaskState?.team_id === handoverTargetTeamId &&
    handoverTaskState?.assignee_user_id === null &&
    individuallyAssignedTaskState?.team_id === null &&
    individuallyAssignedTaskState?.assignee_user_id === worker.userId &&
    individuallyAssignedTaskState?.status === "in_progress" &&
    Number(handoverEventState?.target_assignment_count) === 1 &&
    Boolean(handoverEventState?.source_revoked_at) &&
    Boolean(handoverMembershipState?.revoked_at) &&
    handoverAudit.length === 1 &&
    handoverTaskEvents.length === 1,
  teamAndMembershipAdministration: membershipState?.revoked_at !== null &&
    ["team.member.added", "team.member.role_changed", "team.member.revoked"].every((action) => membershipAudit.some((item) => item.action === action)),
  teamSoftDeleteAuditAndHistory: softDeleteWrongConfirmation.status === 422 &&
    softDeleteWrongConfirmation.payload?.error?.code === "TEAM_DELETE_CONFIRMATION_MISMATCH" &&
    softDeleteResult.status === 200 &&
    softDeleteResult.payload?.data?.deleted === true &&
    softDeleteResult.payload?.data?.historical_records_preserved === true &&
    softDeleteReplay.status === 200 &&
    softDeleteReplay.payload?.data?.already_deleted === true &&
    softDeleteEditAfterRemoval.status === 409 &&
    softDeleteEditAfterRemoval.payload?.error?.code === "TEAM_ALREADY_DELETED" &&
    !(softDeleteDirectory.payload?.data?.teams ?? []).some((team) => team.id === softDeleteTeamId) &&
    Number(softDeleteState?.is_active) === 0 &&
    Boolean(softDeleteState?.deleted_at) &&
    softDeleteState?.deleted_by_profile_id === admin.profileId &&
    softDeleteAudit.some((entry) => entry.action === "team.created") &&
    softDeleteAudit.some((entry) => entry.action === "team.deleted" &&
      JSON.parse(entry.metadata ?? "{}").reason === softDeleteReason &&
      JSON.parse(entry.metadata ?? "{}").historical_records_preserved === true),
  permanentStaffAccountDeletion: deletionResponse.status === 200 &&
    deletedProfile?.full_name === "Deleted staff member" &&
    Number(deletedCredentials[0]?.account_count) === 0 &&
    Number(deletedCredentials[0]?.session_count) === 0 &&
    deletedAssignments.length > 0 && deletedAssignments.every((assignment) => Boolean(assignment.revoked_at)) &&
    deletedAccountAudit[0]?.action === "account_deleted" && revokedTargetSession.status === 401,
};
const failed = Object.entries(checks).filter(([, value]) => !value).map(([key]) => key);
if (failed.length) throw new Error(`Authenticated API acceptance failed: ${failed.join(", ")}`);

console.log("AUTHENTICATED_API_ACCEPTANCE_PASSED");
console.log(JSON.stringify(checks));
console.log(localD1Mode
  ? "Synthetic QA identities and records are held in this CI run's isolated local D1 database."
  : "Synthetic QA identities and records remain only in the temporary D1 database and will be removed by the workflow's Time Travel restore.");
