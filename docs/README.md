# PCG Missions — Documentation Index

**Current scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Functional baseline:** [Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)  
**Active runtime:** Cloudflare Pages, Cloudflare Worker, Better Auth, EU D1 and private EU Workers KV.

> The original CMI Follow-up v2.1 documents and Supabase-era delivery plans are retained for traceability. They are not current implementation instructions where they conflict with Document 49 or the active Cloudflare runtime. Do not use historical documents to restore removed product modules or to execute old Supabase/Vercel deployment steps.

## Current operating documents

| Order | Document | Use it for |
|---|---|---|
| 00 | [Master Product Specification](00_MASTER_PRODUCT_SPECIFICATION.md) | Product definition, roles, policies and acceptance gates, as amended by Document 49 |
| 49 | [Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md) | Seven scope removals/simplifications, retained workflows and migration boundaries |
| 01 | [Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md) | Retained journeys and required behaviour |
| 02 | [Roles, Permissions & Security](02_ROLES_PERMISSIONS_AND_SECURITY.md) | Six roles, capability model, scope and privacy |
| 03 | [Data & Database Architecture](03_DATA_AND_DATABASE_ARCHITECTURE.md) | Data domains, relationships and integrity boundaries |
| 04 | [Application Architecture & UI/UX](04_APPLICATION_ARCHITECTURE_AND_UI_UX.md) | Active runtime, request flow, navigation and UX |
| Guide | [PCG Missions Staff and Visitor Guide](CMI_FOLLOW_UP_APP_GUIDE.md) | User instructions for retained workflows |
| Runtime | [Cloudflare Runtime README](../cloudflare/README.md) | Environment separation, release workflows and operations |
| Status | [Cloudflare Migration Status](../cloudflare/MIGRATION_STATUS.md) | Dated deployment and migration evidence |
| Reports | [Assigned-contact Follow-up Reports](54_ASSIGNED_CONTACT_FOLLOWUP_REPORTS.md) | Report workflow, access and device notifications |
| — | [Repository Audit Report](REPOSITORY_AUDIT_REPORT.md) | Repository consistency, verification limits and release gates |

## Retained product areas

The active product is focused on authentication and role-based access, Contacts, Follow-up, restricted Prayer access, Events and public event discovery, minimum Teams/membership primitives, internal notifications, public church profile/welcome, Daily Word and digital resources.

Public Events are retained. Public RSVP, self-registration, QR registration and attendee intake are not included. Staff-controlled attendance/check-in/closeout remains an internal workflow while its current attendee-record dependency is replaced.

## Owner-directed exclusions

The seven areas identified for removal or simplification are Calendar, Announcements, Sermons, separate Welcome-message management, Teams & Service Areas as a broad standalone product area, Ministry Reports and Event Registration for public visitors. The product retains only the team and attendance primitives necessary for follow-up assignment, team-scoped access, event staffing and the current check-in/closeout lifecycle.

Transport, WhatsApp automation, territory maps, testimonies feeds, discipleship lesson paths, seeker-facing AI tools and multi-church administration are also excluded.

## Historical design artifacts

The following design artifacts remain useful for domain history, but they are not the deployed D1 schema or active runtime contracts:

