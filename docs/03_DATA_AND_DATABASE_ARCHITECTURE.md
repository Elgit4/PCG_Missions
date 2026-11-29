# PCG Missions — Data & Database Architecture

**Current baseline:** 29 November 2026  
**Scope authority:** [Document 49 — Owner-Directed Product Scope](49_OWNER_DIRECTED_PRODUCT_SCOPE_SIMPLIFICATION_2026-11-29.md)  
**Runtime reference:** [Cloudflare Runtime](../cloudflare/README.md)

This document describes the current PCG Missions data domains and their dependency boundaries. Older logical/physical PostgreSQL proposals remain historical design artifacts. They are not executable migrations and must not be applied to the active Cloudflare D1 database.

## 1. Active data architecture

- Cloudflare D1 (EU) is the primary operational and identity database.
- The Cloudflare Worker owns authentication integration, authorization, validation and D1 access.
- Browser code must not connect directly to D1 or an alternate database.
- Private event-flyer media is stored in the private EU Workers KV namespace and delivered through the Worker-controlled signed path.
- Better Auth owns staff identity credentials and sessions. Do not create a parallel password store.

The last verified environment snapshot is recorded in Cloudflare Migration Status. Production and preview schema versions are separate; a migration present in a draft PR is not an applied migration.

## 2. Retained data domains

### A. Identity and authorization

- Better Auth identities and session lifecycle.
- Staff profile and account status.
- Six fixed roles and active branch-scoped role assignments.
- Capability catalogue and role-capability grants, including inactive historical capabilities.
- Team and active team membership needed for assignment and event staffing.
- Event-specific staff assignments.
- Append-only account, role, capability and privileged-access audit history.

### B. Contacts

- Canonical visitor/contact records and minimal capture metadata.
- Protected phone/email identity fields with separate read/write capability checks.
- Ordinary notes and chronological interaction history.
- Contact assignment and assignment history.
- Contact handoff/transfer and audit trail.
- Historical Service-Area references may remain in existing records until foreign-key and retention dependencies have been separately reviewed. They must not create an active Service-Area UI or API.

### C. Follow-up

- Follow-up tasks linked to an authorised contact.
- One active primary target per task: an individual staff member or a team.
- Due date, priority, ordinary task note and lifecycle status.
- Append-only task events for creation, update, completion, cancellation and reassignment.
- Idempotency receipts and scheduled reminder processing where enabled.
- Internal notification records for intended staff recipients.

### D. Prayer and pastoral access

- Prayer request content and lifecycle status.
- Explicit current assignment to a Prayer Intercessor.
- Separate audited oversight access records.
- Sensitive access reason codes and audit metadata.
- Do not broaden Prayer record access by joining general contact or team lists.

### E. Events and attendance

- Event definition, title, description, date/time, venue, visibility/publication state and flyer reference.
- Event-specific staff/team assignments.
- Staff-controlled attendee records used by the current attendance/check-in/closeout lifecycle.
- Check-in event history and closeout submissions/reviews.
- Public projection fields are allowlisted and do not include attendee lists or private staff metadata.

Public visitor registration, RSVP, QR registration and anonymous attendee intake are not part of the data model to be implemented. The existing staff attendee-registration dependency is retained temporarily. Design and accept direct staff attendance entry before removing those rows/tables or their references.

### F. Public content

- Church profile and public contact information.
- One simple welcome paragraph stored with the church profile or served from a safe static default.
- Published Daily Word content.
- Published digital resources/tracts and optional external PDF references.
- Public Event projection.

There is no active Sermon content manager, separate Welcome-message table workflow or public Announcements feed.

### G. Internal notifications and audit

- Private per-recipient operational notifications.
- Read/unread state and safe typed target references.
- Append-only security/audit records with minimal non-sensitive metadata.
- Do not use the notification system as an announcement or broadcast channel.

## 3. Historical or excluded data domains

The following are not active product workflows:

- Standalone Calendar entries.
- Announcement records and delivery workflow.
- Sermon and separately managed Welcome-message content.
- Standalone Ministry Reports and report-review workflow.
- Service-Area coverage/territory administration.
- Public Event registrations, RSVP and anonymous attendee writes.
- Transport reservations and transport coordination.
- Offline operational-data queues and sync receipts.

Historical schema objects or records may still exist in D1. A feature removal from the UI/API does not authorize immediate table deletion. Preserve existing data and historical grant rows until the dependency, audit, privacy and retention review is complete.

## 4. Key relationships and integrity boundaries

- A contact may have multiple notes, interactions, follow-up tasks and assignment-history events.
- A follow-up task belongs to one contact and has exactly one active primary target.
- A team membership must be active and branch-consistent before it can support team-scoped assignment or event staffing.
- A staff event assignment is scoped to one Event and does not grant general branch access.
- Prayer assignment is explicit; ordinary team membership does not imply Prayer access.
- Public Events expose only approved fields. Staff attendance, check-in, attendee lists and closeout remain private.
- A private flyer object is reachable only through the authenticated/approved signed Worker media path.
- Internal notifications reference only a typed authorised target; payloads must not include contact identity values or pastoral narratives.
- Merges, reassignment, membership changes and privileged reads must preserve auditable history.

## 5. Retired capability migration

PR #218 contains forward-only migration 0052, following the shared Arkesel migrations 0050 and 0051. It verifies the expected pre-migration schema/environment and six-role catalogue, then marks the retired Calendar, Announcement, Sermon/Welcome-message, Ministry Reports and Service-Area capabilities inactive.

The migration deliberately preserves:
- capability catalogue rows;
- historical role-capability grant rows;
- Ministry Reports and Service-Area historical data;
- contact records and their historical Service-Area references;
- staff event attendance data.

Migration 0050 is a candidate in PR #218. It must not be described as applied to preview or production until the deployment ledger is checked for that environment. Production migration and deployment require separate approval through the guarded release workflow.

## 6. Online-only and privacy controls

- PWA static shell must not cache authenticated API responses or operational data.
- No offline contact capture, attendance check-in or background sync is enabled.
- Contact identity fields are protected independently from ordinary contact fields.
- Prayer and pastoral data remain isolated and audited.
- Public APIs return only explicit published fields.
- Provider credentials, session secrets and webhook secrets remain server-side.
- Use synthetic data in tests and acceptance. Real congregant data requires approved purpose, privacy notice, retention and access controls.

## 7. Migration and verification discipline

1. Treat ordered D1 migrations as the source of schema evolution.
2. Keep migrations forward-only and idempotent where intended.
3. Replay the complete chain in SQLite/D1 tests before preview deployment.
4. Validate D1 triggers, foreign keys, role grants and Worker authorization queries.
5. Keep historical data until a separately reviewed retention decision and dependency map permit cleanup.
6. Deploy preview to isolated D1, then complete authenticated positive/negative acceptance and restore rehearsal.
7. Deploy production only through the guarded release workflow and explicit approval.

PostgreSQL/Supabase design proposals in this repository are historical references, not instructions for modifying current D1.
