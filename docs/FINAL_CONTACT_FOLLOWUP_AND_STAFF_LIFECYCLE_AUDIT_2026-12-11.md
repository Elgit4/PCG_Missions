# PCG Missions — Final Contact, Follow-up and Staff Lifecycle Audit

**Audit date:** 11 December 2026  
**Repository:** `Elgit4/PCG_Missions`  
**Scope:** Contact capture and privacy, explicit assignment and handoff, contact activity, follow-up reports and tasks, reminders and notifications, staff provisioning, roles and approvals, password recovery, staff deletion, branch isolation, transaction handling, retries and user feedback.

## Executive result

The review covered the workflow from the first contact record through assignment, follow-up activity and closure, then the administrator paths required to provision, recover and retire staff accounts. It also examined the Worker and D1 boundaries behind those screens, because client-side controls alone are not an authorization boundary.

The audit identified and addressed the defects listed below. It added schema-59 idempotency for contact activity and schema-59 authorization corrections for manual follow-up task creation, advanced the release gates to schema 59, and expanded UI, Worker, migration and authenticated acceptance coverage. **At the time this audit was first drafted, production rollout and authenticated acceptance were still release gates.** The later guarded production workflow [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) subsequently passed schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal and cleanup. Live operational sign-off remains separate and pending.

## Findings and corrections

| Severity | Finding | Correction in this audit |
|---|---|---|
| High | Password-reset approval did not enforce the independent-review rule that applies to Admin/Pastor privilege changes. The UI could offer an administrator their own request. | Worker now rejects both self-approval and self-denial with `RESET_SELF_REVIEW_FORBIDDEN`. The reset queue includes the target profile ID and the UI replaces the review controls with an explanation for the requester's own entry. |
| High | Password-reset requests could be repeatedly created for one account using different IP addresses. The IP limiter alone did not protect the review queue. A read-only account limit also had a race between check and insert. | Account-level limits suppress a second active request and limit new requests over a 15-minute window. The same generic response is preserved for unknown, throttled and already-pending identities. The final D1 `INSERT … SELECT` repeats the limit atomically at the write boundary. |
| High | Field Workers had an assigned-scope `followup.task.create` grant and a legacy `followup.create` grant. This let an execution-only role create new queue items and assign them to itself; the UI surfaced “New task” from the same grant. | Schema 58 removes both manual task-create grants from Field Worker, Follow-up Volunteer and Prayer Intercessor. The Worker now requires matching branch/team task-create and task-assign authority, and the UI renders creation only for branch/team supervisory grants. Admin/Pastor and Coordinator retain branch creation; Team Leaders retain team creation. Execution roles retain assigned-task read and status-transition access, but not queue scheduling/instruction edits; they may create a linked next-action only by submitting an authorised contact follow-up report. |
| High | A task could be reassigned using an old owner snapshot while another handoff was completing. | Reassignment now compares the status, assignee and team values read by the handler in the final update. Only open/in-progress tasks can be handed off; a stale update returns a conflict for the UI to refresh. |
| Medium | The Worker supported cancel and reopen, but the follow-up UI exposed only Start and Complete. | Assigned staff can cancel an active task (with confirmation and retained history) and reopen completed/cancelled tasks. The success message distinguishes each state transition. |
| Medium | Assignment deletion could describe every affected task as “returned to the management queue”, including completed and cancelled historical rows. A readback failure could also imply a made-up historical count. | The response separately counts active tasks returned to the unassigned queue and historical tasks detached from the deleted assignment. If the readback cannot verify either count, both are `null`; the UI tells the operator to refresh instead of inventing a breakdown. |
| Medium | A contact-create retry that returned the already-created contact could still increment the UI's new-contact and recent-contact totals. | Contact rows are upserted by ID, but new-record counters increment only when the Worker response is not an idempotent replay. |
| Medium | A saved staff-role change or role-approval decision could be reported as failed if a subsequent read-only directory/queue refresh failed. | Mutation success and secondary list refresh are now separate. A failed refresh says the change was saved and directs the user to refresh before repeating an action. Ambiguous transport/server failures direct the user to verify state before retrying. |
| Medium | Ordinary contact notes and interaction entries had no database-enforced retry key. A dropped connection after a successful write could create duplicates when a staff member retried. | Schema 57 adds request IDs, request digests, unique indexes and validation triggers. Worker writes use `Idempotency-Key`, compare a keyed HMAC of the canonical payload, return the original row on a matching replay and reject key reuse with changed content. Client request keys are retained across uncertain failures and cleared only after a confirmed success. |
| Medium | The interaction timestamp could change between an original submit and retry when the form left it blank, making the same key appear to represent different payloads. | The client pins the occurrence instant to the first submission and reuses it with the retained request key. |
| Low | Password-reset queue empty-state copy implied that an alert had to be delivered for the request to be visible. | The copy now correctly identifies the protected Access requests queue as the source of truth; notifications are only an alert. |