- [Logical Data Model Proposal](06_CMI_LOGICAL_DATA_MODEL_PROPOSAL.md)
- [Logical Crow's Foot ERD](database/CMI_Follow_Up_Logical_ERD_v0.1.drawio)
- [Role, Capability & Scope Matrix](07_ROLE_CAPABILITY_AND_SCOPE_MATRIX_PROPOSAL.md)
- [Owner-Directed Safe-Default Decisions](31_CMI_OWNER_DIRECTED_SAFE_DEFAULT_DECISIONS.md)
- [Physical PostgreSQL Schema Proposal](08_CMI_PHYSICAL_DATABASE_SCHEMA_PROPOSAL.md)
- [Database Design Validation Report](09_DATABASE_DESIGN_VALIDATION_REPORT.md)
- [ERD-to-Physical Schema Traceability](10_ERD_TO_PHYSICAL_SCHEMA_TRACEABILITY.md)
- [Stakeholder Decision Register](11_CMI_STAKEHOLDER_DECISION_REGISTER.md)
- [Client Stakeholder Approval & Handover Pack](29_CLIENT_STAKEHOLDER_APPROVAL_AND_HANDOVER_PACK.md)
- [RLS Policy & Security Test Plan](12_RLS_POLICY_AND_SECURITY_TEST_PLAN.md)
- [Data Dictionaries](13_FOUNDATION_CONTACT_FOLLOWUP_DATA_DICTIONARY.md), [14 — Pastoral, Events & Public Content](14_PASTORAL_EVENTS_PUBLIC_CONTENT_DATA_DICTIONARY.md) and [15 — SMS, Reporting, Audit & Offline](15_SMS_REPORTING_AUDIT_OFFLINE_DATA_DICTIONARY.md)

These proposals were authored for the former PostgreSQL/Supabase direction. Use current Cloudflare D1 migrations and Worker code when evaluating deployed behavior.

## Retired API contracts

The following files are preserved as historical references only. Their old endpoint examples, Supabase authentication instructions and capability definitions must not be used as live API instructions:

- [19 — Historical CMI Staff API Contract](19_CMI_STAFF_API_CONTRACT.md)
- [20 — Historical Event Draft API Contract](20_EVENT_DRAFT_OPERATIONS_API_CONTRACT.md)
- [21 — Retired Announcement Draft API Contract](21_ANNOUNCEMENT_DRAFT_OPERATIONS_API_CONTRACT.md)
- [22 — Retired Sermon and Welcome-message API Contract](22_VISITOR_CONTENT_DRAFT_OPERATIONS_API_CONTRACT.md)
- [23 — Retired Calendar API Contract](23_BRANCH_CALENDAR_OPERATIONS_API_CONTRACT.md)

Each historical contract includes a retirement notice. The active Worker route source and current Cloudflare operations documents are authoritative for runtime behavior.

Additional historical proposals and handoffs:

- [17 — Historical Event Transaction API Contract](17_EVENT_TRANSACTION_API_CONTRACT.md)
- [18 — Historical Event Idempotency Ledger Design](18_EVENT_IDEMPOTENCY_LEDGER_DESIGN.md)
- [24 — Historical Supabase Staff Access Operations Contract](24_CMI_STAFF_ACCESS_OPERATIONS_API_CONTRACT.md)
- [25 — Superseded CMI Requirements-Driven Baseline](25_CMI_REQUIREMENTS_DRIVEN_ENGINEERING_BASELINE.md)
- [26 — Historical Supabase Frontend Integration Handoff](26_CMI_FRONTEND_INTEGRATION_HANDOFF.md)
- [Typed Ministry Reports — Retired Feature Contract](32_CMI_TYPED_MINISTRY_REPORTS.md)
- [Superseded Visitor MVP Authentication and Scope Baseline](31_VISITOR_MVP_AUTHENTICATION_AUTHORIZATION_BASELINE.md)
- [Historical Repository Consistency Audit (7 November)](REPOSITORY_AUDIT_REPORT.md)

These files remain only for history and traceability. Their Supabase/PostgreSQL endpoints, public registration/Transport, Ministry Reports, Calendar or other retired-module designs must not be reintroduced.

## Historical delivery and repository artifacts

- [32 — Historical Remaining Product Work and Delivery Plan](32_REMAINING_PRODUCT_WORK_AND_DELIVERY_PLAN.md) is superseded; do not use it as the current backlog.
- Older Supabase migration folders, Edge Function implementations and PostgreSQL proposals are retained for migration traceability. They are not part of the active PCG Missions runtime.
- The old two-role ChurchConnect schema and migrations are not the target six-role PCG Missions database.

## Verification and release discipline

A green automated test is evidence only for the checks that ran. Release readiness additionally requires current-head CI, Worker and D1 migration validation, authenticated positive and negative role acceptance, public-site privacy checks, preview deployment evidence, restore readiness and explicit release authorisation.

No production migration or deployment, data deletion, provider credential rotation or live SMS is authorised by this documentation cleanup.
