# PCG Missions frontend integration and release boundary

**Last reconciled:** 1 December 2026

This document describes the active Cloudflare application. Older Supabase/Vercel delivery notes are historical and must not be used to configure or release the current application.

## Active runtime

- **Frontend:** React, TypeScript and Vite PWA hosted on Cloudflare Pages.
- **API:** Cloudflare Worker, reached through the same-origin Pages Functions gateway at `/api/*`.
- **Authentication:** Better Auth with HttpOnly, Secure cookies and D1-backed sessions.
- **Application data:** Cloudflare D1 in the EU.
- **Private event media:** private EU Workers KV binding `EVENT_MEDIA`; media retrieval uses short-lived Worker-signed URLs.
- **Authorization:** six active roles and branch/team/event-scoped capability checks enforced by the Worker and D1 constraints/triggers.

Supabase Auth, Supabase Edge Functions, Supabase PostgreSQL and Vercel are not part of the active runtime. The legacy Supabase source tree and migration/import artifacts are retained for historical traceability only. They are not deployable application services.

## Browser-to-Worker contract

The browser uses the typed adapter in `src/lib/cmi-api.ts`. Staff API calls use same-origin `/api/v1/*` and `/api/auth/*` URLs with browser-managed HttpOnly cookies. The browser does not store bearer tokens, service-role keys, provider credentials or private database connection strings.

The Pages Functions gateway:

- accepts only supported HTTP methods and rejects a mismatched browser Origin before proxying;
- forwards the session cookie, exact Origin, branch context, idempotency key and Cloudflare client-IP header;
- forwards request bodies without logging them;
- relays all upstream `Set-Cookie` headers;
- returns private responses as `no-store`, with request correlation and safe response headers;
- fails closed when `PCG_MISSIONS_API_ORIGIN` is missing or invalid.

The nested `web/functions/api/_middleware.ts` performs the proxy for matched `/api/*` routes. The catch-all `web/functions/api/[[path]].ts` is retained to ensure arbitrary API paths match a real Pages Function. Keep their method, Origin and forwarded-header behavior aligned; the gateway test suite exercises both paths.

UI capability checks only decide which controls are presented. The Worker independently authenticates every request, resolves current role and branch assignments, enforces capability scope and applies D1 authorization triggers. A hidden button is not an authorization control.

## Retained application workflows

The active product includes staff sign-in and account lifecycle, contact capture and responsibility, follow-up assignment/handoff/workload, restricted prayer access and audit, minimum Teams membership, internal notifications, public Events, Daily Word and digital resources.

Event operations now use this lifecycle:

1. An authorised staff member creates a private event draft.
2. An authorised manager publishes the event to the public Events page.
3. Managers assign staff or teams to the event.
4. Assigned staff record direct attendance against the event. This does not create a contact or public registration.
5. The event closeout is submitted and independently reviewed under its scoped capabilities.

The retired Event Registration product, public RSVP/self-registration, attendee intake forms and registration-capacity controls are not active. Historical registration and linked check-in data remain in D1 for audit/history; they must not be exposed as live registration endpoints or deleted as part of cleanup.

The standalone Calendar, Announcements, Sermons, Welcome-message manager, Service-Area administration and standalone Ministry Reports modules are retired. Do not restore their UI, routes or capability grants from historical source trees. Operational counts, follow-up workload, event attendance and audit history remain where they support retained workflows.

## Data protection

- Public visitor content is served through an explicit allowlisted projection. Public Events include only approved public event details; staff attendance, branch identifiers, private flyer keys and internal audit fields are not returned.
- Event flyers remain private staff media. The public Events projection does not expose the KV object key or signed staff preview URL.
- Contact identity fields are returned only through server-side projections guarded by the relevant capability.
- Prayer and pastoral records remain restricted; assigned access and any privileged oversight are separately authorized and audited.
- Branch and event context supplied by the browser is treated as a selector, never as proof of access.
- Ordinary notes and follow-up task notes must not contain prayer narratives, pastoral-care details, credentials or secrets.

## Build, test and release

The web project scripts are:

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
```

Cloudflare Worker validation and migration/security checks run through the Cloudflare D1 Foundation workflow. The expanded isolated release rehearsal applies the complete ordered schema to a temporary EU D1 database, exercises authenticated role and scope workflows, checks browser behavior, restores to its pre-acceptance Time Travel bookmark and deletes the scratch database.

Preview release must keep the Pages build and its Functions gateway paired with the preview Worker. Production Pages automatic deployment remains disabled; production migration and deployment require the protected release workflow, the explicit `DEPLOY-PRODUCTION` approval and a verified restore/rollback decision.

Live SMS, email, push and scheduled reminders remain disabled in production until their individual provider, consent, delivery and operational gates are explicitly completed. The Arkesel integration is preview-only and forces sandbox mode.

Use [Cloudflare Pages deployment notes](CLOUDFLARE_PAGES.md), [the Cloudflare operations runbook](../cloudflare/OPERATIONS_RUNBOOK.md), [migration status](../cloudflare/MIGRATION_STATUS.md) and [production readiness](../cloudflare/PRODUCTION_READINESS.md) as the operating sources of truth.
