import { authorizeRequestCapability, type StaffEnvironment } from "./staff-context.ts";

interface SmsStatement {
  bind(...values: unknown[]): SmsStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}
interface SmsDatabase {
  prepare(sql: string): SmsStatement;
  batch(statements: SmsStatement[]): Promise<Array<{ success: boolean; meta?: { changes?: number } }>>;
}
interface SmsEnvironment extends Omit<StaffEnvironment, "DB"> {
  DB: SmsDatabase;
  APP_ENV?: string;
  SMS_LIVE_ENABLED?: string;
  ARKESEL_API_KEY?: string;
  ARKESEL_WEBHOOK_SECRET?: string;
  ARKESEL_SENDER_ID?: string;
  BETTER_AUTH_URL?: string;
}
const CALLBACK_PATH = "/api/v1/webhooks/arkesel/sms-delivery";
const WINDOW_MS = 15 * 60 * 1000;
const ACTOR_WINDOW_LIMIT = 10;
const BRANCH_DAILY_LIMIT = 50;
const ALLOWED_DELIVERY_STATUSES = new Set(["DELIVERED", "SUBMITTED", "PROHIBITED", "QUEUED", "NOT_DELIVERED", "EXPIRED"]);

function response(status: number, body: Record<string, unknown>, requestId: string, origin?: string): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
    "X-Request-Id": requestId,
  });
  if (origin) { headers.set("Access-Control-Allow-Origin", origin); headers.set("Vary", "Origin"); }
  return new Response(JSON.stringify({ ...body, request_id: requestId }), { status, headers });
}
function maskRecipient(value: string): string {
  return value.replace(/^(\+233\d{3})\d{4}(\d{2})$/, "$1••••$2");
}
function validMessage(value: string): boolean {
  const length = Array.from(value).length;
  return length >= 1 && length <= 320 && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value);
}
async function readBody(request: Request, maxBytes = 4096): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (declared > maxBytes) return null;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > maxBytes) return null;
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}
function authFailure(state: string, requestId: string, origin?: string): Response {
  const status = state === "unauthenticated" ? 401
    : state === "capability_denied" ? 403
    : state === "branch_required" || state === "branch_not_authorized" ? 403 : 503;
  return response(status, { ok: false, error: { code: state.toUpperCase() } }, requestId, origin);
}
async function writeSendAudit(
  env: SmsEnvironment,
  input: {
    branchId: string; contactId: string; actorProfileId: string; idempotencyKey: string;
    eventType: "send_requested" | "send_accepted" | "send_rejected" | "send_error" | "delivery_update";
    recipientMasked: string; senderId: string; messageCharacters: number;
    providerMessageId?: string | null; providerHttpStatus?: number | null;
    deliveryStatus?: string | null; detailCode?: string | null;
  },
): Promise<boolean> {
  try {
    const result = await env.DB.prepare(`
      INSERT INTO sms_live_send_audit
        (id, branch_id, contact_id, actor_profile_id, idempotency_key, event_type,
         recipient_masked, sender_id, message_characters, provider_message_id,
         provider_http_status, delivery_status, detail_code, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(), input.branchId, input.contactId, input.actorProfileId,
      input.idempotencyKey, input.eventType, input.recipientMasked, input.senderId,
      input.messageCharacters, input.providerMessageId ?? null, input.providerHttpStatus ?? null,
      input.deliveryStatus ?? null, input.detailCode ?? null, new Date().toISOString(),
    ).run();
    return result.success && (result.meta?.changes ?? 0) === 1;
  } catch { return false; }
}

export async function recordSmsConsent(
  request: Request, env: SmsEnvironment, requestId: string, origin?: string,
): Promise<Response> {
  if (request.method !== "PATCH") return response(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
  const match = new URL(request.url).pathname.match(/^\/api\/v1\/contacts\/([A-Za-z0-9_-]{1,128})\/sms-consent$/);
  if (!match) return response(404, { ok: false, error: { code: "NOT_FOUND" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "sms.consent.manage");
  if (access.state !== "authorized") return authFailure(access.state, requestId, origin);
  const contactDetailsAccess = await authorizeRequestCapability(request, env, "contacts.contact_details.read");
  if (contactDetailsAccess.state !== "authorized") return authFailure(contactDetailsAccess.state, requestId, origin);
  const body = await readBody(request, 2048);
  if (!body || Object.keys(body).some((key) => !["status", "source", "evidence_reference"].includes(key))) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_CONSENT_BODY" } }, requestId, origin);
  }
  const status = body.status;
  const source = body.source;
  const evidence = typeof body.evidence_reference === "string" ? body.evidence_reference.trim() : null;
  if ((status !== "opted_in" && status !== "opted_out") ||
      (status === "opted_in" && !["verbal", "written", "digital", "import_verified"].includes(String(source))) ||
      (status === "opted_out" && !["verbal", "written", "digital", "import_verified", "contact_request"].includes(String(source))) ||
      (status === "opted_in" && (!evidence || evidence.length < 4)) ||
      (evidence && evidence.length > 160)) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_CONSENT_FIELDS" } }, requestId, origin);
  }
  const now = new Date().toISOString();
  const contactId = match[1];
  try {
    const contact = await env.DB.prepare(`
      SELECT id FROM contact WHERE id = ? AND branch_id = ? AND contact_status = 'active'
    `).bind(contactId, access.activeBranch.branchId).first<{ id: string }>();
    if (!contact) return response(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, requestId, origin);
    const event = env.DB.prepare(`
      INSERT INTO contact_sms_consent_event
        (id, branch_id, contact_id, actor_profile_id, action, source, evidence_reference, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(crypto.randomUUID(), access.activeBranch.branchId, contactId, access.staff.profileId, status, source, evidence, now);
    const update = env.DB.prepare(`
      UPDATE contact SET sms_consent_status = ?, sms_consent_source = ?, sms_consent_at = ?,
        sms_consent_captured_by = ?, updated_at = ?
      WHERE id = ? AND branch_id = ? AND contact_status = 'active'
    `).bind(status, source, now, access.staff.profileId, now, contactId, access.activeBranch.branchId);
    const results = await env.DB.batch([event, update]);
    if (results.some((item) => !item.success)) throw new Error("CONSENT_BATCH_FAILED");
    return response(200, { ok: true, data: { contact_id: contactId, sms_consent_status: status, recorded_at: now } }, requestId, origin);
  } catch {
    return response(503, { ok: false, error: { code: "SMS_CONSENT_PERSISTENCE_FAILED" } }, requestId, origin);
  }
}

export async function sendLiveSms(
  request: Request, env: SmsEnvironment, requestId: string, origin?: string,
): Promise<Response> {
  if (env.APP_ENV !== "production" || env.SMS_LIVE_ENABLED !== "true") {
    return response(404, { ok: false, error: { code: "SMS_LIVE_DISABLED" } }, requestId, origin);
  }
  if (request.method !== "POST") return response(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "sms.live.send");
  if (access.state !== "authorized") return authFailure(access.state, requestId, origin);
  const contactDetailsAccess = await authorizeRequestCapability(request, env, "contacts.contact_details.read");
  if (contactDetailsAccess.state !== "authorized") return authFailure(contactDetailsAccess.state, requestId, origin);

  const apiKey = env.ARKESEL_API_KEY?.trim() ?? "";
  const webhookSecret = env.ARKESEL_WEBHOOK_SECRET?.trim() ?? "";
  const senderId = env.ARKESEL_SENDER_ID?.trim() ?? "";
  if (apiKey.length < 8 || webhookSecret.length < 16 || !/^[A-Za-z0-9 ]{1,11}$/.test(senderId)) {
    return response(503, { ok: false, error: { code: "SMS_LIVE_CONFIGURATION_INCOMPLETE" } }, requestId, origin);
  }
  let callbackUrl: string;
  try {
    const base = new URL(env.BETTER_AUTH_URL ?? "");
    if (base.protocol !== "https:") throw new Error("HTTPS_REQUIRED");
    callbackUrl = new URL(CALLBACK_PATH, base).toString();
  } catch { return response(503, { ok: false, error: { code: "SMS_LIVE_CALLBACK_NOT_CONFIGURED" } }, requestId, origin); }

  const body = await readBody(request);
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!body || Object.keys(body).some((key) => !["contact_id", "message"].includes(key)) ||
      !/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_LIVE_REQUEST" } }, requestId, origin);
  }
  const contactId = typeof body.contact_id === "string" ? body.contact_id.trim() : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(contactId) || !validMessage(message)) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_LIVE_FIELDS" } }, requestId, origin);
  }

  let contact: { id: string; phone_e164: string | null; sms_consent_status: string; contact_status: string } | null;
  try {
    contact = await env.DB.prepare(`
      SELECT id, phone_e164, sms_consent_status, contact_status
      FROM contact WHERE id = ? AND branch_id = ?
    `).bind(contactId, access.activeBranch.branchId)
      .first<{ id: string; phone_e164: string | null; sms_consent_status: string; contact_status: string }>();
  } catch { return response(503, { ok: false, error: { code: "SMS_CONTACT_LOOKUP_FAILED" } }, requestId, origin); }
  if (!contact || contact.contact_status !== "active") return response(404, { ok: false, error: { code: "CONTACT_NOT_FOUND" } }, requestId, origin);
  if (!contact.phone_e164 || !/^\+233\d{9}$/.test(contact.phone_e164)) return response(409, { ok: false, error: { code: "CONTACT_PHONE_INVALID" } }, requestId, origin);
  if (contact.sms_consent_status !== "opted_in") return response(409, { ok: false, error: { code: "SMS_CONSENT_REQUIRED" } }, requestId, origin);

  // A shared sender ID means an opt-out follows the phone number across
  // duplicate contact records and branches. Only the latest recorded decision
  // for this number can clear that global suppression.
  try {
    const latestConsent = await env.DB.prepare(`
      SELECT event.action
      FROM contact_sms_consent_event event
      JOIN contact consent_contact
        ON consent_contact.id = event.contact_id
       AND consent_contact.branch_id = event.branch_id
      WHERE consent_contact.phone_e164 = ?
      ORDER BY event.created_at DESC, event.rowid DESC
      LIMIT 1
    `).bind(contact.phone_e164).first<{ action: "opted_in" | "opted_out" }>();
    if (latestConsent?.action !== "opted_in") {
      return response(409, { ok: false, error: { code: latestConsent?.action === "opted_out" ? "SMS_RECIPIENT_SUPPRESSED" : "SMS_CONSENT_EVIDENCE_REQUIRED" } }, requestId, origin);
    }
  } catch {
    return response(503, { ok: false, error: { code: "SMS_CONSENT_LOOKUP_FAILED" } }, requestId, origin);
  }

  // Enforce sender approval in the send handler itself; the UI readiness check
  // is informative only and must never be the security boundary.
  try {
    const senderCheck = await fetch(
      `https://sms.arkesel.com/api/v3/sender-ids/${encodeURIComponent(senderId)}/status`,
      { method: "GET", headers: { "api-key": apiKey, "Accept": "application/json" }, signal: AbortSignal.timeout(8000) },
    );
    const parsed: unknown = await senderCheck.json().catch(() => null);
    const payload = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null;
    const rawData = payload?.data;
    const senderData = Array.isArray(rawData) ? rawData[0]
      : rawData && typeof rawData === "object" ? rawData : null;
    const senderStatus = senderData && typeof senderData === "object"
      ? String((senderData as Record<string, unknown>).status ?? (senderData as Record<string, unknown>).approval_status ?? "").toLowerCase()
      : "";
    if (!senderCheck.ok || payload?.status !== "success") {
      return response(503, { ok: false, error: { code: "ARKESEL_SENDER_STATUS_UNAVAILABLE" } }, requestId, origin);
    }
    if (senderStatus !== "approved") {
      return response(409, { ok: false, error: { code: "ARKESEL_SENDER_ID_NOT_APPROVED" } }, requestId, origin);
    }
  } catch {
    return response(503, { ok: false, error: { code: "ARKESEL_SENDER_STATUS_UNAVAILABLE" } }, requestId, origin);
  }

  // A prior request with an ambiguous provider outcome blocks another attempt
  // to the same contact for 30 minutes, even if the browser generates a new key.
  try {
    const unresolved = await env.DB.prepare(`
      SELECT 1 FROM sms_live_send_audit request
      WHERE request.branch_id = ? AND request.contact_id = ?
        AND datetime(request.created_at) >= datetime('now', '-30 minutes')
        AND (
          (request.event_type = 'send_requested' AND NOT EXISTS (
            SELECT 1 FROM sms_live_send_audit outcome
            WHERE outcome.branch_id = request.branch_id
              AND outcome.actor_profile_id = request.actor_profile_id
              AND outcome.idempotency_key = request.idempotency_key
              AND outcome.event_type IN ('send_accepted','send_rejected','send_error')
          ))
          OR (request.event_type = 'send_error' AND request.detail_code IN (
            'provider_timeout_or_unreachable_outcome_unknown','provider_accepted_without_message_id'
          ))
        )
      LIMIT 1
    `).bind(access.activeBranch.branchId, contactId).first<{ 1: number }>();
    if (unresolved) return response(409, { ok: false, error: { code: "SMS_PREVIOUS_OUTCOME_UNKNOWN", message: "A recent send to this contact has an unknown provider outcome. Check Arkesel history and wait at least 30 minutes before another attempt." } }, requestId, origin);
  } catch {
    return response(503, { ok: false, error: { code: "SMS_SEND_HISTORY_UNAVAILABLE" } }, requestId, origin);
  }

  const now = new Date().toISOString();
  const windowFloor = new Date(Date.now() - WINDOW_MS).toISOString();
  try {
    const rate = await env.DB.prepare(`
      INSERT INTO sms_live_send_rate_limit
        (branch_id, actor_profile_id, window_started_at, attempt_count, updated_at)
      VALUES (?, ?, ?, 1, ?)
      ON CONFLICT(branch_id, actor_profile_id) DO UPDATE SET
        window_started_at = CASE WHEN sms_live_send_rate_limit.window_started_at <= ? THEN excluded.window_started_at ELSE sms_live_send_rate_limit.window_started_at END,
        attempt_count = CASE WHEN sms_live_send_rate_limit.window_started_at <= ? THEN 1 ELSE sms_live_send_rate_limit.attempt_count + 1 END,
        updated_at = excluded.updated_at
      WHERE sms_live_send_rate_limit.window_started_at <= ? OR sms_live_send_rate_limit.attempt_count < ?
      RETURNING attempt_count
    `).bind(access.activeBranch.branchId, access.staff.profileId, now, now, windowFloor, windowFloor, windowFloor, ACTOR_WINDOW_LIMIT)
      .first<{ attempt_count: number }>();
    if (!rate) return response(429, { ok: false, error: { code: "SMS_ACTOR_RATE_LIMIT" } }, requestId, origin);
    const branchBudget = await env.DB.prepare(`
      INSERT INTO sms_live_branch_daily_limit (branch_id, utc_day, attempt_count, updated_at)
      VALUES (?, ?, 1, ?)
      ON CONFLICT(branch_id, utc_day) DO UPDATE SET
        attempt_count = sms_live_branch_daily_limit.attempt_count + 1,
        updated_at = excluded.updated_at
      WHERE sms_live_branch_daily_limit.attempt_count < ?
      RETURNING attempt_count
    `).bind(access.activeBranch.branchId, now.slice(0, 10), now, BRANCH_DAILY_LIMIT)
      .first<{ attempt_count: number }>();
    if (!branchBudget) return response(429, { ok: false, error: { code: "SMS_BRANCH_DAILY_LIMIT" } }, requestId, origin);
  } catch { return response(503, { ok: false, error: { code: "SMS_RATE_LIMIT_UNAVAILABLE" } }, requestId, origin); }

  const baseAudit = {
    branchId: access.activeBranch.branchId, contactId, actorProfileId: access.staff.profileId,
    idempotencyKey, recipientMasked: maskRecipient(contact.phone_e164), senderId,
    messageCharacters: Array.from(message).length,
  };
  const requested = await writeSendAudit(env, { ...baseAudit, eventType: "send_requested", detailCode: "live_dispatch_requested" });
  if (!requested) return response(409, { ok: false, error: { code: "SMS_IDEMPOTENCY_OR_AUDIT_CONFLICT", message: "This request key was already used or the audit could not be written. Do not retry with a new key until the send history is checked." } }, requestId, origin);

  let providerResponse: Response;
  let providerPayload: Record<string, unknown> | null = null;
  try {
    providerResponse = await fetch("https://sms.arkesel.com/api/v2/sms/send", {
      method: "POST",
      headers: { "api-key": apiKey, "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ sender: senderId, message, recipients: [contact.phone_e164], sandbox: false, callback_url: callbackUrl }),
      signal: AbortSignal.timeout(10000),
    });
    const parsed: unknown = await providerResponse.json().catch(() => null);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) providerPayload = parsed as Record<string, unknown>;
  } catch {
    await writeSendAudit(env, { ...baseAudit, eventType: "send_error", detailCode: "provider_timeout_or_unreachable_outcome_unknown" });
    return response(502, { ok: false, error: { code: "SMS_LIVE_OUTCOME_UNKNOWN", message: "The provider response was not received. The request may have been accepted; check Arkesel history before attempting another send." } }, requestId, origin);
  }

  const items = Array.isArray(providerPayload?.data) ? providerPayload?.data
    : providerPayload?.data && typeof providerPayload.data === "object" ? [providerPayload.data] : [];
  const messageId = items.map((item) => item && typeof item === "object" ? (item as Record<string, unknown>).id : null)
    .find((id): id is string => typeof id === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(id)) ?? null;
  const providerAccepted = providerResponse.ok && providerPayload?.status === "success";
  const accepted = providerAccepted && !!messageId;
  const ambiguousAcceptance = providerAccepted && !messageId;
  const audited = await writeSendAudit(env, {
    ...baseAudit,
    eventType: accepted ? "send_accepted" : ambiguousAcceptance ? "send_error" : "send_rejected",
    providerMessageId: messageId, providerHttpStatus: providerResponse.status,
    detailCode: accepted ? "provider_accepted_live" : ambiguousAcceptance ? "provider_accepted_without_message_id" : "provider_rejected",
  });
  if (!audited) return response(503, { ok: false, error: { code: "SMS_LIVE_RESULT_AUDIT_FAILED", message: "Arkesel responded, but the result audit failed. Do not repeat this send until the audit is checked." } }, requestId, origin);
  if (ambiguousAcceptance) return response(502, { ok: false, error: { code: "SMS_LIVE_OUTCOME_UNKNOWN", message: "Arkesel reported success without a message reference. Check provider history; another send to this contact is temporarily blocked." } }, requestId, origin);
  if (!accepted) return response(502, { ok: false, error: { code: "ARKESEL_LIVE_SEND_REJECTED", message: "Arkesel did not confirm acceptance. Check the provider dashboard before retrying." } }, requestId, origin);
  return response(200, { ok: true, data: { accepted: true, provider: "Arkesel", mode: "live", sender: senderId, provider_message_id: messageId, recipient_masked: baseAudit.recipientMasked, message: "Arkesel accepted the SMS request. Delivery is not confirmed until a signed callback is received." } }, requestId, origin);
}

