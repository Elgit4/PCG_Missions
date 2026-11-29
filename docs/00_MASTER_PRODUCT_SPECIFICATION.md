# PCG Missions — Master Product Specification

**Version:** 3.0  
**Current baseline:** 29 November 2026  
**Product owner scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Repository:** Elgit4/PCG_Missions

This specification describes the current PCG Missions product. It supersedes the earlier CMI Follow-up v2.1 scope wherever the two conflict. Historical Supabase/Vercel plans, PostgreSQL proposals, old API contracts and earlier feature plans are not permission to restore removed modules.

## 1. Product definition

PCG Missions is a focused church missions and visitor follow-up application for managing contacts, follow-up work, restricted prayer access, church Events and a small public visitor experience.

It has two connected surfaces:

- **Staff workspace:** authenticated and scope-controlled tools for contacts, follow-up, prayer, Events, minimum Teams functionality, staff administration and internal notifications.
- **Public visitor site:** public church profile and welcome introduction, published Events, Daily Word, digital resources and contact information.

The product serves one configured church. The six-role model is fixed for the current release. Multi-church network administration is not included.

## 2. Current product scope

### Retained capabilities

- Staff authentication, account provisioning, password lifecycle and six-role authorization.
- Contacts, field capture, ordinary notes, interaction history and controlled identity-field access.
- Follow-up tasks, responsibility assignment, handoff, reminders and workload visibility.
- Restricted Prayer workflow, assigned-only Prayer Intercessor access and separate audited oversight where granted.
- Public Events and event details, including date/time, venue and published flyer.
- Staff event assignments, event team assignments, attendance/check-in and closeout.
- The minimum Teams and active-membership functionality required for follow-up assignment, team-scoped access and event staffing.
- Private internal notifications and security/audit history.
- Public church profile, one simple profile-based welcome introduction, Daily Word and digital resources.
- PWA installation and a static application shell; protected operational data remains online-only.

### Seven owner-directed areas to remove or simplify

1. **Calendar:** remove the standalone Calendar workspace. Event dates remain in Events; due dates remain in Follow-up.
2. **Announcements:** remove announcement authoring, publication, broadcast and public feeds. Keep private internal notifications.
3. **Sermons:** remove sermon management, publishing and public sermon feeds. Keep Daily Word and digital resources.
4. **Welcome messages:** remove the separate welcome-message content manager. Keep one simple welcome introduction sourced from the church profile or a safe static default.
5. **Teams & Service Areas:** remove Service-Area administration, coverage planning and broad team-management complexity. Retain only the team roster and active-membership tools required for follow-up assignment, team-scoped access and event staffing.
6. **Ministry Reports:** remove standalone typed reports, submissions, reviews, approvals and exports. Keep operational dashboard counts, follow-up workload, overdue indicators, event attendance totals and security/audit history.
7. **Event Registration:** remove public visitor self-registration, RSVP, QR registration, attendee forms and public attendee intake. Public Events remain. Retain the current staff-controlled attendee/check-in/closeout lifecycle temporarily while it depends on its attendee records; replace that dependency before removing the underlying staff records.

Also excluded are Transport reservation/coordination, WhatsApp automation, territory/response maps, testimonies feeds, discipleship lesson paths, printed-tract inventory, seeker-facing AI tools and multi-church network administration.

## 3. Roles and authorization

The six fixed staff roles are:

1. Admin/Pastor — admin_pastor
2. Coordinator — coordinator
3. Team Leader — team_leader
4. Field Worker — field_worker
5. Follow-up Volunteer — follow_up_volunteer
6. Prayer Intercessor — prayer_intercessor

A user may hold multiple active roles. Effective access is the union of exact active capabilities, but every operation must still enforce branch, team, event, assignment, record and sensitive-field scope. A role label alone is not authorization.

Prayer and pastoral records require stricter handling than ordinary contact data. Prayer Intercessors can access only requests explicitly assigned to them. Privileged oversight requires its separate grant, an approved reason code and an auditable read.

## 4. Core workflows

### Contacts and follow-up

Staff capture and manage contacts with minimal required information. They can add ordinary notes and interaction history, assign follow-up tasks, view due/overdue work and hand responsibility to an authorised staff member or team. Phone and email are protected identity fields and are revealed only when the exact capability allows it.

### Prayer

Prayer requests remain restricted. The application must prevent unassigned or cross-assignment reads, including direct API access and guessed record identifiers. Sensitive narratives must not appear in ordinary task notes, broad notifications, public content or SMS.

### Events

Authorised staff manage Events and publish only approved public fields. Visitors discover upcoming Public Events without signing in. Staff event assignments, team assignments, attendance/check-in and closeout remain internal and scope-controlled.

The current staff attendee-registration record is retained only because check-in/closeout still depend on it. It must not be presented as public registration. A future direct attendance-entry workflow must be designed, tested and migrated before that dependency is removed.

### Teams