## Workflow-by-workflow review

### 1. Contact capture

- Contact capture is restricted to the authorized staff workflow; it is not public self-registration.
- The client normalizes the capture payload and sends the branch through the authenticated request context. The API adapter maps UI field names to the Worker contract, rather than passing display-only properties into the Worker.
- The Worker validates names, E.164 phone numbers, email syntax, age-range/language length, and an allowlist of source metadata keys.
- Private identity fields require a separate capability check. Responses redact phone, email and pastoral/private identity fields from callers who do not have identity-read permission.
- Capture has a client request ID and a server-side receipt; a retry with the same payload returns the existing contact, while changed content under the same key is rejected.
- The creator is **not** automatically made the follow-up owner. Capturing a contact and taking responsibility for its follow-up are distinct operations.
- The UI now avoids incrementing contact totals on an idempotent replay.

### 2. Follow-up task creation versus execution

- Manual task creation is a queue-management action, not an automatic consequence of having a contact or a follow-up assignment.
- Admin/Pastor and Coordinators can create tasks within their active branch and assign them to eligible staff or teams. Team Leaders can create and assign tasks only within their active team.
- Field Workers and Follow-up Volunteers can read and update the status of tasks already assigned to them and submit contact follow-up reports. They cannot create manual tasks, change task ownership, reprioritise the queue, move due dates or rewrite supervisor instructions.
- Prayer Intercessors do not receive ordinary visitor follow-up task access.
- A report submitted against a currently assigned contact may create a linked next-action task in the same transaction. This preserves the operational “report what happened and schedule the agreed next step” workflow without granting manual task-queue creation to execution roles.
- The API enforces these rules independently of the browser: the create route requires matching non-assigned `followup.task.create` and `followup.assign` scopes. The update route reserves task priority, deadline and instruction changes for branch/team supervisors. The browser hides task-creation entry points unless the active capability is branch/team scoped.

### 3. Contact assignment and deletion

- Assignment is explicit to a staff member or team, branch-scoped and reasoned. The Worker verifies that the target is active and eligible in the relevant scope, rather than trusting a client-side dropdown.
- Assignment history is append-only. Current responsibility, previous owners, actor, reason and time are available as history.
- Assignment removal uses a permanent deletion confirmation and a required reason. D1 requires an immutable assignment-deletion snapshot, unassigns all linked task ownership before the live assignment row can be deleted, and keeps contact reports and follow-up history.
- Active open/in-progress tasks return to the management queue. Completed/cancelled records remain historical; they are not described as new active queue work.
- A post-commit count readback is treated as secondary. Failure to read the count does not turn the committed deletion into a reported failure.

### 4. Notes and interactions

- Notes and ordinary interaction records preserve author/actor attribution and current contact-scope checks.
- New schema-59 columns and unique indexes give each staff actor a durable retry receipt per branch. Existing records are preserved with null legacy keys.
- The Worker stores a 32-byte HMAC digest using the stable Better Auth secret, not a plain hash of free-text pastoral content. A replay with the same key and same canonical payload returns the saved record. Reusing the key for changed content returns HTTP 409.
- The client retains a request key after an uncertain network/server response, upserts returned rows by ID and only clears the key after a confirmed write.
- The UI does not treat a second submit as a new activity if the server returns a replay.

### 5. Follow-up reports, tasks and handoffs