function toHex(bytes: Uint8Array): string { return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""); }
function constantTimeHexEquals(expected: string, candidate: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(candidate) || expected.length !== 64) return false;
  let diff = 0; const normalized = candidate.toLowerCase();
  for (let i = 0; i < 64; i += 1) diff |= expected.charCodeAt(i) ^ normalized.charCodeAt(i);
  return diff === 0;
}
async function verifySignature(timestamp: string, header: string, payload: string, secret: string): Promise<boolean> {
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return false;
  const candidates = header.split(",").map((x) => x.trim()).filter((x) => x.startsWith("v1=")).map((x) => x.slice(3)).filter((x) => /^[a-f0-9]{64}$/i.test(x));
  if (!candidates.length) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${payload}`));
  const expected = toHex(new Uint8Array(signature));
  return candidates.some((candidate) => constantTimeHexEquals(expected, candidate));
}
export async function receiveLiveSmsCallback(request: Request, env: SmsEnvironment, requestId: string): Promise<Response> {
  if (env.APP_ENV !== "production") return response(404, { ok: false, error: { code: "SMS_LIVE_CALLBACK_DISABLED" } }, requestId);
  if (request.method !== "GET") return response(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, requestId);
  const secret = env.ARKESEL_WEBHOOK_SECRET?.trim() ?? "";
  if (secret.length < 16) return response(503, { ok: false, error: { code: "SMS_CALLBACK_NOT_CONFIGURED" } }, requestId);
  const url = new URL(request.url);
  const ids = url.searchParams.getAll("sms_id"); const statuses = url.searchParams.getAll("status");
  if (ids.length !== 1 || statuses.length !== 1 || Array.from(url.searchParams.keys()).some((x) => !["sms_id", "status"].includes(x)) || Array.from(url.searchParams.keys()).length !== 2) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_CALLBACK_QUERY" } }, requestId);
  }
  const providerId = ids[0]; const status = statuses[0];
  const callbackId = request.headers.get("X-Arkesel-Webhook-Id")?.trim() ?? "";
  const timestamp = request.headers.get("X-Arkesel-Webhook-Timestamp")?.trim() ?? "";
  const signature = request.headers.get("X-Arkesel-Webhook-Signature") ?? "";
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(providerId) || !ALLOWED_DELIVERY_STATUSES.has(status) || !/^[A-Za-z0-9._:-]{1,128}$/.test(callbackId)) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_CALLBACK_FIELDS" } }, requestId);
  }
  const payload = JSON.stringify({ sms_id: providerId, status });
  let valid = false;
  try { valid = await verifySignature(timestamp, signature, payload, secret); } catch { valid = false; }
  if (!valid) return response(401, { ok: false, error: { code: "INVALID_SMS_CALLBACK_SIGNATURE" } }, requestId);
  const fingerprintBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${timestamp}.${payload}`));
  const fingerprint = toHex(new Uint8Array(fingerprintBuffer));
  try {
    const send = await env.DB.prepare(`
      SELECT branch_id, actor_profile_id, contact_id, idempotency_key, sender_id, message_characters, recipient_masked
      FROM sms_live_send_audit WHERE provider_message_id = ? AND event_type = 'send_accepted'
      ORDER BY created_at DESC LIMIT 1
    `).bind(providerId).first<{
      branch_id: string; actor_profile_id: string; contact_id: string; idempotency_key: string;
      sender_id: string; message_characters: number; recipient_masked: string;
    }>();
    if (!send) return response(200, { ok: true, data: { received: true, ignored: true } }, requestId);
    const inserted = await env.DB.prepare(`
      INSERT INTO sms_live_delivery_callback
        (callback_id, payload_fingerprint, branch_id, actor_profile_id, provider_message_id, delivery_status, provider_timestamp, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING
    `).bind(callbackId, fingerprint, send.branch_id, send.actor_profile_id, providerId, status, Number(timestamp), new Date().toISOString()).run();
    if (!inserted.success) return response(503, { ok: false, error: { code: "SMS_CALLBACK_PERSISTENCE_FAILED" } }, requestId);
    if ((inserted.meta?.changes ?? 0) === 0) {
      const prior = await env.DB.prepare("SELECT payload_fingerprint FROM sms_live_delivery_callback WHERE callback_id = ? OR payload_fingerprint = ? LIMIT 1")
        .bind(callbackId, fingerprint).first<{ payload_fingerprint: string }>();
      return prior?.payload_fingerprint === fingerprint
        ? response(200, { ok: true, data: { received: true, duplicate: true } }, requestId)
        : response(409, { ok: false, error: { code: "SMS_CALLBACK_ID_REUSED" } }, requestId);
    }
    const audited = await writeSendAudit(env, {
      branchId: send.branch_id, contactId: send.contact_id, actorProfileId: send.actor_profile_id,
      idempotencyKey: send.idempotency_key, eventType: "delivery_update",
      recipientMasked: send.recipient_masked, senderId: send.sender_id,
      messageCharacters: send.message_characters, providerMessageId: providerId,
      deliveryStatus: status, detailCode: "signed_provider_callback",
    });
    if (!audited) return response(503, { ok: false, error: { code: "SMS_CALLBACK_AUDIT_FAILED" } }, requestId);
    return response(200, { ok: true, data: { received: true, duplicate: false } }, requestId);
  } catch { return response(503, { ok: false, error: { code: "SMS_CALLBACK_PERSISTENCE_FAILED" } }, requestId); }
}


