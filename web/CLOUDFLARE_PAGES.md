# PCG Missions — Cloudflare Pages and Workers

**Last reconciled:** 1 December 2026

Cloudflare Pages serves the PWA. A same-origin Pages Functions gateway forwards `/api/*` requests to the Cloudflare API Worker. Better Auth manages staff credentials and HttpOnly sessions; Cloudflare D1 stores application data and authorization state; private EU Workers KV stores staff-only event media. Supabase and Vercel are not part of the active runtime.

## Runtime architecture

- Browser → same-origin `/api/auth/*` → Better Auth on the API Worker.
- Browser → same-origin `/api/v1/*` → Cloudflare Worker business API.
- Pages Functions gateway → forwards cookies, exact Origin, request body, branch context, idempotency key and `cf-connecting-ip`; returns all upstream Set-Cookie headers and no-store responses.
- Worker → EU Cloudflare D1 for identity, sessions, six-role authorization, contacts, follow-up, Teams, prayer, Events, internal notifications and audit.
- Worker → private EU Workers KV binding `EVENT_MEDIA` for event-flyer upload, signed staff retrieval, replacement and deletion. No public bucket or public KV URL is enabled.

## Pages project settings

| Setting | Value |
| --- | --- |
| Project | `pcg-missions` |
| Root directory | `web` |
| Build command | `npm run build` |
| Build output | `dist` |
| Node.js | 22 |

The nested `web/functions/api/_middleware.ts` performs the same-origin proxy for matched `/api/*` routes. The catch-all `web/functions/api/[[path]].ts` is required so arbitrary `/api/*` URLs match a real Pages Function; a middleware file alone does not create a route. The `web/public/_routes.json` include rule ensures API requests invoke Pages Functions. Keep both gateway handlers behaviorally aligned and covered by `web/src/lib/pages-gateway.test.ts`.

## Runtime variables and secrets

For Preview, `PCG_MISSIONS_API_ORIGIN` must point to:

`https://pcg-missions-api-preview.pcg-missions-nonprod.workers.dev`

Production must point to the separately provisioned production Worker only after its D1 binding, secrets, health checks, authenticated acceptance and rollback checks pass.

The Worker requires `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, exact `BETTER_AUTH_TRUSTED_ORIGINS`, `APP_ALLOWED_ORIGINS` and the `EVENT_MEDIA` KV binding. Secrets belong only in the relevant Worker environment. Never put private keys or provider credentials into Pages/Vite browser build variables.

The Arkesel API integration is preview-only and forces sandbox mode. Live SMS, email and push remain disabled in production; no scheduled reminder Cron is considered live until deployed and independently verified.

## Current event and public-content scope

The public visitor site reads only the explicit public projections for church profile, published Daily Word, published digital resources and public published Events. The event projection returns only approved public details; it omits branch IDs, attendee lists, check-in records, private flyer object keys and staff audit fields.

Staff Events use private drafts, explicit manager publication, event assignments, direct staff-recorded attendance and scoped closeout. Public RSVP/self-registration and the separate Event Registration workflow are retired. Historical registration data is preserved; do not expose its API or delete its records during scope cleanup.

Standalone Calendar, Announcements, Sermons, Welcome-message management, Service-Area administration and standalone Ministry Reports are retired. Minimum Teams membership, operational workload indicators, internal notifications, follow-up and restricted prayer workflows remain.

## Release verification

1. Run Cloudflare D1 Foundation, Worker type-check/unit tests, migration/security invariants and frontend type-check/lint/unit tests/build on the exact candidate commit.
2. Apply the forward-only schema to the non-production EU D1 and deploy the preview Worker and the matching Pages build/Functions branch.
3. Verify direct Worker health, same-origin Pages health, exact Origin/CORS behavior, anonymous `/api/v1/me` denial, Better Auth session handling and Pages cookie relay.
4. Run the full isolated EU D1 authenticated API/browser acceptance across all six roles and negative branch/team/assignment boundaries.
5. Verify the pre-acceptance Time Travel restore and deletion of the temporary EU scratch database.
6. Keep production unchanged until the guarded production release workflow receives explicit authorization and confirms a current bookmark, roster/identity preflight, migrations, deployment, smoke tests and rollback readiness.

The current release status is recorded in [the Cloudflare operations runbook](../cloudflare/OPERATIONS_RUNBOOK.md), [migration status](../cloudflare/MIGRATION_STATUS.md) and [production readiness](../cloudflare/PRODUCTION_READINESS.md). A green build, source merge or preview health check alone does not establish production readiness.
