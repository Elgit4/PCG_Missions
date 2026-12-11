# PCG Missions — Implementation & Deployment Plan

**Current baseline:** 29 November 2026  
**Scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Runtime guide:** [Cloudflare Runtime](../cloudflare/README.md)

This is the active implementation and release plan. Cloudflare is the only supported deployment platform; retired provider deployment plans are not maintained.

## 1. Delivery rules

- Implement only retained product areas in Document 49.
- Keep the six-role authorization model and enforce every capability/scope check in the Worker.
- Keep public and staff data projections separate.
- Keep D1 migrations forward-only. Do not edit applied migrations or use production for test fixtures.
- Preserve historical report, service-area and attendee data until dependency and retention reviews are approved.
- No production migration or deployment is implied by source changes, CI success or preview status.
- No live SMS dispatch or provider-key rotation is allowed as part of routine testing or this cleanup.

## 2. Retained delivery sequence

1. Complete code-level removal of the seven owner-identified modules and update documentation.
2. Validate retained Contacts, Follow-up, team assignment and handoff workflows.
3. Validate assigned-only Prayer access and reason-coded/audited oversight.
4. Validate Public Events, private flyer delivery and staff event assignment.
5. Preserve staff attendance/check-in/closeout while designing a direct attendance workflow to replace the current attendee-registration dependency.
6. Validate private internal notifications and operational dashboard summaries.
7. Validate the public church profile, simple welcome introduction, Daily Word and digital resources.
8. Validate six-role authentication, session refresh, password lifecycle, route denial and account administration.
9. Verify PWA installability and confirm no protected operational data is cached offline.
10. Exercise only Arkesel sandbox behavior in non-production; live dispatch stays disabled.

## 3. Required automated verification

- Frontend TypeScript type-check, lint, unit tests and production build.
- Worker TypeScript type-check and route/security tests.
- Full SQLite/D1 migration replay, trigger invariants, foreign-key checks and capability/grant tests.
- Worker authorization tests for all six roles and branch/team/event/assignment scope.
- Retired route tests proving a 404 response before D1 access.
- Public-content tests proving only church profile, Public Events, Daily Word and digital resources are projected.
- Tests proving public attendee creation, RSVP, QR registration and Transport are unavailable.
- Tests for staff event attendance/check-in/closeout and all remaining dependencies on staff attendee records.
- Private event-media authorization and signed URL expiry tests.
- Authenticated acceptance for positive and negative user journeys.

A passing unit suite or type-check does not prove the full application works end to end.

## 4. Preview and production gates

### Preview

- Use the isolated preview D1 database and exact preview Worker/Pages origins.
- Apply only the candidate forward-only migrations to the isolated preview environment.
- Run current-head CI and authenticated acceptance.
- Verify public, authenticated and unauthenticated route behavior.
- Complete a synthetic-data restore rehearsal and confirm test data is removed or restored.
- Do not configure or use production credentials in preview tests.
- Do not send live SMS.

### Production

Production deployment is a separate owner-controlled operation. Before any production change:

- Confirm current production D1 schema and migration ledger.
- Confirm the six-role staff/credential preflight and active Admin/Pastor owner readiness.
- Pass isolated authenticated acceptance and restore rehearsal.
- Review the exact migration and Worker/Pages commits.
- Use the guarded production workflow and its exact confirmation requirements.
- Verify production health, session boundaries, public data allowlist and core authenticated journeys after deployment.

Do not create a production authorization marker, dispatch a guarded production workflow, apply a migration, deploy a Worker/Pages build or change a secret without explicit owner approval.

## 5. Environment and secret handling

- Keep production and preview D1, Worker, Pages and media resources separate.
- Keep Better Auth secrets, service credentials, Arkesel API keys and webhook signing secrets server-side.
- Never store secrets in source, frontend variables, documentation, chat or CI logs.
- Do not replace or rotate an existing Arkesel key without explicit approval.
- Use synthetic contacts, staff identities, tasks and events for tests.
- Keep private event media inside the private EU KV namespace and Worker-signed access path.

## 6. SMS release gates

Live SMS remains disabled. Sandbox testing must force sandbox mode and use non-production credentials/configuration. Before any future live activation, separately approve:

- provider account/key and sender identity;
- lawful basis/consent evidence, opt-out/suppression and contact preferences;
- permitted recipient classes and explicit send capabilities;
- approved templates and neutral content for sensitive workflows;
- rate limits, idempotency, spend limits and provider delivery callbacks;
- delivery audit, failure handling and operational support.

## 7. Current implementation status source

Use the active PR head, its exact GitHub workflow runs and the dated Cloudflare environment records as evidence. The source PR does not change production. A read-only Cloudflare D1 query on 29 November confirmed production schema 45 and preview schema 51. Preview already contains Arkesel migrations 0050 and 0051. PR #218 preserves those exact files and uses migration 0052 for scope cleanup. Check the current Cloudflare status document before making any release claim.

## 8. Change control

Any request to restore a retired module, add a new public write flow, expand a role's capability, enable offline data or enable live SMS requires documented owner approval, threat/privacy review, migration/API/UI updates, acceptance tests and separate release authorization.
