# Assigned-contact follow-up reports

## Product purpose

A staff member responsible for a contact can write a dated operational report directly on that contact record. Reports document the contact attempt, outcome, progress and practical next action. They are not a general-purpose ministry report module and do not create a new reporting navigation area.

## Who can write

The authenticated Worker must confirm all of the following:

- The user has an active staff profile, role assignment and `contacts.interaction.create` capability in the current branch.
- The contact is active and belongs to the current branch.
- The user has current access to the contact under the effective contact scope.
- The user is the current direct assignee, or the active Team Leader of the team currently assigned to the contact. Ordinary team membership alone does not grant report-writing authority. The legacy auto-assignment created by contact capture does not count as a follow-up assignment.

The UI uses a server-projected `can_write_followup_report` value for presentation only. The Worker independently checks the assignment before accepting every write. A user losing the assignment loses access to the contact's report history unless another current permission scope still grants access.

## Report fields and lifecycle

A report records the author, contact, branch, exact active assignment ID, interaction method, outcome, report narrative, optional next action and optional next-action time. The narrative is limited to 4,000 characters and must contain at least 20 characters. A unique request idempotency key prevents accidental duplicate reports after retries. D1 revalidates the exact current assignment and active author permission at insert time. Reports are append-only: edits and deletes are rejected by D1 triggers. Corrections are recorded as a new report rather than rewriting the original.

Prayer requests, pastoral-care narratives, credentials and other highly sensitive details must not be stored in ordinary follow-up reports. Those belong in the separate restricted pastoral workflows.

## Who can read

Every report-list request is authorized against the current contact read capability and current record-level scope. Branch readers can review reports for contacts in their branch; team readers remain limited to their currently authorized team scope; assigned readers remain limited to contacts currently assigned to them. Prayer Intercessors receive no general visitor contact/report access.

## Notifications

After a report is submitted, the Worker resolves eligible recipients from active staff profiles and active `contacts.read` capability grants in the same branch. It evaluates each candidate's actual current contact-record scope before creating a notification. The author is excluded from self-notification.

Each permitted recipient receives a separate inbox row with category `contact_report_submitted` and a typed `contact` target. The target is the associated contact ID, so an in-app alert opens that exact contact record. Recipient permissions and contact visibility are rechecked in the same D1 batch as the report. Notification titles and bodies are generic and do not include visitor names, report text, phone numbers, email addresses or pastoral information. Native OS alerts open the Contacts workspace; the contact record remains protected behind normal contact authorization.

Staff with device alerts enabled also receive a native Web Push notification through the service worker. Push subscriptions are opt-in per phone/computer and are stored per staff device. Push is sent only for notifications successfully committed to the inbox. In-app notifications remain available even when push is not enabled. On iPhone/iPad, staff must install PCG Missions to the Home Screen and enable notifications for that installed app where supported. Active app sessions also surface new inbox notifications as dismissible pop-up alerts.

No SMS, email or WhatsApp delivery is part of this feature.

## Release gates

- D1 migration replay reaches schema 54 with a clean foreign-key check.
- Worker type-check, Better Auth tests, Wrangler bundle/configuration validation and authenticated acceptance pass.
- Frontend type-check, lint, unit tests and production build pass.
- Six-role authenticated acceptance verifies direct assignment, team handoff, unassigned denial, report history visibility, previous-owner revocation, Prayer Intercessor denial, notification recipient filtering and safe notification content.
- Isolated D1 restore rehearsal and the guarded production-data clone/recovery workflow pass before any production release.
