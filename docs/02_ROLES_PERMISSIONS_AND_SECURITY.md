# PCG Missions — Roles, Permissions & Security

**Current baseline:** 29 November 2026  
**Scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Parent:** [Master Product Specification](00_MASTER_PRODUCT_SPECIFICATION.md)

## 1. Authorization principles

- Deny by default and grant only the capabilities needed by retained workflows.
- The six-role catalogue is fixed for the current product.
- A user may hold multiple active roles; capabilities combine only where explicitly granted.
- Effective access is still constrained by branch, team, event, assignment, record and sensitive-field scope.
- The Cloudflare Worker is authoritative for business authorization. UI visibility is not authorization.
- Sensitive prayer/pastoral records have stricter controls than ordinary contact data.
- Anonymous public access is read-only and limited to allowlisted church profile, Public Events, Daily Word and digital resources.

## 2. Role catalogue

| Role code | Display name | Primary responsibility |
|---|---|---|
| admin_pastor | Admin/Pastor | Church-level account and staff governance, permitted team administration and explicitly granted oversight |
| coordinator | Coordinator | Coordinate retained contact, follow-up, event and permitted ministry operations |
| team_leader | Team Leader | Team-scoped follow-up and event staffing |
| field_worker | Field Worker | Online field capture and authorised assigned contact work |
| follow_up_volunteer | Follow-up Volunteer | Assigned follow-up tasks and permitted contact work |
| prayer_intercessor | Prayer Intercessor | Read only prayer requests explicitly assigned to them |

These descriptions are not a grant list. Never infer a capability from a role's name or general responsibility.

## 2.1 Follow-up queue management versus task execution

Manual creation of a follow-up queue item is a supervisory queue-management action. It is distinct from working a task that has already been assigned.

| Role | Manual task creation | Assignment scope |
|---|---|---|
| Admin/Pastor | Allowed | Active branch |
| Coordinator | Allowed | Active branch |
| Team Leader | Allowed | Active team only |
| Field Worker | Not allowed | Executes currently assigned work |
| Follow-up Volunteer | Not allowed | Executes currently assigned work |
| Prayer Intercessor | Not allowed | No visitor follow-up task access |

The Worker requires an active supervisory role and matching create/assign capabilities at the same scope. A stale or over-broad capability grant alone must not elevate an execution-only role. A staff member with multiple active roles may use supervisory actions only when the supervisory role is active in the selected branch and the scope checks pass. Contact assignment creation, assignment deletion/revocation and follow-up task reassignment use the same active supervisory-role boundary and record scope. An execution-only role cannot transfer responsibility, even if an over-broad capability grant appears in its session.

Field Workers and Follow-up Volunteers may update the permitted status of work already assigned to them and record task-related interactions. They cannot create arbitrary queue items, self-assign new queue work, reassign another person, or change supervisor-controlled priority, due date or task instructions.

**Limited next-action continuation:** An assigned worker may submit a follow-up report against a contact currently assigned to them. When the outcome requires another action and a due time is provided, that report may atomically create one linked next-action task. It remains with the current contact assignee/team and is linked to the report for auditability. This exception is not permission to create arbitrary tasks or choose another recipient.


## 3. Multi-role and scope behavior

- A person may have multiple current role assignments.
- Effective capabilities combine from active grants, subject to each grant's scope mode.
- Revoking or ending a role assignment must recalculate effective access and revoke sessions where required.
- A team role does not grant branch-wide access. A branch role does not bypass record-level or sensitive-field rules.
- Event assignment is separate from general team membership.
- Every role/capability change must be audited with actor, target, before/after state and timestamp.

## 4. Required authorization checks

Every protected operation evaluates:

1. Valid Better Auth session and active staff account.
2. Exact active capability and scope mode.
3. Active branch context and the staff member's current role assignment.
4. Team membership/leadership where the resource is team-scoped.
5. Event assignment and event role where the resource is event-scoped.
6. Contact ownership, assignment or explicit share where relevant.
7. Specific Prayer assignment or separate audited oversight capability.
8. Resource publication state for anonymous public reads.

Never use a frontend role label as a substitute for these checks.

## 5. Sensitive pastoral records

- Prayer narratives and pastoral-care notes are restricted.
- Prayer Intercessors can read only requests currently assigned to them.
- Privileged oversight requires an explicitly granted oversight capability, an allowlisted reason code and an append-only audit record.
- Do not copy pastoral narratives into ordinary contact notes, follow-up task notes, notification payloads, SMS, logs or support diagnostics.
- A missing capability must fail closed. Do not silently fall back to Admin access.

## 6. Public and staff boundary

Anonymous visitors may read only:

- Configured public church profile and simple welcome introduction.
- Published Public Events and allowlisted event details/flyer.
- Published Daily Word.
- Published digital resources and configured public contact links.

