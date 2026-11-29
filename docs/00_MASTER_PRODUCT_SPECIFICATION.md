# CMI Follow-up — Master Product Specification

**Product:** Church on Missions International (CMI) Follow-up  
**Repository:** `Elgit4/PCG_Missions`  
**Specification version:** 2.1  
**Baseline date:** 7 November 2026  
**Status:** Consolidated requirements baseline for stakeholder validation  
**Supersedes:** Conflicting ChurchConnect-era role, registration, assignment and messaging assumptions. SMS requirements for CMI are defined exclusively by this specification.

## 1. Product definition

CMI Follow-up is a focused church missions and visitor follow-up application supporting field capture, contact management, follow-up assignments, restricted prayer access, Events, staff attendance/check-in, team-supported assignments and a public visitor site. The owner-directed scope decision dated 29 November 2026 supersedes the earlier standalone Calendar, Announcements, Sermons, Welcome-message management, Teams & Service Areas and Ministry Reports modules.

The product has two connected experiences:
- **Staff workspace:** authenticated, role- and assignment-scoped operational tools.
- **Public visitor site:** unauthenticated church profile, simple welcome introduction, upcoming public Events, Daily Word, digital resources and contact links. Public visitor registration/RSVP is not part of the product.

The application supports one configured church instance and its branch context. It is not a multi-church network administration platform.

## 2. Authoritative requirements and precedence

The supplied **CMI Follow-up App Guide** is the historical functional source for this v2.1 baseline. For the seven scope decisions recorded in [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md), Document 49 takes precedence and supersedes any conflicting requirements below. For retained workflows, this specification and supporting documents remain implementation references; neither is proof that a capability is deployed.

Where earlier ChurchConnect documents conflict with this baseline, this specification takes precedence unless superseded by the newer owner-directed scope decisions in Document 49. The earlier two-role model, staff-only registration, manual-only event intake and mandatory primary-assignee assumptions are superseded. This CMI baseline explicitly includes manual, bulk and rule-triggered SMS; legacy SMS descriptions do not define the current implementation.

A guide description is a target capability description, not proof that a feature is implemented. The implementation status of each capability must be verified independently.

## 3. Product boundaries

### Included
- Staff authentication using Supabase Auth **email and password**, short-lived temporary-password onboarding and mandatory first-login replacement.
- Six operational roles, with users permitted to hold more than one role.
- Permission- and scope-controlled staff workspace.
- Contact directory, field capture, notes, history, duplicate review/merge and assignment.
- Follow-up lists and items with due dates, priorities, notes, completion and overdue visibility.
- Offline capture is a future capability and is disabled for the initial production release until device-local security and sync recovery controls pass.
- Restricted prayer requests and pastoral care records, including assignment and expiry.
- Care contacts, groups, care summaries and call/visit outcome recording.
- Events with public discovery/details, staff assignments, staff-controlled attendance/check-in and event closeout. Public visitor registration/RSVP and Transport are excluded.
- SMS communications: approved individual messages and configured follow-up reminders, subject to consent, provider, authorization and dispatch controls. No announcement/broadcast module is included.
- Public church visitor site with church profile, a simple welcome introduction, upcoming Events, Daily Word, digital resources, social links and public contact links.
- Team and active-membership primitives required for follow-up assignment, team-scoped access and event staffing; no service-area coverage administration.
- Church profile and public visitor information settings.

### Explicitly not included as complete services
- WhatsApp automation (unless separately approved); SMS is included in manual, bulk and automated forms.
- Discipleship lesson paths.
- Disengagement or retention alerts.
- Territory coverage maps or response maps.
- Testimonies/milestones feeds.
- Printed-tract inventory.
- Seeker-facing AI tools, interactive gospel journey, anonymous Q&A or feedback surveys.
- Multi-church network administration.
- Full offline application operation.
- PDF hosting; an optional tract PDF link may point to an existing public HTTPS file.

Do not advertise or promise excluded capabilities as available.

## 4. Roles and authorization model

The application has six operational roles:

1. **Admin / Pastor** — church-wide administration and account governance, with only explicitly granted operational permissions. Restricted pastoral oversight is a separate reason-coded, audited capability; exports remain disabled until a dedicated export workflow is implemented and authorized.
2. **Coordinator** — event coordination, church contact access, follow-up, prayer management and permitted team administration.
3. **Team leader** — team-scoped contacts, event staffing and follow-up coordination.
4. **Field worker** — field capture and assigned contact follow-up.
5. **Follow-up volunteer** — assigned/own contact follow-up.
6. **Prayer intercessor** — read-only access to prayer-request text actively assigned to them. No general contact identity, unassigned prayer discovery, request creation or assignment management by default.

