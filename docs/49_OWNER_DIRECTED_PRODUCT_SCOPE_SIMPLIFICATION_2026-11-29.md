# PCG Missions — Owner-Directed Product Scope and Simplification Baseline

**Decision source:** Product-owner discussion recovered from 29 November 2026 conversation history  
**Repository baseline:** `main` at `62e91971cd4a577cfced469b4d5ef827d913c472`  
**Status:** Owner-directed product scope; PR #218 source-only, with no production mutation  
**Purpose:** Remove unnecessary standalone product areas without breaking the core missions, contact, follow-up, staff, prayer and public-events workflows.

## 1. Product purpose

PCG Missions is a focused church missions and visitor follow-up workspace. Its primary job is to help authorised church staff capture contacts, assign responsibility, complete follow-up, coordinate ministry work and handle restricted prayer requests. The public surface should make it easy for visitors to learn about the church and discover public events.

A feature being implemented or passing tests does not make it a required product feature. Product scope is governed by the owner-directed decisions below, not by the historical breadth of the original CMI Follow-up specification.

## 2. Seven owner-identified areas to remove or simplify

The owner identified these seven areas as irrelevant to the focused product and requested their removal:

1. Calendar
2. Announcements
3. Sermons
4. Welcome messages
5. Teams & Service Areas
6. Ministry Reports
7. Event Registration

These are product-area decisions. They do not authorise deleting shared data or backend primitives that other retained workflows depend on. Each dependency must be traced and migrated before any schema or API removal.

## 3. Required disposition and dependency boundaries

| Area | Product decision | What remains / migration boundary |
|---|---|---|
| Calendar | Remove the standalone Calendar workspace and calendar-management module. | Event date/time/location remain part of Events. Follow-up due dates and prayer scheduling remain in their own workflows. Do not delete shared date/time utilities or event fields. |
| Announcements | Remove the standalone announcement authoring/publishing module and public announcement feed. | Keep the internal notification centre for task assignment, review and operational alerts. Notifications are not a replacement broadcast/announcement channel. |
| Sermons | Remove sermon publishing and sermon-management functionality from PCG Missions. | Do not remove unrelated public church information or event content. |
| Welcome messages | Remove the separate welcome-message content manager and its CRUD workflow. | Keep one simple, static welcome/introduction area on the public visitor site, sourced from the church profile or a safe default. |
| Teams & Service Areas | Remove the broad standalone team/service-area administration product area and service-area coverage management. | Retain the minimum team and active-membership primitives required for follow-up assignment, team-scoped permissions and event staffing. Keep team roster administration only to the extent required to maintain those assignments. No territory maps or service-area planning. |
| Ministry Reports | Remove the standalone typed ministry-report submission, review and reporting module. | Keep operational dashboard counts, follow-up workload, overdue indicators, event attendance totals and security/audit history where they support retained workflows. Do not retain a general ministry-report authoring system. |
| Event Registration | Remove public visitor self-registration/RSVP and the separate staff registration, capacity and cancellation workflow. | Retain public event discovery and staff-controlled direct attendance/check-in and closeout. Preserve old registration records as historical data; do not expose attendee lists or registration endpoints publicly. |

## 4. Public Events are explicitly retained

Public Events are a required product capability and must not be removed with Calendar or Event Registration.

The public visitor site should support:
- A list of upcoming published events.
- Event title and a concise description.
- Date, start/end time and venue/location.
- A published event flyer or image when available.
- A clear event detail view that works on mobile and desktop.
- A useful empty state when no public events are available.

The public projection must remain allowlisted and must never expose staff assignments, private event drafts, attendee/contact records, attendance, closeout notes, internal comments or private media metadata.

Public event discovery does **not** imply public registration. Do not add RSVP, sign-up, public attendee intake, QR registration or anonymous writes.

PR #215 (public event discovery/detail expansion) is aligned with this direction. Keep it separate from the scope-removal work and review its checks before merge.

## 5. Retained core product areas

The focused product retains:
- Staff authentication, account provisioning, first-login password change and administrator-mediated recovery.
- Six-role capability-based authorization and audit.
- Overview/dashboard.
- Contacts, field capture, notes and interaction history.
- Follow-up assignments, reminders, task history, handoff and workload visibility.
- Restricted prayer access under the approved assignment and oversight rules.
- Events for staff planning, event staffing and controlled attendance/check-in/closeout.
- Internal notifications.
- Communications integration groundwork, including the preview-only Arkesel sandbox. Live SMS remains disabled unless separately approved.
- PWA installability and a static application shell, without offline caching of staff, contact, prayer or attendance data.
- Public church profile/contact information and public Events.

