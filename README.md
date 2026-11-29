# PCG Missions — CMI Follow-up

**Product:** Church on Missions International (CMI) Follow-up  
**Repository status:** Requirements and architecture documentation consolidated to CMI Follow-up v2.1  
**Source of truth:** [Master Product Specification](docs/00_MASTER_PRODUCT_SPECIFICATION.md)

**Current owner-directed scope:** The 29 November 2026 decision in [document 49](docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md) supersedes the earlier v2.1 scope for standalone Calendar, Announcements, Sermons, Welcome-message management, Ministry Reports, Service-Area administration and public Event Registration. Retained areas are staff access, contacts, follow-up, prayer, Events/public event discovery, staff attendance/check-in, team assignment primitives, internal notifications, Daily Word, digital resources and the simple public church profile/welcome area. The legacy v2.1 requirements remain historical until reconciled; they must not be treated as permission to restore removed modules.

## Verified release status — 20 November 2026

**Production and PR #82 are separate release states.** Vercel production remains READY on `main` at `b83d1feb44fe5cca1e2ddc7d8026a7126a10d385`. PR #82 remains open and Draft; its source changes are not in production.

The latest verified PR application-code checkpoint is `e104f032e5c7fbf51d759d51886e157ad1cb3076`: CMI frontend CI (run `44718314508`), CMI web CI (run `44718314524`) and CMI backend CI (run `44718314514`) all passed on this exact commit. Frontend CI passed type-check, lint, dependency audit, 122 unit tests and production build; web CI passed type-check, lint, 123 unit tests and production build. Backend CI passed Deno formatting/lint/type-check and request-validation/authorization tests, replayed the ordered migrations on an isolated local Supabase stack, passed all 12 staged pgTAP suites, and shut the stack down cleanly. The latest UI audit also serializes event registration/check-in/cancellation mutations and blocks staff registration until finite capacity is configured; focused regression tests passed. The task contact-picker HTTP 401 session-expiry fix, Ministry Reports detail/pagination stale-response guards, StaffWorkspace contact/follow-up pagination guards, and workspace branch-scope guard are also covered by passing tests. The latest Vercel preview remains blocked by the provider build-rate limit; the earlier READY preview is not an exact-head preview and is not evidence for the current branch head.

Recent flyer hardening separates the approved staff-role and team-role allowlists, rejects Transport and unknown assignment roles, and protects replacement/removal with compare-and-set metadata updates. Stale concurrent updates return HTTP 409 and roll back only the new upload. Tests cover authorization allowlists and stale-replacement rollback.

Hosted Supabase still has 17 migrations through `20261112220204`. It does not yet include the three source-controlled Ministry Report migrations or the seven PR #82 migrations. The `report-operations`, `staff-notifications` and `event-flyers` Edge Functions are not deployed; `event-operations` remains on hosted version 14. These workflows remain source-only until intended-environment migration/function rollout is separately planned and approved.

The first Admin/Pastor login issue was repaired through a narrowly guarded role-assignment restore and matching audit entry; the account owner confirmed sign-in works. SMS/Arkesel remains deferred, Cloudflare migration remains cancelled, Transport remains excluded, offline staff data/workflows remain disabled, and the existing crest loader remains unchanged.

A green CI run or READY preview is not production release approval. Authenticated negative integration tests, six-role acceptance, hosted schema/function reconciliation, security-advisory review, PWA install-surface checks, operational configuration, privacy/restore readiness and separate staging/production approval remain open. See [the current implementation status](supabase-cmi/IMPLEMENTATION_STATUS.md) and [the delivery plan](docs/32_REMAINING_PRODUCT_WORK_AND_DELIVERY_PLAN.md).

## Current product baseline

