# PCG Missions — Functional Requirements & Workflows

**Current scope baseline:** 29 November 2026  
**Parent:** [Master Product Specification](00_MASTER_PRODUCT_SPECIFICATION.md)  
**Scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)

This document describes the retained product. Historical v2.1 requirements and older API contracts do not restore removed modules. A feature is part of the product only when it appears in this scope baseline and is implemented, enabled and authorised in the target environment.

## 1. Staff access and workspace

- Staff sign in with their provisioned email address and password through Better Auth, served by the Cloudflare Worker.
- The browser uses the same-origin authentication/API routes and secure HttpOnly session cookies. It does not authenticate directly with Supabase.
- Staff accounts are provisioned by an authorised administrator; public self-registration for staff is not available.
- First-login temporary credentials must be replaced with a private password before normal workspace use. Password recovery is administrator-mediated under the approved account-recovery process.
- The active role model has six roles: Admin/Pastor, Coordinator, Team Leader, Field Worker, Follow-up Volunteer and Prayer Intercessor.
- Users may hold multiple active roles. Effective access is constrained by branch, team, event, assignment and record-level scope.
- Sign-out is required on shared devices. Credentials, reset tokens and session data must never be shared.

**Acceptance:** Unauthenticated users cannot enter staff routes or call protected APIs. A user sees only the pages, actions and records permitted by current role grants and assignment scope.

## 2. Contacts and field capture

- Authorised staff can capture and maintain visitor/contact records.
- Keep required fields minimal for practical field entry. Collect only information needed for the ministry purpose.
- Record the contact source and useful follow-up context. Do not ask for or assign a Service Area.
- Support ordinary notes, interaction history, assignment and controlled handoff.
- Detect possible duplicates and allow a permitted merge only when history preservation and audit requirements are met.
- Phone and email values are separately protected identity fields; UI visibility does not itself grant access.

**Acceptance:** A permitted user can capture, find and update a contact within scope. Identity fields remain redacted without the relevant capability, and contact history remains attached to the surviving record after an authorised merge.

## 3. PWA installation and offline boundary

- Retain the installable PWA experience and a static application shell.
- Keep staff, contact, follow-up, prayer, attendance and other operational data online-only.
- Do not cache authenticated API responses, contact records, attendance records, credentials or pastoral information for offline use.
- Do not expose queued offline contact capture, offline check-in or sync-reconciliation workflows.

**Acceptance:** The application shell may load as a PWA, but protected operational records require a valid online session and server-authorised request.

## 4. Follow-up assignments and workload

- Authorised staff create follow-up tasks linked to contacts.
- Tasks may include a due date, priority and ordinary operational note.
- A task has one active primary target: an authorised staff member or an active team.
- Permitted users may assign, reassign or hand off work within their capability and team/branch scope.
- Assignees can view due and overdue tasks, record progress and completion, and review task history.
- Assignment, handoff, status changes and reminders must preserve actor and timestamp history.
- Internal notifications may inform staff about task assignment, handoff and operational actions. They are private per-recipient notifications, not church-wide announcements.

**Acceptance:** Task reads and mutations enforce current contact, team and assignment scope. Reassignment cannot create two simultaneous primary targets or expose unrelated contact records.

## 5. Prayer and restricted pastoral access

- Prayer requests are handled through the restricted Prayer workflow.
- A Prayer Intercessor can access only requests explicitly assigned to them.
- Any privileged pastoral oversight must use its separate capability, an approved reason code and an auditable read.
- Prayer narratives and pastoral notes must not be copied into ordinary contact notes, follow-up task notes, SMS content or broad notification messages.
- Do not infer pastoral access from an Admin/Pastor label alone; the exact capability and scope are required.

**Acceptance:** A user without the appropriate assigned or oversight permission cannot discover or read a prayer record, including by guessing an identifier or using a different API route.

## 6. Events and staff attendance

- Events remain a retained product area.
- Authorised staff manage event details including title, description, date/time, venue and optional flyer.
- Public Events display upcoming published event details to visitors without requiring staff sign-in.
- Public event details may include a published flyer. The public projection must expose only allowlisted fields.
- Staff assignment and team assignment to an event remain subject to event and team scope.
- Staff-controlled attendee records, check-in and closeout are retained temporarily because the current check-in/closeout lifecycle depends on those records.
- The current staff pre-registration workflow must not be presented as public registration. A direct attendance-entry design must be delivered and accepted before its underlying registration dependency is removed.
- No public visitor RSVP, self-registration, attendee form, QR registration or transport reservation is included.