Team membership is retained only to support follow-up responsibility, team-scoped access and event staffing. Service-Area coverage and territory planning are not supported.

### Public visitor experience

The public site displays the church profile, a simple welcome introduction, public Events, Daily Word, digital resources and contact/social links. It has no sermon/announcement/welcome-message feeds and no visitor registration or attendee write endpoints.

### Internal notifications and operational summaries

Private per-recipient notifications support assignments, handoffs and other permitted operational events. They are not a broadcast channel. Overview metrics are derived from authorised retained records; there is no standalone Ministry Reports module.

## 5. Authentication and session security

The active runtime uses Better Auth through the Cloudflare Worker. The browser uses same-origin authentication/API routes and secure HttpOnly session cookies. Supabase Auth is not part of the current runtime.

Staff accounts are provisioned by authorised administrators. First-login temporary credentials must be replaced with a private permanent password. Recovery is administrator-mediated. Never expose credentials, reset tokens or session secrets to the browser or logs.

The Worker is authoritative for authentication, capability checks and record scope. Client-side route guards and hidden navigation entries are usability controls only.

## 6. Runtime architecture

- Cloudflare Pages serves the React + TypeScript + Vite PWA.
- Cloudflare Pages Functions provide the same-origin API/auth gateway.
- Cloudflare Worker owns Better Auth, sessions, authorization and application API routes.
- Cloudflare D1 in the EU is the primary application and identity database.
- Private EU Cloudflare Workers KV stores event-flyer media and is accessed through Worker-controlled signed delivery.
- The PWA provides an installable static application shell. Operational records are online-only and are not cached for offline use.

Supabase Auth, Supabase Edge Functions, Supabase PostgreSQL and Vercel are not part of the active runtime. Earlier Supabase-era source and design documents are retained as historical migration artifacts.

## 7. PWA and offline boundary

PWA installability and the static shell are retained. Offline contact capture, offline attendance/check-in, operational-data caching and background synchronization are not part of the current product. Do not cache contact, staff, follow-up, prayer, attendance, credential or private event data.

## 8. SMS and external communications

SMS is separately controlled and is not an announcement/broadcast substitute.

- Arkesel sandbox testing is non-production only and must force sandbox mode.
- Live SMS dispatch remains disabled until provider, sender, consent/opt-out, privacy, cost, capability and audit requirements are approved and verified.
- Provider credentials remain server-side. Replacing or rotating an existing key requires explicit owner approval.
- Do not send prayer narratives, pastoral details, credentials or secrets.
- WhatsApp automation is excluded.

## 9. Data and privacy principles

- Collect only information needed for the ministry purpose.
- Enforce branch, team, event, assignment and record scope at the Worker/database boundary.
- Keep identity fields separate from ordinary contact fields.
- Restrict and audit sensitive prayer/pastoral access.
- Keep public projections allowlisted and published-only.
- Preserve historical records and audit evidence until retention and foreign-key dependencies have been separately reviewed.
- Do not delete old Service-Area or Ministry Reports tables merely because their UI/API is removed.
- Use synthetic data for tests. Real congregant data requires the church's privacy, purpose and operational controls.

## 10. Quality and usability

- Mobile-first responsive staff experience.
- Clear navigation and deliberate page hierarchy.
- Accessible labels, keyboard/focus states, contrast and reduced-motion support.
- Explicit loading, empty, validation, failure and success states.
- No purple primary/accent palette; avoid excessive gradients, glass effects and decorative clutter.
- No offline operational-data behavior.
- Automated positive and negative authorization tests for all six roles and relevant scope boundaries.

## 11. Acceptance and release gates

The product is not ready for release solely because CI is green. Release acceptance requires:

1. Six-role sign-in and session lifecycle acceptance.
2. Positive and negative branch/team/event/assignment authorization tests.
3. Contact and follow-up workflows with assignment and handoff.
4. Assigned-only Prayer access and audited oversight.
5. Public Events and public-content allowlist tests.
6. Staff event attendance/check-in/closeout acceptance and a safe plan for replacing the temporary registration dependency.
7. Team membership coverage for follow-up and event staffing.
8. Confirmation that retired routes return 404 before D1 access.
9. Confirmation that retired capability grants are inactive in the target migration.
10. PWA installability with no private-data offline caching.
11. SMS sandbox tests that cannot send a live message.
12. Isolated restore rehearsal, environment parity, authenticated browser acceptance and explicit production release approval.

## 12. Current release-state authority

Use [Cloudflare Runtime](../cloudflare/README.md) and [Cloudflare Migration Status](../cloudflare/MIGRATION_STATUS.md) for dated production and preview facts. Use the current GitHub PR and exact-head workflow checks for code-review status. A source PR, schema candidate or preview deployment is not evidence that production has changed.

The owner-directed cleanup is tracked in [PR #218](https://github.com/Elgit4/PCG_Missions/pull/218). It remains a review change until it is approved and released through the guarded production process.