A user may hold multiple roles. Effective capabilities are combined, but this does not remove record, church, team, event or assignment scope restrictions. Role labels alone must not grant unrestricted access. The exact capability matrix and administrator exceptions must be explicit, testable and enforced by trusted backend/database authorization, not merely by hiding UI controls.

Prayer requests and care notes are sensitive pastoral information. Access must be narrower than ordinary contact access. An intercessor sees only prayer requests assigned to them, subject to permitted administrator oversight. Unassigned prayer requests are visible only to roles authorized to review them.

## 5. Authentication and account lifecycle

- Staff sign in using email and password through Supabase Auth. Administrators issue only random, short-lived temporary passwords; users set and retain their own permanent passwords.
- Passwords are private credentials and must never be shared or exposed in support requests.
- Administrators provision and manage staff access according to their authority.
- Sign-out is required on shared devices; device locking is recommended.
- Use Supabase Auth for password hashing and sessions; never store or log plaintext passwords or temporary credentials. Apply generic rate-limited recovery, forced first-login password replacement, session revocation and audit events.
- A password must not be treated as a role or authorization claim.
- Public visitor pages and event discovery do not require staff sign-in; visitors cannot submit registrations or attendee details.

The temporary-password expiry, email delivery, forced replacement and administrator-reviewed recovery lifecycle are specified in the current authentication runbook and must pass staging tests before production.

## 6. Functional modules

| Module | Core capability |
|---|---|
| Authentication | Staff email/password sign-in, sign-out and account access lifecycle |
| Contacts | Contact records, capture, notes, history, duplicate merge and assignment |
| Follow-up | Lists, assigned work, due dates, priorities, outcomes and overdue tracking |
| Prayer | Restricted prayer requests, assignment, expiry, update and answered status |
| Care | Care directory/groups, summaries, calls/visits and status updates |
| Events | Public event discovery/details, staff assignments, attendance/check-in and closeout; no visitor RSVP or Transport |
| Communications | Approved individual and follow-up SMS workflows with consent and dispatch controls; no announcement module |
| Daily Word & digital resources | Manage and display retained daily-word and public digital-resource content |
| Public visitor site | Church profile, simple welcome introduction, public Events, Daily Word, digital resources and contact/social links |
| Team | Minimum team directory and active-membership administration required for assignments and event staffing |
| Church settings | Church profile and visitor-facing configuration |

Detailed functional flows and acceptance criteria are in [01 — Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md).

## 7. Core operating workflows

### 7.1 Field capture and contact lifecycle
A permitted staff member captures a contact from Contacts or an event workspace. Required fields remain minimal for field speed. Capture pickers provide configured source, area, age range and other options. A duplicate is reviewed and merged through the record actions when appropriate. Contacts retain notes, assignments and follow-up history.

### 7.2 Offline field capture
Offline mode is disabled for the initial production release. Do not store contact, pastoral or attendance records on devices. Re-enable only after encrypted local storage, device/session binding, expiry, sign-out recovery, reauthorization at sync and conflict handling are verified.

### 7.3 Follow-up
Contacts are organized into follow-up lists. Lists/items are assigned to team members according to permissions. Items can include scheduled date, priority and notes. Assignees see work in their assigned workspace. Completion is recorded after contact is made; overdue items remain visible until cleared, completed or reassigned under authorized rules.

### 7.4 Prayer and care
The target product supports prayer-request intake, assignment, expiry and status management. Under the current owner-directed grant baseline, only assigned prayer reads and separate audited Admin/Pastor oversight reads are enabled; creation, assignment, update, answered-status and deletion operations remain unavailable until their trusted workflows and grants are implemented. Care reads are limited to the same separate audited oversight path; assigned-care access and care mutation are not granted because no care-worker role is defined.

### 7.5 Events
Authorized staff create and publish public event details with date, time, location and an optional flyer. Visitors may discover events but cannot RSVP, register or submit attendee information. Authorised staff manage event assignments, team assignments, attendance/check-in and closeout. Team assignments remain limited to the event and the staff member's granted scope.

### 7.6 Public visitor information
Authorised staff maintain the church profile and public contact information. The visitor site uses one simple welcome introduction from the profile or a safe static default. It may display public Events, the retained Daily Word and digital resources. Sermon publishing and the separate welcome-message manager are excluded. Tract PDF references may link to an existing public HTTPS file; the application does not host PDF files as a service.