- A follow-up report is tied to the current explicit contact assignment; the creator's historical capture action is not sufficient to grant follow-up responsibility.
- A report's actor must have the appropriate contact and interaction permissions and the current contact scope. D1 independently rechecks assignment at the write boundary.
- Outcomes that require further contact must include a next action and its due date. The report flow creates the scheduled task with the report in a single D1 batch; it does not leave an untracked next-action date.
- New tasks require exactly one valid staff or team target, correct branch/scope, an eligible target, valid priority and a valid branch-timezone due date. Only branch/team supervisors can create them; execution roles cannot self-create by relying on an assigned-scope grant. The API requires an idempotency key.
- Assigned staff can change the task lifecycle status, while only branch/team supervisors can change priority, deadline or task instructions. Task changes create append-only task events. The UI exposes start, complete, cancel and reopen for the responsible assignee. Cancel is not a hard delete.
- Reassignment requires a reason, checks the new target and writes the handoff in a transaction. The added prior-owner/status comparison prevents a stale or concurrent request from recording a second handoff.
- Scheduled reminders use a separate idempotent notification path; reassignment, rescheduling, completed work and revoked assignees are part of its acceptance assertions. Notifications contain generic text and point to the protected record, not the private report narrative.

### 6. Staff provisioning

- Staff account creation is limited to an Admin/Pastor with the required account-management and role-assignment capabilities in the active branch.
- The Worker prevents direct assignment of the Admin/Pastor role through ordinary staff creation; that role uses the independent approval path.
- Better Auth identity, staff profile, branch role assignment and creation audit are written as a single D1 batch. A failed batch is expected to leave no partially provisioned staff record.
- Temporary credentials are one-time manual handoff, expire after 24 hours and require password change at first sign-in. No invitation email is claimed to have been sent.
- Duplicate email checks run before provisioning and the unique identity constraint remains the final race guard. The UI warns operators not to submit a second account after an ambiguous network response and to refresh Staff before retrying.
- If the create succeeded but the credential response was lost, the safe recovery route is the approved password-reset process; the original one-time password cannot be recovered.

### 7. Password reset and password change

- Password-reset requests are non-enumerating: valid, unknown and account-throttled inputs do not disclose whether a staff account exists.
- The Admin/Pastor Access requests list is the source of truth. Notification delivery is best-effort and must not make a stored request disappear.
- Both approval and denial are protected from self-review. The target account must still be active and undeleted at decision time.
- Approval uses a processing claim so two reviewers cannot issue concurrent credentials. The new Better Auth password invalidates the target's other sessions; D1 then sets the forced-password-change gate and appends the approval audit.
- The staff member must meet the password policy and complete the forced change before returning to the workspace. The password setup expiry is checked by the Worker.
- **Known cross-system boundary:** Better Auth password hashing/session revocation and application D1 approval state are not a single cross-service transaction. If the authentication password update succeeds and the following D1 approval batch fails, the Worker does not expose the temporary password; it attempts to retain the forced-change gate and return the request to a recoverable pending state. This must remain covered by fault-injection acceptance. An independent Admin/Pastor can then reissue recovery safely.

### 8. Role approvals and staff deletion

- Admin/Pastor privilege elevation/revocation uses distinct reviewers and audit reasons. Self-review is prohibited.
- Staff deletion requires the explicit confirmation token and a reason. The Worker and D1 guards prevent deletion while active roles, memberships, assigned follow-up work, contact assignments, event/prayer/care duties or active record shares remain.
- The deleted profile is anonymized; historical task, report, contact and audit records remain linked through durable identifiers/snapshots. Deletion is not used as a substitute for ending live responsibilities first.

### 9. Branch isolation, privacy and notifications

- Branch identity is derived from the authenticated active-branch context and checked against any requested branch ID.
- Contact identity read/write, notes, reports, tasks and staff administration each use capability and record-level scope checks; team/assigned scopes are not treated as branch-wide access.
- Sensitive report text and private pastoral context are excluded from notification bodies. Inbox notifications are scoped, use typed targets and rely on normal authorization when opened.
- SMS, email campaigns and push dispatch remain disabled unless a separate release decision explicitly enables them. A successful in-app notification record must not be described as proof that an email or device alert was delivered.

## Migration and release controls

Migrations `0057_contact_activity_idempotency.sql` and `0058_restrict_manual_followup_task_creation.sql` add activity retry protection and the supervisory task-creation grant boundary. The subsequent schema-59 migration adds the final role-scope corrections described below. The full ordered migration chain and release gates require schema 59 and the corresponding migration-ledger entry count.

The schema-59 migration chain was applied through the guarded Cloudflare production release process. Run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the migration, authenticated API/browser acceptance and restore/cleanup gates. A frontend-only Pages deployment is not an acceptable release path; PR #371 retired that independent workflow.

## Verification checklist

