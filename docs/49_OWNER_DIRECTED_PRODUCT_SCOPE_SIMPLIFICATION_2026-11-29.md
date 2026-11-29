# PCG Missions — Owner-Directed Product Scope and Simplification Baseline

**Decision source:** Product-owner discussion recovered from 29 November 2026 conversation history  
**Repository baseline:** `main` at `62e91971cd4a577cfced469b4d5ef827d913c472`  
**Status:** Scope reconciliation for implementation; no production or database changes  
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
| Event Registration | Remove public visitor self-registration/RSVP and registration-oriented public calls to action. | Retain public event discovery. Keep staff-controlled attendance/check-in records needed for event operations and closeout, but do not expose attendee lists or registration endpoints publicly. Reassess any staff-only pre-registration flow separately before removal. |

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

The baseline staff workspace exposed Calendar, Announcements, Content and Reports as separate pages. The current `StaffPage` type and capability resolver now contain only retained pages; a legacy grant alone cannot restore a removed page. The Worker returns a consistent 404 before database access for the retired Calendar, Announcements, Sermons/Welcome-message content, Ministry Reports and Service-Area API prefixes. The corresponding Cloudflare Worker handler implementations, frontend API methods/types and standalone Reports component have been removed. Historical D1 tables, report/service-area records and old contact-capture references are intentionally preserved. Migration 0050 marks retired capability catalogue rows inactive but keeps both capability rows and existing role_capability grant history. No destructive data migration is part of this PR.

The baseline team workspace combined team membership with service-area coverage management. This PR changes the visible page label and heading to **Teams**, removes service-area capabilities as a reason to expose the page, and hides the service-area workspace. Team records and memberships remain because follow-up assignment, team-scoped access and event staffing depend on them.

The event workspace still contains staff-controlled registration, check-in and closeout. Public self-registration is not exposed by the public visitor site. Staff attendance registration is retained temporarily because check-in and closeout currently depend on its records; replacing that lifecycle requires a separate direct-attendance design and migration.

These are source-level changes, not proof of live production behaviour. CI for the latest branch revision is being rerun after removal of the client API types and backend handlers. Authenticated browser acceptance has not yet been performed.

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

### Implemented in this PR (verification in progress)
- [x] Hide Calendar, Announcements, Content (Sermons/Welcome messages) and Ministry Reports from staff navigation and available-page resolution.
- [x] Remove public announcement and sermon feed sections and the public Messages navigation link.
- [x] Remove the public-content client methods, types and result fields for sermons, welcome messages and announcements.
- [x] Replace the dynamic welcome-message fallback with the church-profile welcome text and a static default.
- [x] Rename the staff-facing combined workspace to Teams and hide the service-area coverage surface.
- [x] Keep team membership and assignment functionality.
- [x] Add/adjust capability and public-content tests for the removed UI surfaces.
- [x] Close the retired Calendar, Announcements, Sermons/Welcome-message, Ministry Reports and Service-Area Worker API prefixes with 404 responses before database access.
- [x] Remove the retired sermon, welcome-message and announcement public-content query cases; keep Daily Word, tracts, church profile and public Events.
- [x] Add Worker regression coverage for retired route denial and retained public resources.
- [x] Physically remove the retired Cloudflare Worker handlers and frontend API client surfaces.
- [x] Remove the standalone Ministry Reports screen and the related staff page/capability navigation references.
- [x] Rename the staff-facing Teams page and capability route from "Teams & Areas" to "Teams".
- [x] Add forward-only migration 0050 to deactivate retired Calendar, Announcement, Sermon/Welcome-message, Ministry Reports and Service-Area capability codes while preserving capability and role-grant history.
- [x] Preserve all existing report, service-area and contact-capture records; no historical rows are deleted by migration 0050.
- [x] Preserve the public visitor welcome paragraph through the church profile, not a separate welcome-message manager.

### Still required
1. Complete CI verification and resolve any compile, lint, Worker or migration-replay regressions, including the schema 50 health gates.
2. Design a direct staff attendance workflow that does not require pre-registration before removing the remaining staff attendance-registration lifecycle. Do not break check-in or closeout.
3. Keep historical Ministry Reports tables/migrations and old capability rows until report notifications, audit retention and foreign-key dependencies have been reconciled; remove only through a separately reviewed forward-only migration.
4. Keep historical service-area/contact references until foreign keys, assignment references and retention requirements are reviewed; the service-area UI and APIs are already removed.
5. Reconcile remaining historical runbooks and Supabase-era source artifacts so they are clearly marked non-deployable/archived rather than active product contracts.
6. Complete authenticated role acceptance for the retained workflows. No production deployment or production migration is authorised by this PR.
7. No production data is to be deleted as part of this UI/API cleanup.

The first CI attempt caught a stale static assertion that expected the retired Reports page to remain navigable. The assertion was updated to verify the new exclusion rule. The subsequent full CMI frontend CI and CMI web CI runs passed on the recorded commit above.