### 7.7 Operational visibility and Teams
The overview may show operational counts, assigned follow-up workload, overdue indicators and event attendance totals. There is no standalone typed ministry-report authoring, submission or review module. Teams and active memberships remain only to support follow-up assignment, team-scoped permissions and event staffing; service-area coverage administration is excluded.

## 8. Communications and SMS policy

SMS is a planned product capability in three modes, but all live dispatch modes are disabled until the provider, lawful basis/consent, sender, suppression, campaign controls and authorization gates are satisfied:
1. **Manual SMS:** an authorized staff member composes and sends an individual message from a permitted contact record.
2. **Bulk SMS:** an authorized user selects an allowed audience (for example, a team, event registrants or contacts within their scope), reviews recipient count and message, and explicitly confirms the campaign.
3. **Automated SMS:** approved follow-up events can enqueue configured contact or staff-assignee reminders. Public event-registration confirmations are excluded. Each trigger must be explicitly enabled, configurable and auditable; no unapproved trigger may send.

SMS requirements:
- Use a server-side SMS provider integration; provider credentials must never reach the browser.
- Maintain a normalized phone number, communication preference and evidence of consent or other church-approved lawful basis where applicable. Record the source and timestamp. Enforce suppression/opt-out and never send non-essential messages to opted-out or invalid recipients.
- Use approved templates, sender identity and message-length/segment estimates; show expected recipient count and estimated cost where provider data permits before bulk confirmation.
- Store message intent, sender/trigger, template/version, recipient reference, provider message ID, queued/submitted/delivered/failed/undeliverable status, timestamps and failure code. Do not treat provider acceptance as delivery.
- Use an outbox/queue, idempotency keys, bounded retries and rate limits to avoid duplicate sends. Failed messages must be visible to authorized operators.
- Enforce role, team, event and contact scope at send time, not just when selecting recipients.
- Never include prayer-request details, confidential pastoral notes, sensitive care narratives, PINs or other secrets in SMS. Use neutral wording for sensitive workflows.
- Bulk campaigns require a final review/confirmation step and audit record. Restrict campaign creation, audience selection and sending separately if the capability matrix requires it.
- Automated messages must be opt-in/configurable by trigger and template, respect an approved quiet-hours policy; do not enable automated sending until that policy is configured, and be cancellable/pausable by authorized administrators.
- Record and respect applicable consent, opt-out and Ghanaian telecommunications/provider requirements. Provider, sender-ID registration, pricing, throughput and regulatory setup must be validated before production.
- SMS is not WhatsApp. WhatsApp links remain user-initiated and are not represented as automated messaging.

## 9. Privacy, safety and data governance

- Collect only information needed for ministry follow-up.
- Respect consent and communication preferences.
- Keep prayer requests and pastoral notes private and scope them to authorized roles/assignments.
- Do not export or share attendee lists or sensitive details through public channels.
- Use role-, team-, event- and assignment-scoped access.
- Sign out on shared devices; never share passwords.
- Do not include passwords, temporary credentials or private visitor data in support requests.
- Church-approved retention, correction, deletion and data-subject request processes govern records.
- Audit sensitive access, account changes, role/capability changes, merges, exports, publication and other privileged actions.
- RLS and trusted server-side authorization must enforce access. Frontend route guards are not security controls.

## 10. Non-functional and quality requirements

- Mobile-first responsive PWA; core field workflows must be usable on small phones.
- Accessible forms, labels, keyboard operation, focus states, readable typography and sufficient contrast.
- Clear loading, empty, validation, error and success states; offline/sync states are required only if offline mode is later enabled.
- Reliable duplicate handling and safe contact merging with preserved history.
- If offline mode is later enabled, require idempotent sync and conflict handling; do not silently discard captures.
- Pagination and indexed search for growing contact, follow-up and event records.
- Secure sessions and credential handling; no plaintext password or temporary-credential storage/logging.
- Automated tests for role combinations, scope boundaries, prayer privacy, event permissions, attendance/check-in and public/staff separation.
- Use synthetic data during development and testing; production data requires church authorization and privacy controls.

## 11. Acceptance gates

