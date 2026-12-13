# PCG Missions — Teams Operational Overhaul

## Objective

Make Teams a dependable ministry operating unit connecting staff onboarding, membership, leadership, follow-up execution, event responsibilities and accountability. Team membership is not an authorization role and must never independently grant access to protected records.

## Implemented in this change

1. **Team-scoped roster identity visibility.** The Worker returns names for a reader with either branch-scoped or team-scoped `team.read`. Team-scoped membership queries remain restricted to teams led by the authenticated Team Leader; this does not grant branch-wide staff-directory access.
2. **Frontend permission alignment.** The Teams workspace distinguishes permission to view members of an authorised team from permission to browse the branch staff directory. Add/remove/promote controls remain restricted to `team.manage` and branch staff-directory access.
3. **Complete staff candidate pagination.** Team administration loads the staff directory in pages rather than silently limiting candidates to the first 50 records.
4. **Operational readiness visibility.** Team details display Worker-derived eligibility for contact assignment and follow-up assignment.
5. **Actionable lifecycle errors.** Membership and deactivation conflicts are returned as explicit 409 responses with user-facing resolution guidance.
6. **Team Leader operations overview.** The staff Overview shows active teams the signed-in Team Leader leads, effective members and explicitly team-owned follow-up workload. Individually assigned tasks are excluded.
7. **Post-first-login placement request.** Newly provisioned staff receive a persisted placement onboarding state. A staff member cannot access placement before the required password change, can request an active branch team or propose a new team, and enters the workspace while awaiting review. An authorised manager approves or rejects the request. Approval creates an ordinary `member` affiliation; it does not grant or change system-role permissions. Manual manager-added membership is also blocked while the staff account still requires its first permanent password.
8. **Audited team handover.** Team deactivation is no longer a direct toggle. An authorised branch manager must choose an active destination team, record a reason and explicitly confirm membership closure. The Worker transfers active contact assignments, explicitly team-owned open/in-progress tasks and live event staffing assignments; ends active memberships while retaining history; writes audit records; and then deactivates the source team in the same D1 batch. Target readiness and the manager's branch-wide capabilities are checked before transfer. Scheduled assignments that cannot safely be transferred are rejected for separate resolution.
9. **Database deactivation guard.** A D1 trigger blocks direct team deactivation when active contact assignments, open team-owned tasks, live event assignments or active memberships remain. The contact-assignment exception is bound to the matching audited handover operation, not a general bypass.
10. **Rolling workload reporting.** The team detail view shows current active, overdue, in-progress and completed work, plus created and completed counts over rolling 7-day and 30-day windows. The aggregation is branch-scoped and counts only tasks with an explicit `team_id`; individual staff assignments are never inferred as team work. These counts describe assigned work and recent throughput, not staff-level performance or causal productivity.

## Operating model and invariants

- **Branch** identifies where the staff member serves.
- **System role** determines capabilities and scope.
- **Team membership** identifies ministry affiliation.
- **Work assignment** identifies the person or team accountable for a particular contact, follow-up task or event responsibility.
- A person may belong to multiple teams in the same branch; every membership has its own effective dates and revocation history.
- Team Leader membership requires an active `team_leader` role assignment in the same branch. Team membership alone does not grant Team Leader permissions.
- Team-scoped reads must be filtered in the Worker/D1 query; UI hiding is not an authorization boundary.
- Contact and follow-up work remains governed by the existing contact assignment, task assignment and follow-up capability checks. Team membership is not a substitute for assignment.
- A follow-up task explicitly assigned to an individual remains with that individual during team handover, even if the related contact's team assignment moves.
- Prayer and pastoral records remain separately protected; membership in a Prayer Team does not grant access to private prayer narratives.
- Removing a member revokes current team scope but preserves membership history and audit.
- Team deactivation cannot silently orphan active membership or operational assignments. The D1 guard remains authoritative even if a caller bypasses the UI.
- Newly provisioned staff have a mandatory first-login password setup. Neither the staff placement flow nor manager membership creation may bypass that gate.

## Existing integration points

Teams continue to connect to contact assignment, follow-up task targets, event staffing and team-bound Chat membership. This change does not replace the follow-up engine, change chat membership, or grant broader access through team membership.

## Remaining release gates

- Complete the authenticated local-D1 API acceptance for onboarding, permission boundaries, branch isolation and complete handover transfer; review and fix any failures before merge.
- Confirm frontend CI, Worker typecheck, full D1 migration/security suite and the latest branch-head test results.
- Review the PR diff and migration order against the base branch before merge.
- No production migration, deployment, live data mutation, secret change, binding change or Cloudflare resource change is part of this pull request.
