# PCG Missions — Cloudflare Runtime

**Runtime snapshot:** 29 November 2026  
**Current scope authority:** [Document 49 — Owner-Directed Product Scope](../docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)

PCG Missions runs on Cloudflare Pages, a Cloudflare Worker, Cloudflare D1 and private Cloudflare Workers KV. Better Auth manages staff authentication. This is the active runtime reference; Supabase and Vercel deployment instructions in older documentation are historical.

## Environment snapshot

| Component | Production | Isolated preview |
|---|---|---|
| Pages | pcg-missions.pages.dev | Migration candidate Pages deployment |
| Pages production branch | main | Migration/preview branch |
| API Worker | pcg-missions-api-production | pcg-missions-api-preview |
| Authentication | Better Auth on Worker | Better Auth on Worker |
| Database | pcg-missions-production | pcg-missions-migration-test |
| D1 jurisdiction | EU | EU |
| D1 schema verified read-only (29 Nov) | **45** | **51** |
| Migration ledger verified read-only (29 Nov) | 45 migrations | 51 migrations |

Production and preview are separate environments. The production Worker is bound to production D1; the preview Worker uses isolated preview D1. Production Pages points to the production Worker, while preview Pages points to the preview Worker.

The shared preview schema 51 contains Arkesel migrations 0050 and 0051 from still-open, draft PR #217. PR #218 independently proposes a scope-retirement migration numbered 0050 with a schema-49 precondition; that conflicts with the already-applied preview ledger. PR #218's preview branch trigger has been removed. The required sequence is to approve/integrate PR #217 first, then stack PR #218 and renumber its scope migration to 0052 with schema-51 precondition and schema-52 post-migration checks. Production remains schema 45. Do not force, reverse or bypass this migration ordering.

Automatic Pages production deployment is disabled. The guarded production workflow controls the reviewed Worker/Pages release.

## Runtime architecture

- **Cloudflare Pages** serves the responsive React, TypeScript and Vite PWA.
- **Cloudflare Pages Functions** forward same-origin API/auth requests to the configured Worker.
- **Cloudflare Worker** owns Better Auth authentication, session handling, capability and scope checks, and application API routes.
- **Cloudflare D1** is the primary operational and identity database for church, branch, staff, roles/capabilities, contacts, follow-up, Events, team assignment, internal notifications and audit history.
- **Cloudflare Workers KV** stores private event-flyer media in the EU namespace pcg-missions-event-media. The Worker accesses it through the EVENT_MEDIA binding and short-lived signed delivery URLs.
- **PWA shell** supports installation. Authenticated staff and ministry data remain online-only; no private operational data is cached for offline access.

Supabase Auth, Supabase Edge Functions, Supabase PostgreSQL and Vercel are not part of the active runtime.

## Six-role authorization

The six fixed staff roles are:

1. Admin/Pastor
2. Coordinator
3. Team Leader
4. Field Worker
5. Follow-up Volunteer
6. Prayer Intercessor

Authorization is capability-based and scoped by branch, team, event, assignment and record. The Worker is authoritative; client-side navigation state is not an authorization control. Sensitive prayer/pastoral access is separately restricted and audited.

## Current product scope

Retained operational areas are staff access, Contacts, Follow-up, restricted Prayer, Public Events, staff event workflows, the minimum Teams and membership primitives required for assignment/staffing, internal notifications, the public church profile and welcome paragraph, Daily Word, and digital resources.

The following modules are retired or simplified under Document 49: standalone Calendar, Announcements, Sermons, separate Welcome-message management, Service-Area administration, standalone Ministry Reports, and public Event Registration/RSVP. Public Events remain. Staff-controlled attendance/check-in/closeout stays internal while the current attendee-record dependency is replaced.

Private notifications are not church-wide announcements. Event date/time fields are part of Events, not a standalone Calendar. Operational dashboard counts are not Ministry Reports.

## Release and production safety

Production D1 was checked read-only on 29 November 2026 and remains on schema 45. The production release workflow is forward-only and guarded. It performs environment/roster preflight, validates the current migration chain, requires successful isolated restore and authenticated acceptance checks, applies pending migrations, deploys the Worker/Pages and runs production smoke tests.

The workflow requires the exact owner confirmation token for manual production release or the one-file production authorization marker on main. Do not dispatch it, create the marker or change production secrets as part of PR #218 cleanup.

A preview deployment, green CI run, healthy Worker or passing migration replay is not a substitute for authenticated end-to-end acceptance or production approval.

## Development and verification

From the repository root, run the SQLite/D1 foundation suite:

    python -m unittest discover -s cloudflare/tests -p "test_*.py" -v

From cloudflare, install Worker dependencies and run:

    npm install --no-package-lock --ignore-scripts --no-audit --no-fund
    npm run typecheck
    npm test

From web, run the frontend checks:

    npm ci
    npm run typecheck
    npm run lint
    npm test
    npm run build

Use synthetic fixtures only. Never run destructive or test commands against production D1.

## Release workflows

| Workflow | Purpose |
|---|---|
| .github/workflows/cloudflare-d1-foundation.yml | SQLite/D1 security invariants and Worker type-check |
| .github/workflows/cmi-web-ci.yml | Frontend type-check, lint, tests and production build |
| .github/workflows/cloudflare-preview-deploy.yml | Forward-only preview migration/deploy and health/session/anonymous-boundary smoke tests |
| .github/workflows/cloudflare-d1-restore-rehearsal.yml | Isolated D1 restore rehearsal and authenticated synthetic API acceptance |
| .github/workflows/cloudflare-production-worker-deploy.yml | Guarded production preflight, restore/acceptance dependency, forward-only migration, Worker/Pages deployment and smoke tests |

## SMS and credential safety

SMS live dispatch remains disabled. The Arkesel work under review is limited to non-production sandbox mode. Routine CI, preview deployment and acceptance must not send a live SMS.

Provider credentials remain server-side Worker secrets. Do not paste secrets into chat, source files, workflow logs or frontend variables. Do not replace or rotate an existing Arkesel key unless the project owner explicitly authorises that change.

## Operational references

- [Production readiness evidence](./PRODUCTION_READINESS.md)
- [Operations runbook](./OPERATIONS_RUNBOOK.md)
- [Production cutover readiness](../docs/PRODUCTION_CUTOVER_READINESS_2026-11-24.md)
- [Owner-directed scope baseline](../docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)
- [Scope simplification PR #218](https://github.com/Elgit4/PCG_Missions/pull/218)
