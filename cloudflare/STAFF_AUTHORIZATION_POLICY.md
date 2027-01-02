# Staff roles and authorization policy

**Track:** Cloudflare production authorization baseline (schema 59; verified guarded release 11 December 2026). **Catalogue:** exactly six fixed roles. **Default:** deny unless an active role assignment grants the capability and the record satisfies its scope predicate.

## Authorization decision

Every protected operation requires all of the following:
1. A verified, non-revoked authentication session.
2. An active staff profile; invited, inactive and suspended accounts are denied.
3. An active role assignment for the selected branch and current time.
4. An active capability grant attached to that role.
5. A matching scope predicate: branch, team, assigned, event, self or explicit share.
6. Any field-level sensitivity and record-sharing restrictions.

Multiple roles are additive only for the verified actor in the selected branch. They never widen the branch boundary. A role in one branch cannot authorize access in another. The active branch must be resolved and validated server-side.

## Six-role privilege matrix

| Role | Allowed work | Explicit exclusions |
|---|---|---|
| **Admin/Pastor** | Branch-wide contacts, follow-up, teams/service areas, events, calendar, announcements, content and aggregate reports; staff account creation and permanent deletion, fixed six-role assignment, access-audit review, and grant/revoke time-bounded prayer-request shares to active intercessors. | No prayer-request or pastoral-case narrative access by default; no unrestricted export or SMS dispatch. |
| **Coordinator** | Branch-wide operational contacts/follow-up; team and area directory; event/calendar management; announcements/content; aggregate reports; limited staff directory. | Cannot create/delete staff accounts, assign roles, read staff-security audit, access prayer/pastoral narratives, export unrestricted records or dispatch SMS. |
| **Team Leader** | Team-scoped contacts and follow-up; team directory; assigned event check-in; read-only calendar, announcements and content. | No branch-wide search, staff administration, team/area administration, private contact fields, cross-team records, prayer or pastoral records. |
| **Field Worker** | Create contacts in the active branch; read/update contacts assigned to the worker; record field interactions and ordinary notes; update assigned follow-up tasks; check in only at assigned events. | No contact reassignment, branch-wide contact browsing, private contact fields, staff/team administration, prayer or pastoral records. |
| **Follow-up Volunteer** | Read/update assigned follow-up tasks; record task-related interactions; see only the minimum contact projection required for the task. | No general contact browsing, private fields, general contact notes, contact creation/reassignment, staff/team administration, prayer or pastoral records. |
| **Prayer Intercessor** | Read and update prayer workflow only for requests explicitly assigned/shared with the intercessor. | No visitor/contact CRM, follow-up tasks, staff directory, event operations, general branch records or pastoral-care cases by default. |

## Follow-up queue management

Manual task creation is a queue-management privilege, not a task-execution privilege. Admin/Pastor and Coordinators may create and allocate tasks within their active branch. Team Leaders may create and allocate tasks only within their active team, with an eligible recipient. Each action requires matching active followup.task.create and followup.assign grants at the same branch/team scope. Creating, deleting/revoking or transferring a contact assignment, and reassigning an existing follow-up task, use the same supervisory role allowlist and matching branch/team scope. Assigned executors cannot change who owns the contact or move queue work to another staff member/team.

Field Workers and Follow-up Volunteers cannot manually create arbitrary queue items, self-assign new tasks, or reassign work to another person or team. They may read and update the status of tasks currently assigned to them, and record permitted interactions. They cannot change supervisor-controlled priority, due date or task instructions.

A narrowly scoped exception supports continuity of care: an assigned worker may submit a follow-up report for a contact currently assigned to them. When the report requires another action and includes a due time, the report transaction may create one linked next-action task. That task stays with the contact's current assignee/team and is traceable to the report. This is not a general task-creation endpoint and cannot be used to create work for another contact or recipient.

A staff member with multiple active roles may manage the queue only when at least one active role in the selected branch is Admin/Pastor, Coordinator or Team Leader and the matching capability/scope checks also pass. A Field Worker or Volunteer grant alone never confers queue-management authority.

## Sensitive data boundaries