PR #216 (contact responsibility and follow-up workload visibility) supports the retained core and should remain separate from this scope cleanup. PR #217 (Arkesel sandbox) remains preview-only, unmerged and subject to the existing no-live-SMS/no-credential-rotation boundaries.

## 6. Implementation sequence and safety requirements

The seven removals must be implemented in dependency-aware stages:

1. Inventory navigation, routes, components, API client methods, Worker routes, capabilities, migrations, scheduled jobs, public projections, tests and documentation for each area.
2. Remove standalone navigation and public UI entry points only after mapping every dependent workflow.
3. Move or preserve required behaviour in the retained destination (for example, event scheduling stays in Events; task due dates stay in Follow-up).
4. Remove orphaned API routes and permissions only when no retained workflow uses them.
5. Remove schema objects only through forward-only migrations after proving they contain no retained data or foreign-key dependencies. Never drop production data as part of a UI cleanup.
6. Update tests to assert both retained behaviour and removed public/standalone entry points.
7. Reconcile all current specifications, README files, runbooks and release notes so excluded modules are not advertised as available.
8. Run typecheck, lint, unit tests, Worker tests, migration replay, role/scope negative tests and the public-site acceptance suite.

No production migration, production deployment, secret change, credential rotation, live SMS, destructive data deletion or PR merge is authorised by this scope baseline.

## 7. Current source observations (29 November 2026)

The original `main` baseline exposed separate staff navigation entries for Events, Calendar, Announcements, Content, Teams & Areas, Prayer and Reports. This PR removes the retired pages from the current staff page type, capability resolver and navigation.

The baseline public visitor site rendered Church updates, Recent messages and a welcome area alongside Upcoming gatherings in `web/src/components/PublicVisitorSite.tsx`. This PR removes the announcement and sermon feed sections, removes the Messages navigation anchor, and keeps a simple welcome paragraph sourced from the church profile with a static fallback. Public Events remain visible.

The public-content client types, methods and result shape are now simplified to church profile, Daily Word, digital resources and public Events.

The baseline staff workspace exposed Calendar, Announcements, Content and Reports as separate pages. The current `StaffPage` type and capability resolver now contain only retained pages; a legacy grant alone cannot restore a removed page. The Worker returns a consistent 404 before database access for the retired Calendar, Announcements, Sermons/Welcome-message content, Ministry Reports and Service-Area API prefixes. The corresponding Cloudflare Worker handler implementations, frontend API methods/types and standalone Reports component have been removed. Historical D1 tables, report/service-area records and old contact-capture references are intentionally preserved. Migration 0052 marks retired capability catalogue rows inactive but keeps both capability rows and existing role_capability grant history. No destructive data migration is part of this PR.

The baseline team workspace combined team membership with service-area coverage management. This PR changes the visible page label and heading to **Teams**, removes service-area capabilities as a reason to expose the page, and hides the service-area workspace. Team records and memberships remain because follow-up assignment, team-scoped access and event staffing depend on them.

The event workspace now uses staff-controlled direct attendance entry, check-in and closeout. The separate registration, capacity and cancellation UI/API are retired. New attendance records store an attendee-name snapshot with the authenticated actor and idempotency receipt; they do not require a registration or create a CRM contact. Existing registration and linked check-in records remain preserved as historical data. Public self-registration and attendee intake remain disabled.

These are source-level changes, not proof of live production behaviour. The latest exact-head CI checkpoint is `8539a7d218f819e076ac70fd7d663cdfecf4b973`. Cloudflare D1 Foundation (run `46311787472`), CMI web CI (run `46311787413`) and CMI frontend CI (run `46311787476`) all passed. The D1 Foundation job includes Worker type-check/tests and the full SQLite/D1 migration/security suite. Authenticated browser acceptance has not yet been performed.

## 8. Acceptance criteria

- No standalone Calendar, Announcements, Sermons, Welcome-message manager, Ministry Reports or Service-Area workspace is exposed to staff.
- No public announcement or sermon feed is exposed.
- Public visitor site retains a simple welcome/introduction and public Events.
- Public Events show only published, allowlisted event details and never expose attendee or staff data.
- Public visitors cannot register, RSVP or submit attendee details.
- Follow-up assignment, reassignment, team-scoped access and event staffing continue to work with the retained team primitives.
- Event attendance/check-in and closeout remain functional for authorised staff.
- Dashboard workload/operational summaries remain available without a general report-authoring module.
- No unrelated prayer, contact, authentication, notification or SMS-sandbox workflow regresses.
- No production resources or existing credentials are changed.

