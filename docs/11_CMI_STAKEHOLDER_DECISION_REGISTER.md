> **Historical design artifact — superseded for current implementation 29 November 2026.** This document was prepared for the earlier CMI Follow-up v2.1/Supabase/PostgreSQL proposal. It is retained for traceability and domain history only; it is not the active D1 schema, live capability matrix, current product requirement or deployment instruction. The current scope is [Document 49](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md), with active runtime guidance in [Cloudflare Runtime](../cloudflare/README.md). Do not apply SQL, RLS, role grants or workflows from this historical design to production.

# CMI Follow-up — Stakeholder Decision Register

**Version:** 0.1  
**Baseline:** CMI Follow-up v2.1  
**Status:** Product-owner implementation defaults selected on 11 November 2026; church-policy sign-off remains separate  
**Purpose:** One review sheet for the authorization decisions (R-01–R-12) and logical data decisions (D-01–D-13).

## How to use this register

1. Review the proposed safe default and the impact of each decision.
2. Record the approved option or a written alternative in the decision column.
3. Record approver, date and any conditions.
4. Update the role matrix, ERD, physical schema and validation report before generating executable migrations.

The product owner has explicitly authorized implementation of the standard conservative defaults for all R-01–R-12 and D-01–D-13 decisions. Those selected defaults are now the engineering baseline in [document 31 — Owner-Directed Safe-Default Decision Baseline](31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md). This is product-owner authority to implement the current default, not a claim that the church board, pastoral lead, legal adviser or regulator has approved its policy implications. Stakeholders may request amendments later through change control.

## A. Authorization and role-scope decisions

| ID | Decision to approve | Recommended safe default pending approval | Current product-owner baseline |
|---|---|---|---|
| R-01 | Admin/Pastor access to prayer and care narratives | Explicit privileged oversight capability; every narrative read mediated and audited. No blanket role bypass. | Owner-directed default selected; implementation/release status tracked in document 31 |
| R-02 | Coordinator prayer management scope | Workflow/assignment/status metadata only; no narrative read until explicitly granted. | Owner-directed default selected; see document 31 |
| R-03 | Coordinator access to ordinary contacts | Operational church/branch workspace with minimized fields; no restricted pastoral fields. | Owner-directed default selected; see document 31 |
| R-04 | Team leader team administration | Own team and explicitly assigned event only; no cross-team membership changes or exports by default. | Owner-directed default selected; see document 31 |
| R-05 | Field worker and follow-up volunteer contact fields | Minimum assigned-contact fields needed for follow-up; phone/email visibility and edits separately approved. | Owner-directed default selected; see document 31 |
| R-06 | Individual SMS by field workers/volunteers | Disabled until purpose, scope, recipient eligibility, cap and approval are defined. | Owner-directed default selected; see document 31 |
| R-07 | Team leader bulk SMS permissions | May prepare team/event-scoped draft only; dispatch requires separate authorized approval. | Owner-directed default selected; see document 31 |
| R-08 | Campaign creator/approver separation | Creator and approver must be different active users; any emergency exception is explicit and audited. | Owner-directed default selected; see document 31 |
| R-09 | Coordinator automated SMS configuration | No global provider/rule enablement; allow only approved trigger catalogue and templates after explicit capability grant. | Owner-directed default selected; see document 31 |
| R-10 | Care record read/update roles | No assigned-care role exists; Admin/Pastor has only separate reason-coded, audited oversight-read capability; no care mutation grant. | Owner-directed default selected; see document 31 |
| R-11 | Intercessor creation and linked contact identity | Intercessor has read-only access to actively assigned prayer-request text; no creation, assignment management, unassigned discovery or linked contact identity. | Owner-directed default selected; see document 31 |
| R-12 | Contact/report exports and masking | Exports disabled until a dedicated scoped capability, masking, explicit confirmation, reason, audit and limits are implemented. | Owner-directed default selected; see document 31 |

## B. Logical data and workflow decisions