The product is not ready for release until:
1. All six roles and multi-role combinations have an approved capability/scope matrix.
2. Supabase email/password authentication, temporary-password onboarding, first-login replacement, administrator-reviewed recovery and session revocation pass staging security tests.
3. Contact capture, duplicate merge and follow-up history work on mobile.
4. Offline mode remains disabled unless the encrypted device queue and sync recovery have passed security and reliability tests.
5. Prayer isolation is verified with positive and negative authorization tests.
6. Public Events expose only allowlisted event details; visitors cannot submit RSVP or attendee information.
7. Staff event assignments and attendance/check-in remain event-scoped.
8. Daily Word and digital-resource publication boundaries are enforced.
9. Operational dashboard counts are derived from authorised retained records, without a report-authoring module.
10. Public pages do not expose staff-only records or private content.
11. Manual, bulk and automated SMS pass consent, scope, queue, delivery-status, opt-out, cost-control and security tests; WhatsApp automation and all other listed future/held features remain absent or clearly disabled.
12. User guide, release notes and support procedures match the deployed application.

## 12. Current owner-directed implementation baseline and remaining gates

On 11 November 2026, the product owner authorized implementation of conservative standard defaults for all outstanding R-01–R-12 and D-01–D-13 decisions. The selected engineering baseline is recorded in [31 — Owner-Directed Safe-Default Decision Baseline](31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md) and summarized in the [decision register](11_CMI_STAKEHOLDER_DECISION_REGISTER.md). These defaults may be amended later through documented change control; they are not represented as church-board, pastoral, legal or regulatory sign-off.

The current implementation defaults are:
- One church and one configured operational branch; no multi-tenant administration.
- Least-privilege role/capability grants, scope checks on every request, minimized contact projections and separate reason-coded/audited pastoral reads.
- Supabase email/password with short-lived temporary onboarding credentials and mandatory first-login replacement.
- No public visitor registration, RSVP, QR registration or anonymous attendee writes are included in this product scope.
- Public event discovery with staff-managed attendance/check-in and closeout; no public RSVP, transport reservation or attendee intake.
- Offline mode disabled for the initial release.
- SMS provider dispatch, automation and campaigns disabled until Ghana-specific provider/sender, consent/suppression, quiet-hours, budget and security controls are verified.
- No exports, automated deletion or retention purge until their dedicated capability/workflow and approved schedule exist.
- No standalone Ministry Reports or report-review workflow; retain only operational dashboard summaries and audit history.

Remaining release gates are operational rather than unresolved engineering defaults: data-protection/controller compliance and privacy notice before real personal-data processing; provider and sender approvals before SMS; production email configuration; staging, backup/restore rehearsal, monitoring, independent security review of pastoral access, and user acceptance. Do not treat a target module description as proof that the module is live.

Track implementation and deployment status in [02 — Roles, Permissions & Security](02_ROLES_PERMISSIONS_AND_SECURITY.md), [05 — Implementation & Deployment Plan](05_IMPLEMENTATION_AND_DEPLOYMENT_PLAN.md) and [31 — Owner-Directed Safe-Default Decision Baseline](31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md).

## 13. Documentation map

- [01 — Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)
- [02 — Roles, Permissions & Security](02_ROLES_PERMISSIONS_AND_SECURITY.md)
- [03 — Data & Database Architecture](03_DATA_AND_DATABASE_ARCHITECTURE.md)
- [04 — Application Architecture & UI/UX](04_APPLICATION_ARCHITECTURE_AND_UI_UX.md)
- [05 — Implementation & Deployment Plan](05_IMPLEMENTATION_AND_DEPLOYMENT_PLAN.md)
- [09 — Database Design Validation Report](09_DATABASE_DESIGN_VALIDATION_REPORT.md)
- [10 — ERD-to-Physical Schema Traceability](10_ERD_TO_PHYSICAL_SCHEMA_TRACEABILITY.md)
- [11 — Stakeholder Decision Register](11_CMI_STAKEHOLDER_DECISION_REGISTER.md)
- [12 — RLS Policy & Security Test Plan](12_RLS_POLICY_AND_SECURITY_TEST_PLAN.md)
- [06 — Internal User Guide](CMI_FOLLOW_UP_APP_GUIDE.md)
- [Documentation index](README.md)

## 14. Implementation truth statement

This specification describes the target product. The retained ChurchConnect ERD artifacts, and any associated legacy SQL migrations or tests, belong to an earlier two-role model and must be treated as **legacy/provisional**, not as proof that this CMI model is implemented. They must be reconciled through a reviewed schema redesign and new migrations before deployment. Do not apply old migrations to a live project on the assumption that they implement this specification.
