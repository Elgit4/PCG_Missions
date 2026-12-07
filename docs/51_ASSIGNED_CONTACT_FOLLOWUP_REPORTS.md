# Assigned-contact follow-up reports

## Product decision

Follow-up reports live inside each Contact record. They are not a replacement for the retired standalone Ministry Reports workspace and they do not create another reporting dashboard.

The report is an append-only operational record attached to the contact's explicit active assignment at the time of submission. It records:

- Contact method: call, visit, message, meeting or other.
- Outcome: connected, no answer, follow-up required, visit completed, not interested or other.
- Report narrative (10–4,000 characters).
- Optional next-action date and operational note.
- Author, assignment snapshot and server timestamp.

A report cannot be edited or deleted. Corrections must be submitted as a new report so the original chronology remains intact. Report creation uses an idempotency key to prevent duplicate submissions when a device loses its connection or retries.

## Authorisation

The new `contacts.followup_report.create` capability is granted with the existing contact scope:

| Role | Report submission scope |
|---|---|
| Admin/Pastor | Branch |
| Coordinator | Branch |
| Team Leader | Their active team |
| Field Worker | Explicitly assigned contacts |
| Follow-up Volunteer | Explicitly assigned contacts |
| Prayer Intercessor | Not granted |

The Worker checks the capability, selected branch, contact visibility and current explicit assignment. The D1 insert trigger independently verifies the author, active role, effective scope and assignment. It rejects auto-capture assignments and expired/reassigned ownership.

Report history is read through the existing contact-read permission and the current contact-scope predicate. This means access follows the current effective contact permissions, not a permanent grant to a former assignee.

Team Leaders may report on contacts currently assigned to their team or on active follow-up work assigned to a member of their team. A staff member who only captured a contact does not gain report access or follow-up responsibility from capture.

## Notification delivery

The report insert and in-app notification fan-out run in the same D1 batch. The recipient query selects active staff in the same branch who have `contacts.read` at a matching branch, assigned or team scope for that contact. The report author is excluded. Notification idempotency keys prevent duplicate inbox records.

Every eligible recipient gets a durable in-app notification. Each eligible recipient's registered push subscriptions are then sent a Web Push alert using the existing VAPID/Web Push implementation. Each subscribed device receives the alert independently; expired subscriptions are removed. Push transport is best-effort and does not roll back a saved report or remove its in-app notification.

Notification title and body are generic. They do not include the visitor's name, phone, email or report narrative. The target is a typed `contact_followup_report` reference; the server rechecks contact access when the recipient opens the report.

### Device behaviour

- In-app notification inbox: available to all permitted recipients when they open or refresh the staff workspace.
- Foreground live toast: appears in the active workspace when the notification centre polls and detects a new record (the inbox polls every 15 seconds).
- Native mobile/desktop notification: appears on each device where that staff member has enabled PCG Missions device alerts, granted browser/OS permission and has a working service-worker push subscription.
- iPhone/iPad: install PCG Missions on the Home Screen, open the installed app and enable alerts there. Browser/OS settings can still block notifications.
- Users can disable alerts on a device without losing their in-app notification history.

The push body intentionally remains generic because lock-screen notifications can be visible to other people.

## Sensitive information boundary

This is an ordinary follow-up report, not a pastoral-care or prayer record. The form warns staff not to include prayer requests, counselling narratives, medical/financial details, credentials or unrelated sensitive content. Those belong in the restricted prayer/pastoral workflows and must not be copied into this report stream.

## Release and verification

Migration `0054_contact_followup_reports.sql` advances the source schema from 53 to 54. It is forward-only and guarded against an unexpected starting schema. It preserves existing notification rows while widening the category/target allowlists.

Acceptance coverage includes:
- All six role identities.
- Assignment required before report submission.
- Field Worker report creation and replay idempotency.
- Admin/Pastor and Coordinator branch reads and inbox notifications.
- Denial for an unrelated Field Worker, out-of-scope Team Leader, Follow-up Volunteer and Prayer Intercessor.
- Author exclusion and generic notification payload.
- Team Leader access through an active task assigned to a member of their team.
- Append-only and assignment guard triggers.
- Complete D1 migration-chain and release-health checks at schema 54.

The feature branch must pass Worker typecheck, schema/unit tests, frontend typecheck/lint/tests/build, authenticated API/browser acceptance, and the isolated D1 restore rehearsal before merge. Production D1 remains at schema 53 until the normal guarded, owner-approved production release applies schema 54. No production migration or deployment is triggered by this feature branch.
