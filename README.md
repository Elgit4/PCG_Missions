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

Supabase Auth, Supabase Edge Functions, Supabase PostgreSQL and Vercel are not part of the active runtime. Older Supabase-era documents and source trees are historical migration artifacts; they are not deployment instructions.

## Release and environment status

A read-only Cloudflare D1 check on 29 November 2026 confirms production remains schema 45 and the shared EU preview is schema 51. Preview schema 51 contains Arkesel migrations 0050 and 0051 from still-open, draft PR #217. PR #218 independently reuses migration number 0050 and expects schema 49, so it cannot be applied to that preview ledger as-is. PR #218's preview auto-trigger has been removed; it must be stacked after PR #217 and its scope migration renumbered to 0052 before preview validation. None of these preview facts indicate a production change.

PR #218 — [Product-scope simplification](https://github.com/Elgit4/PCG_Missions/pull/218) — is a draft review branch. Its changes are source-only until reviewed, merged under the repository's release controls, migrated and deployed. CI success does not by itself certify authenticated browser acceptance or production readiness.

No production migration, Worker/Pages deployment, destructive data deletion, credential rotation or live SMS is authorised by this scope cleanup.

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

Historical specifications, API contracts and delivery plans remain available for traceability. They must be treated as historical wherever they conflict with the 29 November 2026 scope baseline or the active Cloudflare runtime.