## 9. Implementation status and remaining work

### Implemented in this PR

- [x] Hide Calendar, Announcements, Content (Sermons/Welcome messages) and Ministry Reports from staff navigation and available-page resolution.
- [x] Remove public announcement and sermon feed sections and the public Messages navigation link.
- [x] Remove public-content client methods, types and result fields for sermons, welcome messages and announcements.
- [x] Replace the dynamic welcome-message fallback with church-profile welcome text and a static default.
- [x] Simplify the former Teams & Areas workspace to Teams and hide Service-Area coverage management.
- [x] Keep team membership and assignment functionality required by Follow-up and event staffing.
- [x] Close retired Calendar, Announcements, Sermon/Welcome-message, Ministry Reports and Service-Area Worker API prefixes with 404 responses before D1 access.
- [x] Remove the retired Worker handlers, frontend API methods/types and standalone Ministry Reports component.
- [x] Restrict public-content projection to church profile, Daily Word, digital resources and Public Events.
- [x] Add forward-only migration 0052 to deactivate retired capability codes while preserving capability catalogue rows and historical role-capability grants.
- [x] Preserve the exact Arkesel sandbox migrations 0050/0051 already recorded in the shared preview ledger.
- [x] Preserve historical report, Service-Area and contact-capture data; no historical rows are deleted by migration 0052.
- [x] Keep public Events and the profile-based welcome introduction.
- [x] Remove Transport reservation reads and transport fields from the Event/closeout API projections; the legacy D1 closeout column is written as zero for compatibility, with historical Transport tables/records preserved.
- [x] Reconcile README, master specification, functional requirements, role/security, data architecture, application architecture, deployment plan, staff guide, documentation index and Cloudflare runtime documentation.

### Verification

The latest code-bearing checkpoint verified on this branch is 6f4cb06740cd9839a0fff93a7665f14e93f1b5f7. All four checks passed on that exact revision:

- Cloudflare D1 Foundation run [46310666451](https://github.com/Elgit4/PCG_Missions/actions/runs/46310666451) — Worker type-check and all 113 Worker tests passed, and the SQLite/D1 migration-foundation suite passed.
- CMI web CI run [46310666422](https://github.com/Elgit4/PCG_Missions/actions/runs/46310666422) — type-check, lint, tests and production build succeeded.
- CMI frontend CI run [46310666421](https://github.com/Elgit4/PCG_Missions/actions/runs/46310666421) — type-check, lint, tests and production build succeeded.

The schema-52 restore-rehearsal assertion verifies return to schema 52 with 52 migration records. The Worker route test fixture syntax error found during an earlier run was corrected. A new regression test confirms that retained Events/closeout no longer query Transport reservations or expose transport fields; the legacy D1 field remains zeroed for compatibility.

Authenticated browser acceptance remains pending. The preview D1 is at schema 51 because the separate PR #217 preview release applied Arkesel migrations 0050 and 0051. PR #218 preserves those exact migration files and moves scope retirement to migration 0052 with a schema-51 precondition. The PR branch remains Draft and excluded from automatic shared preview deployment until the migration-lineage update passes CI and is reviewed.
### Still required

1. Complete isolated preview acceptance for direct staff attendance, branch/event assignment authorization, idempotency, closeout totals and preservation of historical registration records.
2. Keep historical Ministry Reports tables/migrations and old capability rows until notification, audit retention and foreign-key dependencies have been reconciled. Remove only through a separately reviewed forward-only migration.
3. Keep historical Service-Area/contact references until foreign keys, assignment references and retention requirements are reviewed. The Service-Area UI, capabilities and API routes are removed from this PR.
4. Complete authenticated acceptance across the six roles and retained workflows, including negative authorization tests.
5. Review/integrate PR #217 before merging PR #218 so the Worker code and migration sequence land together. PR #218 now carries the exact Arkesel migrations 0050/0051 already present in preview and uses 0052 for capability retirement with a schema-51 precondition. Once PR #217 is integrated, rebase PR #218 onto that base, resolve any duplicate-file merge conflicts without changing the migration contents, rerun CI, then perform isolated preview deployment, authenticated browser acceptance and restore rehearsal.
6. Reconcile remaining historical runbooks and Supabase-era source artifacts so they are clearly marked non-deployable/archived rather than active product contracts.
7. Production D1 was checked read-only on 29 November 2026 and remains schema 45 (`production`). No production migration, Worker/Pages deployment or production data deletion is authorised by this PR.