Anonymous visitors cannot read:

- Staff directory, role assignments or private account information.
- Contact records, phone/email identity fields, notes, follow-up tasks or assignments.
- Prayer requests or pastoral records.
- Draft/unpublished content.
- Event staff assignments, attendee lists, attendance, check-in or closeout data.

There are no public RSVP, visitor self-registration, QR registration or attendee write endpoints.

## 7. Authentication and session security

The active application uses Better Auth through the Cloudflare Worker. The browser communicates through same-origin authentication routes and secure HttpOnly session cookies. Supabase Auth is not the active sign-in provider.

- Staff accounts are provisioned by an authorised administrator.
- First-login temporary credentials are short-lived and must be replaced with a private permanent password.
- Passwords are handled by Better Auth and must never be stored or logged in plaintext by application code.
- Recovery follows the administrator-mediated process and must not reveal whether an account exists.
- Reset, deactivation and suspected compromise must revoke other active sessions according to the account lifecycle.
- Never return credentials or reset secrets to an administrator's client after initial one-time handoff.
- Apply request throttling, generic failure responses, TLS, secure cookie settings and audit events.

## 8. PWA and offline data protection

The PWA installable shell is retained, but protected operational data is online-only.

- Do not cache contacts, staff profiles, follow-up tasks, Prayer records, attendance, private event data, API responses or credentials for offline access.
- Do not provide queued offline contact capture or offline event check-in.
- A request requiring protected data must have a valid online session and pass current Worker authorization.

## 9. Database and API controls

- Keep Cloudflare D1 as the primary application database and access it through trusted Worker routes.
- Use parameterized SQL and allowlisted response projections.
- Retired Calendar, Announcement, Sermon/Welcome-message, Ministry Reports and Service-Area API prefixes return 404 before D1 access.
- Inactive capabilities cannot authorize a request; historical capability/grant rows may be retained for audit and migration traceability.
- Do not delete historical report/service-area data until foreign keys, audit and retention requirements are separately reviewed.
- Public-content projection is read-only and explicitly allowlisted.
- Never expose private KV objects by public object URLs.
- Test negative access for every role and relevant scope combination.

## 10. SMS authorization and privacy

- Live SMS dispatch remains disabled.
- The Arkesel integration under review is sandbox-only and must force sandbox mode in every test.
- Provider credentials and webhook signing secrets remain server-side Worker secrets.
- Do not rotate/replace the current provider key without explicit owner approval.
- If live messaging is separately enabled in the future, it requires explicit send capability, contact scope, consent/opt-out, sender identity, approved content, rate/cost limits, idempotency and delivery audit.
- Do not send Prayer narratives, pastoral notes, credentials or secrets.
- WhatsApp automation and broadcast announcements are not included.

## 11. Security acceptance matrix

| Test | Expected result |
|---|---|
| Unauthenticated staff API request | Denied |
| Deactivated staff session reused | Revoked/denied |
| Field Worker requests unrelated contact by ID | Denied |
| Team Leader accesses another team's restricted record | Denied |
| Prayer Intercessor requests another intercessor's Prayer record | Denied |
| Prayer Intercessor requests unassigned Prayer record | Denied |
| Oversight read without reason code or grant | Denied and no narrative returned |
| Client forges role/capability metadata | No privilege change |
| Anonymous visitor requests unpublished Event | Not found/denied |
| Anonymous visitor attempts RSVP/attendee creation | Not found/denied |
| Anonymous visitor requests contact or attendee directory | Denied |
| Retired Calendar/Announcements/Content/Reports/Areas route requested | 404 before D1 access |
| Retired capability is presented to Worker authorization | Denied |
| Staff task handoff targets an inactive/out-of-scope user/team | Denied |
| Arkesel sandbox test omits or disables sandbox mode | Request rejected; no live dispatch |
| Routine CI or preview deploy attempts a live SMS | No live provider request |
| Private event-media object requested without valid signed access | Denied |

## 12. Capability catalogue and change control

The D1 capability catalogue and role-capability grants are the source of authorization. The presence of an inactive catalogue row is historical metadata, not permission. PR #218 adds a forward-only migration to deactivate capabilities for retired modules while preserving their records and grant history.

A scope change that adds a module or expands permissions requires explicit product-owner approval, a capability/security review, migration and test updates, and release control. Do not reintroduce the removed modules simply because old PostgreSQL proposals or API contracts contain their names.

## 13. Outstanding governance gates

- Final authenticated browser acceptance for all retained roles and workflows.
- Church-approved data retention, correction, deletion and subject-request procedures.
- Privacy/controller compliance and notice before loading real congregant data.
- Provider, sender, consent and suppression approval before any live SMS.
- Restore/backup verification and operational support procedures.