export async function getLiveSmsStatus(
  request: Request, env: SmsEnvironment, requestId: string, origin?: string,
): Promise<Response> {
  if (env.APP_ENV !== "production") return response(404, { ok: false, error: { code: "SMS_LIVE_DISABLED" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "sms.live.send");
  if (access.state !== "authorized") return authFailure(access.state, requestId, origin);
  const senderId = env.ARKESEL_SENDER_ID?.trim() ?? "";
  const apiKey = env.ARKESEL_API_KEY?.trim() ?? "";
  const senderIdConfigured = /^[A-Za-z0-9 ]{1,11}$/.test(senderId);
  const apiKeyConfigured = apiKey.length >= 8;
  let apiKeyAccepted = false;
  let senderIdApproved = false;
  if (senderIdConfigured && apiKeyConfigured) {
    try {
      const providerResponse = await fetch(
        `https://sms.arkesel.com/api/v3/sender-ids/${encodeURIComponent(senderId)}/status`,
        { method: "GET", headers: { "api-key": apiKey, "Accept": "application/json" }, signal: AbortSignal.timeout(8000) },
      );
      const parsed: unknown = await providerResponse.json().catch(() => null);
      const payload = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown> : null;
      const rawData = payload?.data;
      const senderData = Array.isArray(rawData) ? rawData[0]
        : rawData && typeof rawData === "object" ? rawData : null;
      const senderStatus = senderData && typeof senderData === "object"
        ? String((senderData as Record<string, unknown>).status ?? (senderData as Record<string, unknown>).approval_status ?? "").toLowerCase()
        : "";
      apiKeyAccepted = providerResponse.ok && payload?.status === "success";
      senderIdApproved = apiKeyAccepted && senderStatus === "approved";
    } catch {
      // Readiness remains false when Arkesel cannot confirm the sender ID state.
    }
  }
  return response(200, { ok: true, data: {
    live_enabled: env.SMS_LIVE_ENABLED === "true",
    sender_id_configured: senderIdConfigured,
    api_key_configured: apiKeyConfigured,
    api_key_accepted: apiKeyAccepted,
    sender_id_approved: senderIdApproved,
    callback_secret_configured: (env.ARKESEL_WEBHOOK_SECRET?.trim().length ?? 0) >= 16,
  } }, requestId, origin);
}

export async function listLiveSmsHistory(
  request: Request, env: SmsEnvironment, requestId: string, origin?: string,
): Promise<Response> {
  if (env.APP_ENV !== "production") return response(404, { ok: false, error: { code: "SMS_LIVE_DISABLED" } }, requestId, origin);
  const access = await authorizeRequestCapability(request, env, "sms.live.send");
  if (access.state !== "authorized") return authFailure(access.state, requestId, origin);
  const url = new URL(request.url);
  const raw = url.searchParams.get("limit");
  const limit = raw === null ? 10 : Number(raw);
  if (Array.from(url.searchParams.keys()).some((key) => key !== "limit") ||
      url.searchParams.getAll("limit").length > 1 || !Number.isInteger(limit) || limit < 1 || limit > 20) {
    return response(400, { ok: false, error: { code: "INVALID_SMS_HISTORY_QUERY" } }, requestId, origin);
  }
  try {
    const rows = await env.DB.prepare(`
      SELECT a.id, a.contact_id, a.recipient_masked, a.created_at AS submitted_at,
        a.provider_message_id,
        (SELECT c.delivery_status FROM sms_live_delivery_callback c
         WHERE c.provider_message_id = a.provider_message_id
         ORDER BY c.received_at DESC, c.callback_id DESC LIMIT 1) AS delivery_status,
        (SELECT c.received_at FROM sms_live_delivery_callback c
         WHERE c.provider_message_id = a.provider_message_id
         ORDER BY c.received_at DESC, c.callback_id DESC LIMIT 1) AS delivery_updated_at
      FROM sms_live_send_audit a
      WHERE a.branch_id = ? AND a.event_type = 'send_accepted'
        AND a.provider_message_id IS NOT NULL
      ORDER BY a.created_at DESC LIMIT ?
    `).bind(access.activeBranch.branchId, limit).all<{
      id: string; contact_id: string; recipient_masked: string; submitted_at: string;
      provider_message_id: string; delivery_status: string | null; delivery_updated_at: string | null;
    }>();
    return response(200, { ok: true, data: rows.results ?? [] }, requestId, origin);
  } catch { return response(503, { ok: false, error: { code: "SMS_HISTORY_UNAVAILABLE" } }, requestId, origin); }
}