| ID | Decision to approve | Recommended safe default pending approval | Current product-owner baseline |
|---|---|---|---|
| D-01 | Capability-by-role matrix and Admin/Pastor oversight exceptions | Approve the matrix only after R-01–R-12 are decided; no conditional grants become effective beforehand. | Owner-directed default selected; see document 31 |
| D-02 | Whether branch is an operational boundary or one fixed configuration record | Retain one configured branch context and enforce branch consistency; do not add multi-church/tenant administration. Confirm whether additional branches are a real requirement. | Owner-directed default selected; see document 31 |
| D-03 | Contact identity, duplicate and household policy | Do not make phone/email globally unique person identifiers; use duplicate suggestions plus privileged audited merge. Model household relationships only if required. | Owner-directed default selected; see document 31 |
| D-04 | Whether a follow-up task can be assigned to both a staff member and a team | Permit one primary target (person or team) initially; add dual assignment only if the operational workflow requires it. | Owner-directed default selected; see document 31 |
| D-05 | Public registration fields, anonymous-to-contact linking and duplicate review | Collect the minimum attendee fields; keep public intake separate from staff contact access; link/create canonical contacts only through a trusted reviewable server flow. | Owner-directed default selected; see document 31 |
| D-06 | Capacity, cancellation, waitlist and transport seat rules | Enforce capacity transactionally; no waitlist until explicitly required; separate registration from transport reservation and attendance. | Owner-directed default selected; see document 31 |
| D-07 | Prayer/care oversight, retention and deletion | Separate restricted tables, assignment-based access, explicit audited oversight, documented retention and controlled archival/deletion. | Owner-directed default selected; see document 31 |
| D-08 | Offline device identity, local expiry, sign-out and conflict recovery | Offline mode disabled for the initial release; do not cache or queue contact, event-attendance or pastoral data. Re-enable only after device/session binding, encryption, expiry, sign-out and conflict-recovery tests pass. | Owner-directed default selected; see document 31 |
| D-09 | SMS provider, consent/lawful basis, opt-out, quiet hours, sender ID and templates | No live dispatch until provider and Ghana-specific sender/regulatory requirements, recipient eligibility, opt-out, quiet hours and budget are approved. | Owner-directed default selected; see document 31 |
| D-10 | Automated SMS trigger catalogue and recipient class per trigger | Start with an explicit allowlist of low-risk operational triggers; each rule disabled by default and approved before activation. | Owner-directed default selected; see document 31 |
| D-11 | Campaign creator/approver/sender separation, caps and spend limits | Separate creator and approver; enforce per-campaign and global spend/segment caps before dispatch. | Owner-directed default selected; see document 31 |
| D-12 | Report payload fields and review authority | Define typed fields for required reports; only use validated structured JSON for genuinely variable report sections. Reviewers are scope-limited. | Owner-directed default selected; see document 31 |
| D-13 | Retention periods for contacts, pastoral records, messages, delivery events and audit | Do not choose arbitrary periods in code; approve a retention schedule by data class, with legal/pastoral review and documented deletion/anonymization. | Owner-directed default selected; see document 31 |

## C. Additional security and operational approvals

These are implementation gates alongside R/D decisions:

| Area | Decision required | Recommended safe default | Status |
|---|---|---|---|
| Staff authentication | Email/password sign-in, one-time temporary-password onboarding, mandatory first-login password replacement, administrator-reviewed reset and session revocation | Supabase Auth manages passwords and sessions; temporary passwords are random, short-lived and emailed only to the verified account address. Administrators never see or set a user's permanent password. | Confirmed by product owner — 10 Nov 2026 |
| Branch model | Confirm branch count and whether branch scope applies to all operational records | One configured branch context unless church leadership confirms additional branches. | Owner-directed default selected; see document 31 |
| Public site | Exact public fields, publication authority, abuse/rate limits and contact-form retention | Published content only; no anonymous directory access. | Owner-directed default selected; see document 31 |
| SMS content | Sender identity, template approval, opt-out language, service-message classification and inbound keyword handling | No dispatch until provider capabilities and lawful handling are confirmed. | Owner-directed default selected; see document 31 |
| Offline security | Device encryption, device/session revocation, local queue expiry and shared-device sign-out | Offline mode disabled; no device-local queue or cached personal data in the initial release. | Owner-directed default selected; see document 31 |
| Audit | Events that require audit, retention, access to audit logs and tamper protection | Append-only audit with least-privilege read access; no secrets or sensitive narrative copied into generic metadata. | Owner-directed default selected; see document 31 |

## D. Approval record

| Field | Record |
|---|---|
| Church/stakeholder representative | Pending |
| Technical reviewer | Pending |
| Approval meeting/date | Pending |
| Approved R-01–R-12 | Product-owner implementation baseline selected; church sign-off pending |
| Approved D-01–D-13 | Product-owner implementation baseline selected; church sign-off pending |
| Approved authentication decision | Supabase email/password confirmed by product owner — 10 Nov 2026 |
| Approved SMS/provider decision | None yet |
| Conditions or exceptions | Pending |
| Approved ERD revision | Pending |
| Approved physical schema revision | Pending |

## E. Change-control rule

When a decision is approved:
- record the exact approved option, approver and date in this register;
- update the role matrix and/or logical model;
- update the physical schema and ERD where affected;
- add or revise authorization and database tests;
- preserve a short change rationale in the relevant design document.

The owner-directed defaults may be implemented in source-controlled branches. Do not apply migrations, provision production role grants, deploy functions or enable sensitive features in the hosted environment without a separate release authorization and completion of the relevant compliance gates.


## F. Product-owner implementation baseline — 11 November 2026

The product owner has directed the project to implement the conservative defaults for every R-01–R-12 and D-01–D-13 decision now, with later stakeholder changes handled through change control. The selected baseline and its enforcement consequences are authoritative in [document 31](31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md). This is not represented as formal church-board or pastoral-lead policy approval. The selected defaults are being implemented incrementally; the code, migration, tests and live deployment status must be verified separately. No feature may be enabled merely because its default is documented.