- Follow-up Volunteer note history and note creation are not granted: the note APIs require contact.note.read.scoped and contacts.note.create independently of contacts.read. Their assigned contact projection does not imply general contact-note access.
- Phone/email capture, read and update are separate capabilities. Contact creation requires contact.capture.create; including a phone/email additionally requires contact.identity.capture. Admin/Pastor and Coordinators capture at branch scope, Team Leaders at team scope with active leader membership, and Field Workers at assigned capture scope. Follow-up Volunteers and Prayer Intercessors receive no contact identity-capture grant.
- Reading phone/email requires contacts.contact_details.read and the same branch/team/assigned predicate as the contact or follow-up task. Coordinators receive branch-scoped detail access; Team Leaders receive team-scoped access; Field Workers and Follow-up Volunteers receive only the minimized detail projection for a directly assigned contact or their active assigned follow-up task, never general contact browsing. Admin/Pastor retain branch-scoped access.
- Updating phone/email requires the separate contact.identity.update.scoped grant; read permission alone must never authorize a write. Age range and preferred language continue to require contacts.private_fields.update. contacts.private_fields.read is a separate highly restricted grant reserved to Admin/Pastor; it is not implied by contact visibility.
- Follow-up task APIs must return a minimized contact projection, never the full contact row.
- Prayer request content is highly restricted; Prayer Intercessors see only explicitly assigned/shared requests. Reads and changes must be audited.
- No baseline role receives pastoral.case.read or pastoral.case.update. A separately reviewed, time-bounded explicit share is required. Reads and changes must be audited.
- No role receives bulk export, mass messaging or SMS dispatch in this seed. Each requires separate risk review, purpose limitation, rate limits and auditable approval.

## Staff account and role administration

- Admin/Pastor alone receives staff.account.manage and staff.role.assign in the baseline catalogue.
- Multiple roles per staff member are supported. Duplicate overlapping assignments for the same staff + role + branch are rejected.
- Assignments are branch-specific and time-bounded; revocation preserves history.
- The fixed six-role catalogue cannot be expanded through ordinary staff-management endpoints.
- Admin/Pastor may assign standard roles only in a branch where the actor has an active staff.role.assign grant. Granting the high-privilege Admin/Pastor role requires a separate request and approval by a second, distinct active Admin/Pastor in that same branch; the requester cannot approve their own request. The ordinary role-assignment capability does not grant Admin/Pastor elevation. The last active Admin/Pastor in a branch cannot be deleted or have that role revoked. The first two Admin/Pastor assignments are reserved for a one-time owner-controlled bootstrap; after those two slots are consumed, every additional Admin/Pastor elevation requires the separate request/approval workflow enforced by D1. The last active Admin/Pastor assignment in a branch cannot be revoked or ended.
- An administrator must never set or learn a user's permanent password. Invitation/reset links are one-time and expire; the user chooses their own password. Permanent deletion removes sessions and credentials and anonymizes identity while preserving non-identifying historical references.
- Every account creation/deletion or role-assignment change records actor, target, branch, action, reason, timestamp and safe metadata in append-only audit ledgers.

## Worker enforcement requirements

The current Worker must remain closed to business routes until these controls are implemented. Resolve actor identity from the verified session only. Never trust actor ID, role, branch, scope, assignee or capability supplied in request JSON.

- Enforce record scope in the same SQL statement that reads or mutates the record; do not fetch broad data and filter only in JavaScript.
- Branch scope requires exact active branch match.
- Team scope requires active membership in the record's team and matching branch.
- Assigned scope requires an active assignment to the exact record/task.
- Explicit-share scope requires an active, unexpired share to the exact record and purpose.
- Audit sensitive reads and all authorization administration. Never put prayer/pastoral narrative text, passwords, tokens or full contact details in audit metadata.
- Use a generic 404 for inaccessible record IDs where existence disclosure is a risk; use 403 for known capability denial without record enumeration.
- Missing or ambiguous authorization inputs fail closed.

## Not granted by default

- The `sms.sandbox.test` capability is available only in non-production and is granted to Admin/Pastor and Coordinator. Its single-recipient Worker route hard-codes Arkesel `sandbox: true`, applies a per-staff rate limit and writes masked append-only audit events. It is not a live dispatch permission. No `sms.dispatch` or bulk-send capability is seeded or granted; production does not enable the sandbox route.
Delete, merge, export, publish, SMS send, bulk import, cross-branch administration, prayer/pastoral narratives and capability-catalogue editing are deliberately absent. Add them only as separately reviewed capabilities with negative tests.

## Verification status

The schema-59 guarded production release on 11 December 2026 passed isolated authenticated API/browser acceptance across all six roles, including negative branch/team/assignment boundaries. This verifies the tested runtime authorization paths against isolated D1 fixtures; it does not replace operational roster configuration or real-staff acceptance. Keep the Worker as the authorization authority, retain deny-by-default behavior, and require the same negative authorization suite for changes to session resolution, scope-aware SQL, audit writes or capability grants.