**Acceptance:** Anonymous visitors can read published public event details only. They cannot create attendees or access staff assignments, attendee lists, check-in data, closeout notes or private event metadata. Authorised staff can complete the retained event workflow within event scope.

## 7. Communications and SMS safety

- Internal staff notifications remain available for operational events. They are not broadcast announcements.
- The product does not include an announcement authoring, publishing or broadcasting module.
- SMS dispatch is disabled unless the provider, sender identity, consent/opt-out, privacy, cost, capability and audit controls have been separately approved and enabled.
- The Arkesel sandbox integration is for non-production testing only and must force sandbox mode. A successful sandbox call is not a live message and is not proof of production readiness.
- Do not rotate or replace an existing provider credential as part of routine testing. Credential replacement requires explicit owner approval.
- Never include prayer narratives, pastoral details, credentials or other secrets in a message.
- WhatsApp automation is not included.

**Acceptance:** No routine test can send a live SMS. Every permitted provider operation is server-side, capability-checked, rate-limited and auditable; provider acceptance is distinct from delivery.

## 8. Public visitor site and retained content

The public visitor site is separate from the authenticated staff workspace. It displays only:

- Public church profile and contact/social information.
- One simple welcome introduction from the church profile, with a safe static fallback.
- Upcoming published Public Events and their allowlisted details.
- Daily Word.
- Published digital resources.

The public site does not display sermon feeds, announcement feeds or separately managed welcome messages. Public event discovery does not imply registration or attendee intake.

**Acceptance:** Anonymous reads return only explicitly published and approved public fields. No public write route may create a contact, RSVP, registration or attendee.

## 9. Teams and membership

- Retain the minimum Teams and active-membership functionality needed for follow-up assignment, team-scoped access and event staffing.
- Team roster changes are limited to authorised administrators and the operational needs of retained workflows.
- Preserve membership history and audit events when a membership ends.
- Service-Area administration, area coverage assignment, territory mapping and area-planning are excluded.
- Contact records may contain historical Service-Area references until a separately reviewed retention and foreign-key migration is approved. Such references must not restore Service-Area UI or assignment operations.

**Acceptance:** Team membership and follow-up assignment continue to work. No Service-Area management screen, capability or Worker API is exposed.

## 10. Operational visibility

- Provide operational dashboard counts and workload indicators derived from retained contacts, follow-up tasks, Events and attendance records.
- Preserve security/audit history and private staff notifications needed to operate the retained workflows.
- Do not provide a standalone typed Ministry Reports authoring, submission, review, export or approval module.

**Acceptance:** Dashboard values respect the source records' access scopes. No general report-writing or report-review workflow is exposed.

## 11. Explicit exclusions

The following are not part of the current product and must not be reintroduced without a separately approved scope change:

- Standalone Calendar.
- Announcements and broadcast publishing.
- Sermon management or sermon publishing/feed.
- Separate Welcome-message management.
- Service-Area management and coverage planning; broad standalone team administration beyond the minimum team tools described above.
- Standalone Ministry Reports and report review/export.
- Public Event Registration, RSVP, QR registration or attendee intake.
- Transport reservation and transport coordination.
- Offline operational-data caching, offline contact capture or offline check-in.
- WhatsApp automation, discipleship lesson paths, territory/response maps, testimonies feeds, printed-tract inventory and seeker-facing AI tools.
- Multi-church network administration.

## 12. Cross-cutting acceptance

1. All six roles are checked through server-side capabilities and current scope; navigation visibility is not an authorization control.
2. Direct API access to removed modules returns not found and does not query the database.
3. Public Events remain readable while public RSVP and attendee write routes remain unavailable.
4. Contacts, notes, follow-up assignment, handoff and internal notifications continue to work.
5. Team membership still supports follow-up and event staffing without Service-Area management.
6. Assigned-only prayer access and reason-coded oversight remain enforced and audited.
7. No public announcement/sermon/welcome-message feed or standalone Ministry Reports module is exposed.
8. No offline cache contains protected operational data.
9. No unapproved test can send live SMS or change provider credentials.
10. Each retained workflow has loading, empty, validation, failure and success states.
