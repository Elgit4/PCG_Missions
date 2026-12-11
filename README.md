# PCG Missions

PCG Missions is a church missions and visitor follow-up workspace. It supports staff authentication, contact management, follow-up ownership, restricted prayer access, Events, team-supported assignments and a focused public visitor site.

**Current product scope:** [Document 49 — Owner-Directed Product Scope and Simplification Baseline](docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Functional requirements:** [Functional Requirements & Workflows](docs/01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)  
**Runtime reference:** [Cloudflare Runtime](cloudflare/README.md)  
**Release status:** [Cloudflare Migration Status](cloudflare/MIGRATION_STATUS.md)

## Product scope

### Retained

- Staff sign-in, account provisioning, six-role capability-based access and audit.
- Contacts, field capture, notes, interaction history and scoped identity access.
- Follow-up tasks, assignment, handoff, reminders and workload visibility.
- Restricted Prayer access with assigned-only intercessor access and audited oversight.
- Public and staff Events, including public event discovery/details and the retained staff event/attendance lifecycle.
- Minimum Teams and active-membership controls required for follow-up assignment, team-scoped permissions and event staffing.
- Private internal notifications; these are not broadcast announcements.
- Public church profile, one simple profile-based welcome introduction, Daily Word and digital resources.
- PWA installability and a static application shell. Protected operational data remains online-only.

### Removed or excluded

The following owner-directed product areas are not to be reintroduced through old UI, routes, capabilities or documentation:

1. Standalone Calendar.
2. Announcements and broadcast publishing.
3. Sermon management and sermon feeds.
4. Separate Welcome-message management.
5. Service-Area management and coverage planning; broad team administration beyond the minimum retained team tools.
6. Standalone Ministry Reports and report review/export.
7. Public Event Registration, RSVP, QR registration and attendee intake.

Transport reservation, WhatsApp automation, territory/response maps, testimonies feeds, discipleship lesson paths, seeker-facing AI tools and multi-church administration are also excluded.

Public Events are explicitly retained. Visitors may discover published event details and flyers, but they cannot RSVP or submit attendee information. Staff-controlled attendance/check-in/closeout remains an internal workflow. The current check-in/closeout lifecycle still depends on staff attendee records; replace that dependency before removing the underlying records.

## Runtime architecture

The active application uses:

- **Cloudflare Pages** for the responsive React + TypeScript + Vite PWA.
- **Cloudflare Pages Functions** as the same-origin /api gateway.
- **Cloudflare Worker** for Better Auth, session handling, capability checks and application APIs.
- **Cloudflare D1 (EU)** as the primary application and identity database.
- **Private Cloudflare Workers KV (EU)** for event-flyer media, delivered through the Worker-controlled signed path.

PCG Missions is operated exclusively on Cloudflare. Supabase and Vercel runtime code, deployment configuration, CI workflows and obsolete provider documentation are removed from this repository. Cloudflare Pages, Workers, D1 and private Workers KV are the only supported production platform.

## Release and environment status

**Production release verified 5 December 2026:** guarded workflow [#47527896901](https://github.com/Elgit4/PCG_Missions/actions/runs/47527896901) completed successfully. The run passed the production Admin/Pastor and staff-roster preflight, isolated schema-53 six-role authenticated API/browser acceptance, Time Travel restore verification, temporary rehearsal database cleanup, production-data clone/recovery rehearsal, forward-only production migrations, Worker deployment, Pages deployment and direct production endpoint checks.

- Production D1 is schema 53 with the matching migration ledger in the EU region.
- Production Worker and Pages endpoints report healthy; anonymous staff API access is rejected and the same-origin Better Auth session endpoint responds as expected.
- The 15-minute follow-up reminder Cron is registered.
- Production staff identities were preserved; the production-data clone was isolated and deleted after successful verification.
- SMS, email and push dispatch remain disabled. The Arkesel consent-gated foundation is under separate review and must not be treated as permission to send live messages.

The release workflow is the source of truth for deployment evidence. CI success alone is not a production deployment; the complete guarded workflow and its endpoint checks must pass.

## SMS safety

The Arkesel integration is limited to non-production sandbox testing. Live SMS dispatch remains disabled. Routine tests must never send a live message. Do not replace or rotate an existing provider API key without explicit owner approval.

## Development and verification

Run checks from the relevant workspaces:

- Frontend: in the web directory, run npm ci, npm run typecheck, npm run lint, npm test and npm run build.
- Worker: in the cloudflare directory, install dependencies, then run npm run typecheck and npm test.
- D1 foundation: from the repository root, run python -m unittest discover -s cloudflare/tests -p "test_*.py" -v.

Use synthetic data for automated and acceptance tests. Never run test fixtures or destructive cleanup against production D1.

## Documentation

Read in this order:

1. [Master Product Specification](docs/00_MASTER_PRODUCT_SPECIFICATION.md)
2. [Owner-Directed Product Scope](docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)
3. [Functional Requirements](docs/01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)
4. [Roles, Permissions & Security](docs/02_ROLES_PERMISSIONS_AND_SECURITY.md)
5. [Data & Database Architecture](docs/03_DATA_AND_DATABASE_ARCHITECTURE.md)
6. [Application Architecture & UI/UX](docs/04_APPLICATION_ARCHITECTURE_AND_UI_UX.md)
7. [Staff Guide](docs/CMI_FOLLOW_UP_APP_GUIDE.md)
8. [Documentation Index](docs/README.md)

Only current PCG Missions product, workflow and Cloudflare operating documentation is maintained here. Retired Supabase/Vercel implementation guides and provider-specific artifacts are not retained as active project documentation.


## Current production-readiness addendum — 11 December 2026

This addendum supersedes older release-status statements above where they conflict with the latest verified release evidence.

- Guarded production release run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, production Worker/Pages release checks and cleanup gates.
- The production application remains Cloudflare Pages + Workers + D1 + private EU Workers KV. No Supabase or Vercel runtime dependency is supported.
- The live production roster and business dataset are not evidence of an operating ministry workflow: the 11 December read-only snapshot showed two active staff profiles, one active branch, zero active teams, one contact, zero explicit contact assignments, zero follow-up tasks and zero follow-up reports. Configure the real authorized roster and teams through the staff workspace; do not seed fake visitor or pastoral data into production.
- Automated six-role acceptance uses isolated synthetic accounts and does not replace real staff sign-in, device-based call/SMS handoff checks, a real follow-up walkthrough, or physical-device mobile acceptance.
- SMS, email and push delivery remain disabled. Native device call/SMS handoff is not a server delivery receipt.
- The separate frontend-only production workflow has been retired. Production Pages deployment must remain part of the guarded release process; ordinary frontend changes must not independently deploy to production.
- GitHub branch protection could not be applied through the available repository connection. An owner must configure required pull requests/checks and prohibit force-pushes on main before final operational sign-off.
- Cloudflare infrastructure and production data were not changed by this repository-only remediation.

**Current decision:** technically deployed; operational sign-off remains pending until the live ministry roster/team setup, real staff acceptance, end-to-end follow-up, reminder verification, privacy governance and physical-device checks are completed.
