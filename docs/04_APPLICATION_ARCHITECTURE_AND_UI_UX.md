# PCG Missions — Application Architecture & UI/UX

**Current baseline:** 29 November 2026  
**Scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Functional baseline:** [Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)

This is the active architecture reference. Older CMI v2.1/Supabase/Vercel plans are historical and must not be used to reintroduce the seven retired product areas.

## 1. Product surfaces

### Authenticated staff workspace

The staff experience is a responsive PWA for:

- Overview and operational workload.
- Contacts, capture, notes and interaction history.
- Follow-up tasks, assignment, handoff and reminders.
- Restricted Prayer access.
- Events and the retained staff event/attendance workflow.
- Teams and the minimum membership controls needed for assignment and event staffing.
- Staff accounts, role/capability administration and private internal notifications, subject to authorisation.

The workspace does not expose standalone Calendar, Announcements, Sermons, Welcome-message management, Service-Area administration or Ministry Reports.

### Public visitor site

The anonymous visitor experience contains only the public church profile, simple profile-based welcome introduction, public Events, Daily Word, digital resources and public contact links. It does not provide RSVP, self-registration, attendee forms or QR registration.

Keep public and staff route groups, data services and authorization boundaries separate.

## 2. Active runtime architecture

- **Frontend:** React + TypeScript + Vite application served by Cloudflare Pages.
- **Same-origin gateway:** Cloudflare Pages Functions forward /api requests to the configured Cloudflare Worker.
- **Authentication and API:** Cloudflare Worker with Better Auth, secure HttpOnly sessions, capability checks and application API handlers.
- **Primary database:** Cloudflare D1 in the EU jurisdiction.
- **Private event media:** private EU Cloudflare Workers KV namespace accessed through the Worker binding and short-lived signed delivery URLs.
- **PWA:** installable application shell. Operational data remains online-only; no staff/contact/prayer/attendance records are cached for offline use.

Supabase Auth, Supabase Edge Functions, Supabase PostgreSQL and Vercel are not part of the active PCG Missions runtime. Older Supabase-era source and design documents are historical migration artifacts, not deployment instructions.

Production and preview are separate environments. The production database and Worker must only be changed through the guarded production release process. A PR or preview result is not production approval.

## 3. Trust boundaries and request flow

1. The browser requests the same-origin authentication or application API route.
2. Pages Functions forward the request to the configured Worker origin.
3. Better Auth validates credentials and session state. Session cookies are HttpOnly and are not exposed to application JavaScript.
4. For protected business routes, the Worker resolves the active staff identity, active branch/role assignments, capability and required record/team/event scope.
5. The Worker accesses D1 using parameterized queries and returns only an allowlisted response projection.
6. Public-content reads use a separate read-only allowlist. Anonymous callers cannot read staff, attendee, contact, prayer, assignment or private event data.
7. Private event media is delivered only through the signed Worker path; object storage is not made public.

The browser is untrusted. A hidden navigation item or client-side role check is not authorization. Every protected operation must be rejected at the Worker boundary if the session, capability or scope is missing.

## 4. Retained feature modules

Organize code around the retained business workflows:

- app shell, routing, providers and error boundaries;
- Better Auth session and staff account access;
- contacts and field capture;
- follow-up tasks, assignment, reminders and handoff;
- restricted prayer access and audited oversight;
- Events, event staffing, attendance/check-in and closeout;
- Teams and active membership primitives;
- private internal notifications and audit history;
- public church profile, public Events, Daily Word and digital resources;
- shared typed API clients, validation, accessible components and tests.

Do not create replacement modules for Calendar, Announcements, Sermons, Welcome messages, Service Areas or Ministry Reports under different names.

## 5. Navigation and information architecture

Staff navigation should be compact and task-oriented:

- **Overview**
- **People:** Contacts and Follow-up
- **Ministry:** Events and Prayer
- **Administration:** Teams, Staff and access controls, where authorised

Only display pages and actions permitted by the active staff session. Preserve direct-route denial and server-side 404/403 behavior even when a user manually enters a removed route.

Public navigation should focus on church information and public Events. Do not include a Messages/Announcements or Sermons feed. The public welcome paragraph is part of the church profile, not an independent content-management feature.

## 6. UI and interaction principles

- Mobile-first layout for field use, with large touch targets and clear focus states.
- A polished, restrained visual system with strong hierarchy and readable contrast.
- No purple as a primary or accent palette; avoid excessive gradients, glass effects, neon effects or decorative clutter.
- Keep login screens focused, with no unnecessary page scrolling on common mobile viewports.
- Use deliberate responsive navigation and predictable page structure.
- Make loading, empty, validation, failure and success states explicit.
- Do not hide labels or critical content behind hover-only interactions.
- Use skeleton states for asynchronous content where appropriate.
- Respect reduced-motion preferences and keyboard navigation.
- Show only the minimum personal information required for a user's task.
- Confirm consequential actions such as account changes, membership revocation, event closeout and contact merge.

## 7. Retired feature and dependency rules

- Calendar is removed as a standalone module. Event dates/times remain fields in Events; follow-up due dates remain in Follow-up.
- Announcements are removed. Private internal notifications remain.
- Sermon management and sermon feeds are removed. Daily Word and digital resources remain.
- The separate Welcome-message manager is removed. The public profile retains one simple welcome introduction.
- Service-Area management and coverage are removed. Minimum team/membership primitives remain for assignment and event staffing.
- Ministry Reports and report-review workflows are removed. Operational dashboard counts and audit history remain.
- Public Event Registration/RSVP is removed. Public event discovery remains; staff-controlled attendance/check-in/closeout are retained temporarily while the current data dependency is replaced.

Historical tables and capability rows are not to be deleted merely because a UI is removed. Review foreign keys, triggers, notification producers, audit obligations and retained data before proposing a forward-only migration.

## 8. SMS boundary

SMS is a separately controlled communications capability, not a replacement announcement module.

- Provider credentials remain server-side Worker secrets.
- The Arkesel integration under review is sandbox-only and must force provider sandbox mode.
- No live SMS dispatch is enabled by routine deployment, test or acceptance.
- Provider credential replacement/rotation requires explicit owner approval.
- Consent, opt-out, sender identity, cost controls, role capability, idempotency and delivery audit must be accepted before any live dispatch is enabled.

## 9. Data and privacy requirements

- Keep operational data in D1 and access it through authenticated Worker routes.
- Use parameterized SQL and narrow response projections.
- Keep public-content resources explicitly allowlisted and published-only.
- Never expose attendee lists, staff assignments, private event drafts, contact identities, internal notes or prayer narratives in public projections.
- Preserve contact and team-membership history needed for audit and follow-up continuity.
- Keep sensitive pastoral reads reason-coded and audited.
- Do not cache protected operational records in the PWA shell or browser-managed offline storage.

## 10. Verification strategy

Every retained workflow needs both code-level and authenticated acceptance evidence:

1. Frontend type-check, lint, unit tests and production build.
2. Worker type-check and route/security tests.
3. D1 migration replay and schema/trigger/security invariants.
4. Positive tests for authorised six-role workflows.
5. Negative tests for cross-branch, cross-team, unassigned prayer and unauthenticated access.
6. Public-site tests proving that only the approved profile, Events, Daily Word and digital resources are returned.
7. Event attendance/check-in/closeout acceptance and validation of its temporary staff-registration dependency.
8. PWA installability and online-only protected-data behavior.
9. Preview deployment and authenticated browser acceptance before considering production release.

A passing CI run proves only the checks it executed. Production readiness also requires environment parity, current deployment evidence, restore readiness and explicit release authorisation.
