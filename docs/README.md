# PCG Missions — Documentation Index

**Current scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Functional baseline:** [Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md)  
**Active runtime:** Cloudflare Pages, Cloudflare Worker, Better Auth, EU D1 and private EU Workers KV.

PCG Missions is operated exclusively on Cloudflare. Retired Supabase/Vercel source trees, provider-specific CI workflows, deployment configuration, legacy schema proposals and obsolete API contracts have been removed. The documents below describe the current product and supported operating model.

## Current operating documents

| Order | Document | Use it for |
|---|---|---|
| 00 | [Master Product Specification](00_MASTER_PRODUCT_SPECIFICATION.md) | Product definition, roles, policies and acceptance gates |
| 49 | [Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md) | Retained workflows, scope removals and migration boundaries |
| 01 | [Functional Requirements & Workflows](01_FUNCTIONAL_REQUIREMENTS_AND_WORKFLOWS.md) | Required user journeys and behaviour |
| 02 | [Roles, Permissions & Security](02_ROLES_PERMISSIONS_AND_SECURITY.md) | Six roles, capability model, scope and privacy |
| 03 | [Data & Database Architecture](03_DATA_AND_DATABASE_ARCHITECTURE.md) | Active data domains and integrity boundaries |
| 04 | [Application Architecture & UI/UX](04_APPLICATION_ARCHITECTURE_AND_UI_UX.md) | Runtime, request flow, navigation and UX |
| Guide | [PCG Missions Staff and Visitor Guide](CMI_FOLLOW_UP_APP_GUIDE.md) | Instructions for retained workflows |
| Runtime | [Cloudflare Runtime README](../cloudflare/README.md) | Environment separation, release workflows and operations |
| Status | [Cloudflare Migration Status](../cloudflare/MIGRATION_STATUS.md) | Dated deployment and migration evidence |
| Reports | [Assigned-contact Follow-up Reports](54_ASSIGNED_CONTACT_FOLLOWUP_REPORTS.md) | Follow-up reporting and staff notification behaviour |
| Quality | [Product Quality Audit](50_PRODUCT_QUALITY_AUDIT_2026-12-05.md) | Product quality findings and verification evidence |
| Mobile | [Mobile Interface Audit](MOBILE_INTERFACE_AUDIT_2026-12-10.md) | Mobile layout and usability findings |
| Follow-up | [Final Contact/Follow-up and Staff Lifecycle Audit](FINAL_CONTACT_FOLLOWUP_AND_STAFF_LIFECYCLE_AUDIT_2026-12-11.md) | End-to-end workflow and access-control audit |

## Retained product areas

The active product is focused on authentication and role-based access, Contacts, Follow-up, restricted Prayer access, Events and public event discovery, minimum Teams/membership primitives, internal notifications, public church profile/welcome, Daily Word and digital resources.

Public Events are retained. Public RSVP, self-registration, QR registration and attendee intake are not included. Staff-controlled attendance/check-in/closeout remains an internal workflow while its current attendee-record dependency is replaced.

## Owner-directed exclusions

The seven areas identified for removal or simplification are Calendar, Announcements, Sermons, separate Welcome-message management, Teams & Service Areas as a broad standalone product area, Ministry Reports and Event Registration for public visitors. The product retains only the team and attendance primitives necessary for follow-up assignment, team-scoped access, event staffing and the current check-in/closeout lifecycle.

Transport reservation, WhatsApp automation, territory maps, testimonies feeds, discipleship lesson paths, seeker-facing AI tools and multi-church administration are also excluded.

## Verification and release discipline

A green automated test is evidence only for the checks that ran. Release readiness additionally requires current-head CI, Worker and D1 migration validation, authenticated positive and negative role acceptance, public-site privacy checks, preview deployment evidence, restore readiness and explicit release authorisation.

No production migration or deployment, data deletion, provider credential rotation or live SMS is authorised by this documentation index.