# PCG Missions — Teams Operational Overhaul

## Objective

Make Teams a dependable ministry operating unit connecting staff onboarding, membership, leadership, follow-up execution, event responsibilities, communication and accountability. Team membership is not an authorization role and must never independently grant access to protected records.

## Corrections implemented in this change

1. **Team-scoped roster identity visibility.** The Worker now returns names for a reader with either branch-scoped or team-scoped `team.read`. The membership query remains restricted to teams led by the authenticated Team Leader when the grant is team-scoped. It does not grant branch-wide staff-directory access.
2. **Frontend permission alignment.** The Teams workspace distinguishes permission to view members of an authorised team from permission to browse the branch staff directory. Team-scoped readers can see the names returned for their own team; add/remove/promote controls remain restricted to `team.manage` and branch directory access.
3. **Complete staff candidate pagination.** Team administration now loads the staff directory in pages rather than silently limiting the candidate list to the first 50 records. The loop has a defensive upper bound.
4. **Operational readiness visibility.** The team detail view displays the existing Worker-derived eligibility indicators for contact assignment and follow-up assignment.
5. **Actionable lifecycle errors.** The Worker preserves the database's `TEAM_HAS_ACTIVE_MEMBERS` invariant as a 409 response, and the workspace explains how to resolve it. Team Leader role and duplicate-membership errors also receive explicit user-facing guidance.

6. **Team Leader operations overview.** The staff Overview now shows active teams the signed-in Team Leader currently leads, effective active members, and team-assigned follow-up workload from the existing team-scoped API response. It does not treat individually assigned tasks as team-owned work. Counts are explicitly qualified when the task list is paginated; this is not yet a full-period productivity report.

## Operating model and invariants

- **Branch** identifies where the staff member serves.
- **System role** determines capabilities and scope.
- **Team membership** identifies ministry affiliation.
- **Work assignment** identifies the person or team accountable for a particular contact, follow-up task or event responsibility.
- A person may belong to multiple teams in the same branch; every membership has its own effective dates and revocation history.
- Team Leader membership requires an active `team_leader` role assignment in the same branch. Team membership alone does not grant Team Leader permissions.
- Team-scoped reads must be filtered in the Worker/D1 query; UI hiding is not an authorization boundary.
- Contact and follow-up work remains governed by the existing contact assignment, task assignment and follow-up capability checks. Team membership is not a substitute for assignment.
- Prayer and pastoral records remain separately protected; membership in a Prayer Team does not grant access to private prayer narratives.
- Removing a member revokes current team scope but preserves the append-only audit and membership history.
- Deactivating a team must not silently orphan active membership or operational assignments. The existing database guard remains authoritative.
- Newly provisioned staff accounts have a mandatory first-login password setup. Membership should be activated only after the account is fully activated and the required role assignment is effective; do not bypass the first-login gate to make onboarding appear complete.

## Existing integration points

The current system already connects teams to contact assignment, follow-up task targets, event staffing and team-bound Chat membership. This change corrects the roster/readiness experience; it does not claim to introduce a new task engine or replace those existing workflows.

## Remaining release gates

- Add authenticated browser acceptance for Admin/Pastor, Coordinator, Team Leader and non-leader roles covering roster identity scope, branch isolation, member lifecycle, first-login activation and Team Leader promotion/revocation.
- Verify team task counts and productivity metrics against the same effective team/branch/assignment predicates used by follow-up APIs before exposing performance dashboards.
- Add a guided post-first-login team placement flow to staff onboarding. Do not insert team membership during account creation while `must_change_password=1`.
- Add a handover workflow before team deactivation when contacts, follow-up tasks or event responsibilities remain assigned.
- Run Cloudflare Worker tests, D1 migration/security tests, frontend typecheck/build, and authenticated preview acceptance before merge.
- No production migration, deployment, live data mutation, or Cloudflare resource change is part of this pull request.
