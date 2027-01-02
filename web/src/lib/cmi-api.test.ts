import { describe, expect, it, vi } from "vitest";
import { CmiApiClient } from "./cmi-api";

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify({ data, request_id: "cloudflare-test" }), {
    status, headers: { "Content-Type": "application/json" },
  });
}

describe("Cloudflare Worker API client", () => {
  it("uses same-origin HttpOnly cookie sessions for staff context", async () => {
    const fetcher = vi.fn(async () => response({ user: { id: "staff-user" }, branches: [] }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.getStaffSession();
    expect(result.data.user.id).toBe("staff-user");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/me");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(new Headers(init.headers).has("apikey")).toBe(false);
  });

  it("accepts the staff creation envelope and exposes its one-time password to the handoff", async () => {
    const oneTimePassword = "Temp-Pcg-Account-Password-2026!";
    const fetcher = vi.fn(async () => response({
      staff_profile_id: "staff-profile-1",
      email: "new-staff@example.test",
      role_code: "field_worker",
      account_created: true,
      must_change_password: true,
      temporary_password: oneTimePassword,
      email_sent: false,
      manual_handoff_required: true,
      password_expires_in_hours: 24,
    }, 201));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.createStaffAccount({
      branch_id: "branch-1",
      full_name: "New Staff",
      email: "new-staff@example.test",
      role_code: "field_worker",
      reason: "Create an approved new staff account.",
    });
    expect(result.data.temporary_password).toBe(oneTimePassword);
    expect(result.data.manual_handoff_required).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/staff/accounts");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("scopes contact reads by branch and sends no bearer token", async () => {
    const fetcher = vi.fn(async () => response([{ id: "contact-1" }]));
    const api = new CmiApiClient({}, async () => "ignored-token-provider", fetcher as typeof fetch);
    const result = await api.listContacts("branch-1");
    expect(result.data).toHaveLength(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/contacts");
    expect(parsed.searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(init.credentials).toBe("include");
  });

  it("preserves idempotency keys and branch context for writes", async () => {
    const fetcher = vi.fn(async () => response({ id: "contact-2" }, 201));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.createContact({
      branch_id: "branch-1",
      first_name: "Alex",
      last_name: "Staff",
      preferred_name: null,
      phone_e164: "+233241234567",
      phone_display: "024 123 4567",
      email_normalized: null,
      age_range: null,
      preferred_language: null,
      source_metadata: null,
      client_request_id: "capture-idempotency-key",
    } as never);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/contacts");
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe("capture-idempotency-key");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(JSON.parse(String(init.body))).toMatchObject({
      phone_e164: "+233241234567",
      phone_display: "024 123 4567",
    });
    expect(init.credentials).toBe("include");
  });

  it("sends follow-up branch scope in the header without an unsupported branch_id query parameter", async () => {
    const fetcher = vi.fn(async () => response([]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    await api.listFollowUpTasks("branch-1", { limit: 50, offset: 0, status: "all" });

    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/followup/tasks");
    expect(parsed.searchParams.get("limit")).toBe("50");
    expect(parsed.searchParams.get("offset")).toBe("0");
    expect(parsed.searchParams.get("status")).toBe("all");
    expect([...parsed.searchParams.keys()]).toEqual(["limit", "offset", "status"]);
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("reads scoped contact assignment history from the Cloudflare Worker", async () => {
    const fetcher = vi.fn(async () => response([{
      id: "audit-1",
      assignment_id: "assignment-1",
      action: "assigned",
      reason: "Missions leader routed this visitor to a field worker.",
      created_at: "2026-12-07T12:00:00.000Z",
      actor_name: "Coordinator",
      assignee_type: "staff",
      assignee_name: "Field Worker",
      team_name: null,
      assignment_is_active: 1,
    }]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.listContactAssignmentHistory("branch-1", "contact-1");

    expect(result.data[0].actor_name).toBe("Coordinator");
    expect(result.data[0].assignee_name).toBe("Field Worker");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/contacts/contact-1/assignment-history");
    expect(new URL(url).searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("sends a branch-scoped assignment removal request with the required reason", async () => {
    const fetcher = vi.fn(async () => response({
      deleted_assignment_id: "assignment-1",
      unassigned_task_count: 2,
    }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.deleteContactAssignment(
      "branch-1", "contact-1", "assignment-1", "Remove the obsolete responsibility record.",
    );

    expect(result.data.deleted_assignment_id).toBe("assignment-1");
    expect(result.data.unassigned_task_count).toBe(2);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/contacts/contact-1/assignments/assignment-1");
    expect(new URL(url).searchParams.get("branch_id")).toBe("branch-1");
    expect(init.method).toBe("DELETE");
    expect(JSON.parse(String(init.body))).toEqual({ reason: "Remove the obsolete responsibility record." });
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
  });

  it("rejects assignment removal requests with short reasons before making a network call", () => {
    const fetcher = vi.fn() as typeof fetch;
    const api = new CmiApiClient({}, async () => null, fetcher);
    expect(() => api.deleteContactAssignment("branch-1", "contact-1", "assignment-1", "No"))
      .toThrow(/10–500 characters/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("routes assigned-contact reports to the Worker with stable idempotency and branch scope", async () => {
    const fetcher = vi.fn(async () => response({
      id: "report-1",
      contact_id: "contact-1",
      author_user_id: "staff-user-1",
      author_name: "Assigned Worker",
      interaction_type: "visit",
      outcome_code: "follow_up_required",
      report_body: "Visited the contact and agreed on the next step.",
      next_action: "Confirm the meeting",
      next_action_at: null,
      created_at: "2026-12-07T12:00:00.000Z",
    }, 201));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const input = {
      interaction_type: "visit" as const,
      outcome_code: "follow_up_required" as const,
      report_body: "Visited the contact and agreed on the next step.",
      next_action: "Confirm the meeting",
      next_action_at: null,
    };
    const result = await api.createContactFollowUpReport(
      "branch-1", "contact-1", input, "contact-report-idempotency-1",
    );
    expect(result.data.id).toBe("report-1");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/contacts/contact-1/reports");
    expect(parsed.searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("Idempotency-Key")).toBe("contact-report-idempotency-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(JSON.parse(String(init.body))).toEqual(input);
    expect(init.credentials).toBe("include");
  });

  it("assigns a contact through the branch-scoped Worker route with a required reason", async () => {
    const fetcher = vi.fn(async () => response({
      assignment_id: "assignment-1",
      assignee_profile_id: "staff-profile-2",
      team_id: null,
      starts_at: "2026-11-23T12:00:00.000Z",
    }, 201));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.assignContact("branch-1", "contact-1", {
      assignee_profile_id: "staff-profile-2",
      reason: "Missions leader assigned this visitor for follow-up.",
    });
    expect(result.data.assignment_id).toBe("assignment-1");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/contacts/contact-1/assign");
    expect(new URL(url).searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(JSON.parse(String(init.body))).toEqual({
      assignee_profile_id: "staff-profile-2",
      reason: "Missions leader assigned this visitor for follow-up.",
    });
    expect(init.credentials).toBe("include");
  });

  it("supports team-target contact assignment without sending a staff profile ID", async () => {
    const fetcher = vi.fn(async () => response({
      assignment_id: "assignment-team-1",
      assignee_profile_id: null,
      team_id: "team-1",
      starts_at: "2026-11-23T12:00:00.000Z",
    }, 201));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.assignContact("branch-1", "contact-1", {
      team_id: "team-1",
      reason: "Route this visitor to the Welcome Team for follow-up.",
    });
    expect(result.data.team_id).toBe("team-1");
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      team_id: "team-1",
      reason: "Route this visitor to the Welcome Team for follow-up.",
    });
  });

  it("rejects contact assignments without a valid reason before sending a request", async () => {
    const fetcher = vi.fn(async () => response({}));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    expect(() => api.assignContact("branch-1", "contact-1", {
      assignee_profile_id: "staff-profile-2",
      reason: "short",
    })).toThrow(/reason of 10–500 characters/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("creates follow-up tasks for a team or an active staff profile", async () => {
    const fetcher = vi.fn(async () => response({ id: "task-1", team_id: "team-1" }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.createFollowUpTask({
      branch_id: "branch-1",
      contact_id: "contact-1",
      client_request_id: "team-task-request-1",
      team_id: "team-1",
      priority: 2,
    });
    await api.createFollowUpTask({
      branch_id: "branch-1",
      contact_id: "contact-1",
      client_request_id: "staff-task-request-1",
      assignee_profile_id: "staff-1",
      priority: 2,
    });
    expect(JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ team_id: "team-1" });
    expect(JSON.parse(String((fetcher.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toMatchObject({ assignee_profile_id: "staff-1" });
    expect(() => api.createFollowUpTask({
      branch_id: "branch-1",
      contact_id: "contact-1",
      client_request_id: "invalid-task-request-1",
      team_id: "team-1",
      assignee_profile_id: "staff-1",
      priority: 2,
    } as never)).toThrow(/Exactly one non-empty task assignment target/);
  });

  it("routes follow-up handoffs through the branch-scoped Worker assignment endpoint", async () => {
    const fetcher = vi.fn(async () => response({ id: "task-1", assignee_user_id: "staff-user-2" }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.reassignFollowUpTask("branch-1", "task-1", {
      assignee_profile_id: "staff-profile-2",
      reason: "Transfer to the assigned field worker for continuity.",
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/followup/tasks/task-1/assign");
    expect(new URL(url).searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(JSON.parse(String(init.body))).toEqual({
      assignee_profile_id: "staff-profile-2",
      reason: "Transfer to the assigned field worker for continuity.",
    });
  });

  it("sends assigned Prayer inbox branch scope only in the trusted header", async () => {
    const fetcher = vi.fn(async () => response({ requests: [], total: 0, limit: 25, offset: 0 }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    await api.listAssignedPrayerRequests("branch-1", { limit: 25, offset: 0 });

    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/pastoral/prayer/assigned");
    expect([...parsed.searchParams.keys()]).toEqual(["limit", "offset"]);
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("routes event-flyer uploads through the Worker using cookie credentials", async () => {
    const data = {
      object_path: "events/branch-1/event-1/flyer.png", mime_type: "image/png", size_bytes: 20,
      signed_url: "https://storage.example/private-flyer", signed_url_expires_in: 900,
    };
    const fetcher = vi.fn(async () => response(data));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const file = new Blob(["01234567890123456789"], { type: "image/png" }) as File;
    const result = await api.uploadEventFlyer("branch-1", "event-1", file);
    expect(result.data.object_path).toContain("event-1");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/events/event-1/flyer");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(init.credentials).toBe("include");
    expect(init.body).toBeInstanceOf(FormData);
  });

  it("routes notifications and event assignment reads to Cloudflare Worker endpoints", async () => {
    const fetcher = vi.fn(async () => response([]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.listStaffNotifications("branch-1");
    await api.getEventAssignments("branch-1", "event-1");
    const calls = fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(new URL(calls[0][0]).pathname).toBe("/api/v1/notifications");
    expect(new URL(calls[1][0]).pathname).toBe("/api/v1/events/event-1/assignments");
    for (const [, init] of calls) {
      expect(init.credentials).toBe("include");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
  });

  it("rejects insecure hosted API origins", () => {
    expect(() => new CmiApiClient({ apiUrl: "http://api.example.com" })).toThrow(/HTTPS/);
  });

  it("routes public published content to the anonymous Worker projection", async () => {
    const fetcher = vi.fn(async () => response({ profile: {}, welcome_messages: [] }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.getPublicContent("church-profile", { branch_id: "branch-1" });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/public-content");
    expect(parsed.searchParams.get("resource")).toBe("church-profile");
    expect(parsed.searchParams.get("branch_id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
  });
  it("binds the native fetch receiver when using the default browser fetch", async () => {
    const originalFetch = globalThis.fetch;
    const fetcher = vi.fn(function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Promise.resolve(response({ user: { id: "staff-user" }, branches: [] }));
    });
    globalThis.fetch = fetcher as unknown as typeof fetch;
    try {
      const api = new CmiApiClient();
      await expect(api.getStaffSession()).resolves.toMatchObject({
        data: { user: { id: "staff-user" } },
      });
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });


  it("routes staff role assignment and dual-control reviews through the Worker", async () => {
    const fetcher = vi.fn(async () => response([]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.assignStaffRole("branch-1", "staff-1", "coordinator", "Approved ministry appointment.");
    await api.revokeStaffRole("branch-1", "assignment-1", "Role no longer required.");
    await api.listAdminElevationRequests("branch-1");
    await api.requestAdminElevation("branch-1", "staff-2", "Approved pastoral appointment.");
    await api.reviewAdminElevation("branch-1", "elevation-1", "approve", "Second administrator verified.");
    await api.listAdminRevocationRequests("branch-1");
    await api.requestAdminRevocation("branch-1", "admin-assignment-1", "Role holder is leaving office.");
    await api.reviewAdminRevocation("branch-1", "revocation-1", "reject", "The request lacks supporting evidence.");

    const calls = fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => [new URL(url).pathname, init.method ?? "GET"])).toEqual([
      ["/api/v1/staff/roles", "POST"],
      ["/api/v1/staff/roles/assignment-1", "DELETE"],
      ["/api/v1/staff/role-elevations", "GET"],
      ["/api/v1/staff/role-elevations", "POST"],
      ["/api/v1/staff/role-elevations/elevation-1/approve", "POST"],
      ["/api/v1/staff/role-revocations", "GET"],
      ["/api/v1/staff/role-revocations", "POST"],
      ["/api/v1/staff/role-revocations/revocation-1/reject", "POST"],
    ]);
    for (const [, init] of calls) {
      expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
      expect(init.credentials).toBe("include");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
  });

  it("submits one Arkesel sandbox message with branch-scoped cookie auth", async () => {
    const fetcher = vi.fn(async () => response({
      accepted: true,
      provider: "Arkesel",
      mode: "sandbox",
      sender: "PCGMissions",
      provider_message_id: "sandbox-message-1",
      message: "Sandbox accepted; not delivered to mobile networks.",
    }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    const result = await api.sendSmsSandboxTest("branch-1", {
      recipient: "+233241234567",
      message: "Test message",
    });

    expect(result.data.mode).toBe("sandbox");
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/sms/sandbox-test");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      recipient: "+233241234567",
      message: "Test message",
    });
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    expect(init.credentials).toBe("include");
  });

  it("checks the Arkesel API key through a read-only Worker endpoint", async () => {
    const fetcher = vi.fn(async () => response({
      connected: true,
      provider: "Arkesel",
      checked_at: "2026-11-29T12:00:00.000Z",
      message: "Arkesel accepted the preview API key.",
    }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.checkSmsSandboxConnection("branch-1");
    expect(result.data.connected).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/sms/provider-check");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("rejects invalid Ghanaian SMS sandbox recipients before making a request", async () => {
    const fetcher = vi.fn(async () => response({ accepted: true }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    expect(() => api.sendSmsSandboxTest("branch-1", {
      recipient: "0241234567",
      message: "Test message",
    })).toThrow("Ghanaian mobile number");
    expect(fetcher).not.toHaveBeenCalled();
  });


  it("sends stable idempotency keys for contact notes and interactions", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      data: { id: "activity-1" },
      request_id: "cloudflare-test",
      idempotent_replay: true,
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    const note = await api.createContactNote(
      "branch-1", "contact-1", { body: "Arranged a follow-up call." }, "note-request-001",
    );
    const interaction = await api.createContactInteraction(
      "branch-1", "contact-1", {
        interaction_type: "call",
        occurred_at: "2026-12-10T10:00:00.000Z",
        outcome_code: "answered",
        summary: "Spoke with visitor.",
      }, "interaction-request-001",
    );

    expect(note.idempotent_replay).toBe(true);
    expect(interaction.idempotent_replay).toBe(true);
    const calls = fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/api/v1/contacts/contact-1/notes",
      "/api/v1/contacts/contact-1/interactions",
    ]);
    expect(calls.map(([, init]) => new Headers(init.headers).get("Idempotency-Key"))).toEqual([
      "note-request-001",
      "interaction-request-001",
    ]);
    for (const [, init] of calls) {
      expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
      expect(init.credentials).toBe("include");
    }
  });

  it("rejects invalid contact activity idempotency keys before making a request", async () => {
    const fetcher = vi.fn(async () => response({ id: "should-not-exist" }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    expect(() => api.createContactNote("branch-1", "contact-1", { body: "A note." }, "short"))
      .toThrow("A valid note idempotency key is required.");
    expect(() => api.createContactInteraction("branch-1", "contact-1", { interaction_type: "call" }, "short"))
      .toThrow("A valid interaction idempotency key is required.");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("loads chat history with a stable cursor and exposes the next-page metadata", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      data: [{
        id: "message-older",
        conversation_id: "conversation-1",
        branch_id: "branch-1",
        sender_profile_id: "staff-1",
        body: "Earlier message",
        reply_to_message_id: null,
        created_at: "2026-12-11T09:00:00.000Z",
        edited_at: null,
        deleted_at: null,
      }],
      request_id: "chat-history-page",
      has_more: true,
      next_cursor: { before: "2026-12-11T09:00:00.000Z", cursor_id: "message-older" },
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    const result = await api.listChatMessages("branch-1", "conversation-1", {
      limit: 60,
      before: "2026-12-11T09:30:00.000Z",
      cursor_id: "message-newer",
    });

    expect(result.data[0].id).toBe("message-older");
    expect(result.has_more).toBe(true);
    expect(result.next_cursor).toEqual({
      before: "2026-12-11T09:00:00.000Z",
      cursor_id: "message-older",
    });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/chat/conversations/conversation-1/messages");
    expect(parsed.searchParams.get("limit")).toBe("60");
    expect(parsed.searchParams.get("before")).toBe("2026-12-11T09:30:00.000Z");
    expect(parsed.searchParams.get("cursor_id")).toBe("message-newer");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
  });

  it("routes Admin contact assignment progress summary through Cloudflare", async () => {
    const fetcher = vi.fn(async () => response([{
      assignee_type: "unassigned",
      assignee_profile_id: null,
      assignee_name: "Unassigned",
      contact_count: 3,
      open_task_count: 2,
      overdue_task_count: 1,
      completed_task_count: 0,
    }]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.listContactAssignmentSummary("branch-1");

    expect(result.data[0].contact_count).toBe(3);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe("/api/v1/contacts/assignment-summary");
    expect(parsed.searchParams.get("branch_id")).toBe("branch-1");
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
  });

});


  it("checks saved push subscription state through the authenticated Cloudflare Worker", async () => {
    const fetcher = vi.fn(async () => response({ subscribed: true }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    const result = await api.checkStaffPushSubscription(
      "branch-1", "https://fcm.googleapis.com/fcm/send/opaque-device-token",
    );
    expect(result.data.subscribed).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URL(url).pathname).toBe("/api/v1/notifications/push/subscriptions/status");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      branch_id: "branch-1",
      endpoint: "https://fcm.googleapis.com/fcm/send/opaque-device-token",
    });
    expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
  });


describe("PCG Chat interaction API", () => {
  it("sends reply metadata with the normal idempotent message request", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      data: {
        id: "message-reply-001", conversation_id: "conversation-1",
        branch_id: "branch-1", sender_profile_id: "staff-1",
        body: "Reply", reply_to_message_id: "message-root-001",
        created_at: "2026-12-13T09:00:00.000Z", edited_at: null, deleted_at: null,
      }, request_id: "request-1",
    }), { status: 201, headers: { "Content-Type": "application/json" } }));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);
    await api.sendChatMessage("branch-1", "conversation-1", "Reply", "request-1234567890", "message-root-001");
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ body: "Reply", reply_to_message_id: "message-root-001" });
  });
  it("maps every rich Chat interaction to its Cloudflare Worker route", async () => {
    const fetcher = vi.fn(async () => response([]));
    const api = new CmiApiClient({}, async () => null, fetcher as typeof fetch);

    await api.toggleChatReaction("branch-1", "conversation-1", "message-1", "🙏");
    await api.listChatPins("branch-1", "conversation-1");
    await api.pinChatMessage("branch-1", "conversation-1", "message-1");
    await api.unpinChatMessage("branch-1", "conversation-1", "message-1");
    await api.listSavedChatMessages("branch-1", "conversation-1");
    await api.saveChatMessage("branch-1", "conversation-1", "message-1");
    await api.unsaveChatMessage("branch-1", "conversation-1", "message-1");
    await api.editChatMessage("branch-1", "conversation-1", "message-1", "Edited message");
    await api.deleteChatMessage("branch-1", "conversation-1", "message-1");
    await api.forwardChatMessage(
      "branch-1", "conversation-2", "conversation-1", "message-1", "forward-request-123456",
    );

    const calls = fetcher.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => ({
      path: new URL(url).pathname,
      method: init.method,
    }))).toEqual([
      { path: "/api/v1/chat/conversations/conversation-1/messages/message-1/reaction", method: "POST" },
      { path: "/api/v1/chat/conversations/conversation-1/pins", method: "GET" },
      { path: "/api/v1/chat/conversations/conversation-1/pins", method: "POST" },
      { path: "/api/v1/chat/conversations/conversation-1/pins/message-1", method: "DELETE" },
      { path: "/api/v1/chat/conversations/conversation-1/saved", method: "GET" },
      { path: "/api/v1/chat/conversations/conversation-1/messages/message-1/save", method: "POST" },
      { path: "/api/v1/chat/conversations/conversation-1/messages/message-1/save", method: "DELETE" },
      { path: "/api/v1/chat/conversations/conversation-1/messages/message-1", method: "PATCH" },
      { path: "/api/v1/chat/conversations/conversation-1/messages/message-1", method: "DELETE" },
      { path: "/api/v1/chat/conversations/conversation-2/forward", method: "POST" },
    ]);

    for (const [, init] of calls) {
      expect(new Headers(init.headers).get("X-Branch-Id")).toBe("branch-1");
      expect(init.credentials).toBe("include");
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
    }
  });

});
