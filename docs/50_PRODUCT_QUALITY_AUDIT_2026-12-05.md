# PCG Missions — Product quality audit

**Audit date:** 5 December 2026  
**Baseline commit:** `e8a5de1824430c66ab48480f92381c650636fea8`  
**Production release:** [Guarded release run #47527896901](https://github.com/Elgit4/PCG_Missions/actions/runs/47527896901)  
**Status:** Initial source and release-evidence audit; not a substitute for live authenticated usability research.

## Executive assessment

PCG Missions now has a verified Cloudflare production deployment and a strong operational foundation: schema-53 production D1, Better Auth, server-enforced capabilities, branch-scoped data access, isolated six-role acceptance, a successful production-data clone/recovery rehearsal, and post-deploy Worker/Pages endpoint checks.

The highest-value quality work is now **incremental frontend simplification and end-to-end workflow hardening**, not another wholesale rewrite. Preserve working workflows and production data; make each improvement behind tests and a reviewable pull request.

## Verified baseline

- Runtime: Cloudflare Pages, Pages Functions, Worker, EU D1 and private EU Workers KV for event media.
- Release #47527896901: all four jobs passed, including the isolated six-role API/browser acceptance, restore verification and scratch cleanup, production-data clone/recovery rehearsal, and guarded Worker/Pages production deployment.
- Production health response: `ok=true`, `environment=production`, `schema_version=53`, `auth_configuration=ready`.
- Anonymous `/api/v1/me` requests return the expected 401 boundary on both direct Worker and Pages same-origin routes; Better Auth session endpoint and CORS checks passed.
- Follow-up reminder Cron is registered at `*/15 * * * *`. A successful scheduled invocation is not by itself proof that a due task creates and delivers a notification; that requires an isolated synthetic due-task acceptance.
- Frontend CI baseline from the latest reviewed login-palette fix: 34 test files and 236 tests, with type-check, lint and production build passing.
- SMS, email and push delivery remain disabled.

## Source-level findings

### 1. Frontend styling has accumulated too many cascade layers — high priority

`web/src/main.tsx` imports 15 stylesheet layers, including the original `styles.css`, `production.css`, `ui-refresh.css`, `production-polish.css`, `frontend-system.css`, and several files explicitly named as final mobile/dark-mode patches. Together, the imported files contain approximately 615 KB of CSS source. A selector inventory found 25 selectors defined across multiple files; global `:root` tokens are redefined in eight imported stylesheets. This creates an order-dependent cascade and makes future visual regressions harder to isolate.

**Action:** map ownership of selectors and design tokens; add computed-style regression coverage for critical shared components; consolidate one component family at a time into the canonical system; remove an override only after its replacement is covered at desktop, tablet and mobile breakpoints. Do not delete the patch files in bulk.

### 2. Design tokens are not yet the single source of truth — high priority

The legacy stylesheet and newer frontend system both define global colours, surfaces, typography and component primitives. The newer system uses a restrained blue/red/green palette, but old selectors remain imported and can still influence components not fully migrated.

**Action:** establish semantic tokens for page, surface, text, muted text, border, primary, destructive, success, warning and focus states. Verify contrast for both themes and ensure controls inherit the same token contract.

### 3. Dashboard data is intentionally permission-scoped, but loaded previews need clear semantics — medium priority

The overview hides contact and task information when the corresponding capability is absent. Contact totals are sourced separately from the visible preview; task metrics are calculated from loaded task records and disclose when more than the first 50 tasks exist.

**Action:** retain those scope labels; add explicit refresh/last-updated states and avoid presenting loaded-preview counts as branch-wide totals. Validate summary calculations against paginated API responses.

### 4. Authorization is correctly treated as a server responsibility — maintain

The frontend derives navigation from server-issued, branch-bound capability grants. The source comments correctly state that this is a presentation guard and the Worker remains authoritative.

**Action:** maintain negative API tests for every mutation and sensitive read. A hidden button is never considered an authorization test. Include branch, team, assignee and prayer/care scope in acceptance coverage.

### 5. Event operations are split into focused workflows — maintain and simplify

The Events workspace separates event editing, staffing assignments, attendance/check-in and closeout, with request-version and mutation guards in the source.

**Action:** keep these boundaries; improve empty/error/loading states and mobile action density without weakening concurrency or idempotency protections. Public Events remain discovery/details only.

### 6. Product scope must remain controlled

The current owner-directed scope explicitly retains Contacts, Follow-up, restricted Prayer, minimum Teams, public church profile, Daily Word, digital resources, PWA shell and public Events. It excludes standalone Calendar, broadcast Announcements, sermon management, standalone Ministry Reports, Service-Area management, public RSVP/registration and several unrelated expansion ideas.

**Action:** do not reintroduce excluded modules to improve a score. Improve the retained operational summaries and exports only where they fit the approved scope; any scope change requires a separate owner decision.

### 7. Operational readiness is improved, but external delivery remains gated

The guarded release verified the runtime and reminder Cron. Live Arkesel SMS, production email and push remain disabled; the consent-gated Arkesel foundation is a separate review item.

**Action:** review PR #287 for consent capture, recipient eligibility, auditability, rate limiting, idempotency, provider failure handling and a hard production send gate. Keep all live dispatch disabled until the owner explicitly approves a controlled activation and a verified sender/provider configuration exists.

## Prioritised implementation plan

| Priority | Workstream | Required proof |
|---|---|---|
| P0 | Preserve production baseline and update stale release documentation | Docs match the successful 5 Dec run and clearly distinguish synthetic acceptance from live roster use |
| P1 | Frontend cascade and token audit | Selector ownership map; no visual regressions at 320/375/768/1024/1440 px; light/dark contrast tests |
| P1 | Contact and Follow-up usability | Create, assign, reassign, transfer, note, schedule, complete and overdue flows pass role-aware browser acceptance |
| P1 | Admin visibility and staff lifecycle | Admin/Pastor can inspect permitted assignment/progress state; staff provisioning, temporary credentials, first login and reset paths pass |
| P1 | Security regression suite | Six roles, branch boundaries, team/assignee scope, sensitive prayer access and audit events pass positive and negative API tests |
| P2 | Dashboard quality | Accurate labels, refresh states, scoped summaries and useful empty/loading/error states |
| P2 | Events and public visitor experience | Public allowlist, event media signing, staff assignment, attendance and closeout pass on mobile and desktop |
| P2 | Notification delivery | Synthetic due-task notification is created once, visible to intended recipient, retried safely and audited; no live SMS/email/push during tests |
| P3 | Arkesel production activation readiness | Separate owner approval, consent proof, provider configuration and a guarded canary plan |

## Acceptance standard

A work item is complete only when:

1. Its API/data behaviour is correct, not merely its screen.
2. The Worker enforces the permission boundary.
3. Positive and negative tests cover relevant roles and branches.
4. Mobile and desktop layouts are checked at realistic viewport widths.
5. Loading, empty, error, retry and success states are usable.
6. No existing production data is deleted or rewritten without a separately approved migration.
7. CI passes and the change is merged through review.
8. Any production change uses the guarded Cloudflare release workflow and post-deploy health checks.

## Immediate next engineering task

Start with the frontend cascade audit: inventory the 15 stylesheet imports and their selector ownership, then migrate one high-traffic component family at a time into the canonical design system. This reduces visual regression risk before changing dashboard, Contacts, Follow-up or Events layouts.