- **Staff access:** Supabase Auth email/password, short-lived temporary onboarding credentials and mandatory first-login password replacement.
- **Roles:** Admin/Pastor, Coordinator, Team leader, Field worker, Follow-up volunteer and Prayer intercessor. Users may hold multiple roles, with effective permissions constrained by record, team, event and assignment scope.
- **Experiences:** staff workspace plus a public visitor site focused on church profile, public Events, Daily Word and digital resources.
- **Contacts:** scoped listing, search, detail, ordinary notes and interaction history are deployed. Contact capture exists but currently fails closed until its server-side idempotency secret is configured; duplicate merge remains unimplemented. Offline capture is disabled.
- **Events:** production currently has private-draft endpoints. PR #82 contains the staff-only non-transport registration/capacity, check-in and closeout workflows with Admin/Pastor scope; these remain source-only pending hosted migration/function rollout and authenticated acceptance. Public self-registration and Transport remain disabled.
- **Prayer and care:** restricted pastoral information and assigned intercessor access.
- **Public content:** church profile with a simple welcome introduction, public Events, retained Daily Word and digital resources; Sermons, Announcements and Welcome-message management are excluded.
- **Offline:** disabled for the initial production release until encrypted local storage, device binding, expiry and conflict-recovery tests pass.
- **Communications:** Hubtel server-side adapter is present; live SMS dispatch, campaigns and automation remain disabled until consent, sender, provider, cost and authorization controls are complete.
- **Out of scope:** multi-church network administration and the future/held capabilities listed in the master specification.

## Current implementation and deployment snapshot — 12 November 2026

Production is a usable staff-workspace foundation, not the complete CMI Follow-up v2.1 product. The deployed UI currently provides Overview, Contacts, Follow-up, Staff and Access requests. PR #40 added contact profiles, ordinary notes and call/visit/message interaction history; PR #41 improved first-contact guidance and staff-invitation failure handling. The PR #41 merge commit `4a43d87e70da876bc5caa912c7770c8069564768` is deployed to Vercel production and the production site returns HTTP 200.

The hosted Supabase project has **16 ordered migrations**, **50 RLS-enabled public tables**, **61 active capability catalogue entries**, **58 active role-capability grants** across six roles, and ten active Edge Function entries (including the retired bootstrap endpoint that returns HTTP 410). Existing event, calendar, announcement and content Edge Functions support private drafts only; their production Admin/Pastor grants and screens are not yet present.

The feature branch `feat/admin-operational-modules-and-hardening` contains capability-gated Admin/Pastor draft screens for Events, Calendar, Announcements and visitor content, typed API clients, tested branch-time-zone conversion, a forward migration adding seven branch-scoped draft-only grants, and updated regression tests. The branch is pending CI/review. It is not live until merged, deployed and its migration applied.

**Known production blockers:**
- Contact capture returns HTTP 503 `IDEMPOTENCY_NOT_CONFIGURED` when `CMI_CONTACT_IDEMPOTENCY_HMAC_KEY` is missing/too short or its version setting is invalid. Follow-up task creation requires the separate `CMI_FOLLOWUP_IDEMPOTENCY_HMAC_KEY`. Both must be generated and configured as Supabase Edge Function secrets; never place them in frontend variables, GitHub source or chat. The connected tool session cannot write Supabase secrets.
- PR #83 adds email-free staff onboarding in source: administrators receive a one-time temporary password for private handoff, while the staff member's email remains the Supabase Auth login identifier. No invitation email is sent by that flow. This change is not live until reviewed, merged and deployed. Recovery notifications may still use the configured Resend sender. One staff profile already exists from an earlier invitation attempt; do not recreate it.
- Two staff profiles are active; one has completed first-login password setup and one still requires it. There are currently no seeded contact or follow-up business records.

Still incomplete or gated: separate public visitor site, full contact merge lifecycle, team administration, typed ministry reports/review/exports, public event registration/RSVP, Transport and Service-Area administration, Sermon/Announcement publishing, pastoral mutations, SMS campaigns/dispatch/automation, offline capture/sync and retention automation. The pastoral-operations function remains undeployed pending independent security review. SMS remains disabled until the provider/sender and privacy/consent gates are approved.

Do not load real congregant data until controller privacy obligations, privacy notice/lawful purpose, operational email delivery, staging/UAT, backup-restore rehearsal, monitoring and module-specific release gates are completed.

## Proposed database design (committed review artifacts)

The current database-design proposal is committed on `main`:

- [Logical Data Model](docs/06_CMI_LOGICAL_DATA_MODEL_PROPOSAL.md)
- [Editable Crow's Foot ERD](docs/database/CMI_Follow_Up_Logical_ERD_v0.1.drawio)
- [Role/Capability Matrix](docs/07_ROLE_CAPABILITY_AND_SCOPE_MATRIX_PROPOSAL.md)
- [Owner-Directed Safe-Default Decision Baseline](docs/31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md)
- [Physical PostgreSQL Schema Proposal](docs/08_CMI_PHYSICAL_DATABASE_SCHEMA_PROPOSAL.md)
- [Database Design Validation Report](docs/09_DATABASE_DESIGN_VALIDATION_REPORT.md)
- [ERD-to-Physical Schema Traceability](docs/10_ERD_TO_PHYSICAL_SCHEMA_TRACEABILITY.md)
- [Stakeholder Decision Register](docs/11_CMI_STAKEHOLDER_DECISION_REGISTER.md)
- [Client Stakeholder Approval & Handover Pack](docs/29_CLIENT_STAKEHOLDER_APPROVAL_AND_HANDOVER_PACK.md)

These are review artifacts, not approved migrations or a production schema.

## Current scope override

[Document 49 — Owner-Directed Product Scope and Simplification Baseline](docs/49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md) is the current scope authority for the removed modules and retained Public Events. It supersedes the older v2.1 requirements for those areas. Historical specifications are being reconciled in this PR.

## Documentation — read in this order

| Order | Document | Purpose |
|---|---|---|
| 00 | [Master Product Specification](docs/00_MASTER_PRODUCT_SPECIFICATION.md) | Core product requirements, as amended by current scope document 49 |
| 01 | [Functional Requirements & Workflows](docs/01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md) | Retained user journeys and security boundaries |
| 02 | [Roles, Permissions & Security](docs/02_ROLES_PERMISSIONS_AND_SECURITY.md) | Roles, multi-role rules, access and privacy |
| 03 | [Data & Database Architecture](docs/03_DATA_AND_DATABASE_ARCHITECTURE.md) | Target data model and schema planning |
| 04 | [Application Architecture & UI/UX](docs/04_APPLICATION_ARCHITECTURE_AND_UI_UX.md) | Staff/public app structure and UX |
| 05 | [Implementation & Deployment Plan](docs/05_IMPLEMENTATION_AND_DEPLOYMENT_PLAN.md) | Delivery phases and release gates |
| 06 | [CMI Follow-up Internal User Guide](docs/CMI_FOLLOW_UP_APP_GUIDE.md) | Staff operating guide |
| — | [Full documentation index](docs/README.md) | Reading order and legacy artifact register |
| — | [Repository audit report](docs/REPOSITORY_AUDIT_REPORT.md) | Consistency findings, verification limits and remaining release gates |

## Safety and rollout boundaries

The historical top-level `supabase/` tree belongs to the earlier ChurchConnect product and must not be applied to CMI. Use only `supabase-cmi/` for CMI database work. The current CMI product is protected by server-authorized Edge Functions; browser code must not access protected business tables directly.

The product-owner default decisions are recorded in [document 31](docs/31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md). A capability shown in the database catalogue is not automatically granted. SMS dispatch, offline access, public registration, event capacity/transport/check-in, pastoral mutations and exports remain disabled until their dedicated controls, permissions, tests and release gates pass.

## Repository governance

- Keep this repository as the project source of truth.
- Update the master specification and affected functional/security/data/architecture documents when requirements change.
- Record stakeholder approvals before implementation where the documents identify an open decision.
- Use synthetic data for development and testing.
- Never commit PINs, passwords, service-role keys, provider secrets or private visitor/prayer data.

## Backend implementation status

The CMI backend is maintained in `supabase-cmi/`, separate from the legacy ChurchConnect tree. Production status, known 503 configuration failures, migration/grant counts and gated modules are maintained in [`supabase-cmi/IMPLEMENTATION_STATUS.md`](supabase-cmi/IMPLEMENTATION_STATUS.md). The first Admin/Pastor account has been provisioned and first-login setup is complete for one active profile; another active profile still requires password setup after an invitation delivery failure. SMS remains disabled pending provider approval. Never put secrets, passwords or private congregant data in source control or chat.
