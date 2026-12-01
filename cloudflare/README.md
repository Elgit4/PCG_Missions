# PCG Missions — Cloudflare Runtime

**Runtime snapshot:** 1 December 2026  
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

The shared EU preview D1 was last verified at schema 51 with migrations 0050 and 0051 applied. Those Arkesel sandbox migrations and Worker changes are merged to main. Migration 0052 retires removed module capabilities while preserving their catalogue rows and historical grants; it advances schema 51 to 52 and remains source-only until the isolated preview release workflow applies it and its health/restore checks pass. Production D1 remains at schema 45. Preserve the forward-only migration order; never force, reverse or manually skip a migration.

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

The following modules are retired or simplified under Document 49: standalone Calendar, Announcements, Sermons, separate Welcome-message management, Service-Area administration, standalone Ministry Reports, and staff/public Event Registration. Public Events remain. Staff use direct attendance entry, check-in and closeout; new attendance records are independent of registration and CRM contacts. Historical registration/check-in records are preserved. Public RSVP and attendee-list exposure remain disabled.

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

## SMS / Arkesel sandbox

Live SMS, bulk messaging, campaigns, contact-triggered messages and scheduled sends remain disabled. The merged Worker supports only one manually submitted non-production sandbox test. It enforces a Ghanaian `+233` recipient, a 1–320 character message, `sandbox: true`, a five-attempt per staff/branch/15-minute rate limit, append-only masked audit records and optional signed delivery callbacks. Arkesel sandbox acceptance is not delivery to a handset.

The **Check Arkesel API key** control performs a read-only GET to Arkesel's account-details endpoint. It sends no SMS. Arkesel returns account balance details to the Worker; PCG Missions does not expose or persist those values and returns only whether the provider accepted the key. This does not verify Sender ID approval. The preview webhook-signing secret is optional for a send; callbacks remain unavailable until it is configured.

The `sms.sandbox.test` capability is restricted to branch-scoped Admin/Pastor and Coordinator grants in non-production. Both sandbox routes return 404 in production. Provider credentials remain server-side Worker secrets; never place them in Git, browser code, chat or workflow logs. Do not rotate existing keys without an explicitly approved coordinated update.

## Operational references

- [Production readiness evidence](./PRODUCTION_READINESS.md)
- [Operations runbook](./OPERATIONS_RUNBOOK.md)
- [Production cutover readiness](../docs/PRODUCTION_CUTOVER_READINESS_2026-11-24.md)
- [Owner-directed scope baseline](../docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)
- [Scope simplification PR #218](https://github.com/Elgit4/PCG_Missions/pull/218)