The branch adds or extends:
- Worker route tests for note/interaction replay, changed-payload rejection, password-reset throttling and follow-up lifecycle/handoff guards.
- API client tests for the Idempotency-Key header and invalid-key rejection.
- UI contract tests for capture counters, activity retry retention, own-reset review guidance, cancel/reopen controls and saved-mutation/refresh messaging.
- Authenticated synthetic D1/browser acceptance for independent reset review and duplicate-safe contact notes/interactions.
- Full schema-59 migration-chain checks, D1 integrity checks and release-gate expectations.

**Code review and CI:** implementation and regression coverage were merged in PR [#366](https://github.com/Elgit4/PCG_Missions/pull/366); subsequent schema-59 release validation is recorded in guarded run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054).  
**Authenticated API/browser acceptance:** passed for the six synthetic roles in guarded run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054); live staff walkthrough remains outstanding.  
**Production D1 schema:** schema-59 migration and release gates passed in guarded run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054); this document does not replace a fresh read-only database inventory.
**Production deployment status:** the guarded schema-59 production release is verified by run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054). This is not equivalent to live ministry operational sign-off.

## Release decision

This work is ready for review only when frontend typecheck/lint/tests/build, Worker typecheck/tests, schema-59 migration tests, authenticated API/browser acceptance and cleanup all pass on the same PR head. Production rollout additionally requires the guarded production D1/Worker workflow and a direct schema-59 health/migration-ledger check. Do not skip those controls or claim production readiness based on static tests alone.


## Additional access-control corrections — schema 59

The post-audit role review found that Follow-up Volunteers still carried legacy note-create and canonical note-read grants that contradicted the approved role matrix. The notes-list Worker route also treated contacts.read as sufficient authority to read contact-note history. Schema 59 removes those Volunteer note grants; the Worker now requires the independent contact.note.read.scoped capability before returning note history.

The note-history route now applies the scope returned by `contact.note.read.scoped` to the contact-record predicate as well as the note-visibility predicate. This prevents a broader `contacts.read` grant from widening note-history access when a staff member has mixed role scopes. A Worker regression test protects this boundary.\n\nThe same review found that the live role grant matrix did not consistently provide the documented, scope-limited phone/email projection needed by native device call and SMS actions. Schema 59 grants contacts.contact_details.read only at the role's authorised scope: Admin/Pastor and Coordinators at branch scope, Team Leaders at team scope, and Field Workers and Follow-up Volunteers at assigned scope. It does not grant contacts.private_fields.read.

Contact reassignment and follow-up-task reassignment now explicitly require branch or team management scope in the Worker. Assigned-scope grants cannot be used to move contact ownership or hand tasks to another person, even if stale or accidentally added. Manual task creation remains restricted to branch/team supervisors; assigned staff can still progress their own work and create a linked next action only through an authorised follow-up report.


## Current production-readiness addendum — 11 December 2026

This addendum supersedes older release-status statements above where they conflict with the latest verified release evidence.

- Guarded production release run [48780473054](https://github.com/Elgit4/PCG_Missions/actions/runs/48780473054) passed the schema-59 migration rehearsal, six-role authenticated API/browser acceptance, restore rehearsal, production Worker/Pages release checks and cleanup gates.
- The production application remains Cloudflare Pages + Workers + D1 + private EU Workers KV. No Supabase or Vercel runtime dependency is supported.
- The live production roster and business dataset are not evidence of an operating ministry workflow: the 11 December read-only snapshot showed two active staff profiles, one active branch, zero active teams, one contact, zero explicit contact assignments, zero follow-up tasks and zero follow-up reports. Configure the real authorized roster and teams through the staff workspace; do not seed fake visitor or pastoral data into production.
- Automated six-role acceptance uses isolated synthetic accounts and does not replace real staff sign-in, device-based call/SMS handoff checks, a real follow-up walkthrough, or physical-device mobile acceptance.
- SMS, email and push delivery remain disabled. Native device call/SMS handoff is not a server delivery receipt.
- The separate frontend-only production workflow has been retired. Production Pages deployment must remain part of the guarded release process; ordinary frontend changes must not independently deploy to production.
- GitHub branch protection could not be applied through the available repository connection. An owner must configure required pull requests/checks and prohibit force-pushes on main before final operational sign-off.
- Cloudflare infrastructure and production data were not changed by this repository-only remediation.

**Current decision:** technically deployed; operational sign-off remains pending until the live ministry roster/team setup, real staff acceptance, end-to-end follow-up, reminder verification, privacy governance and physical-device checks are completed.
