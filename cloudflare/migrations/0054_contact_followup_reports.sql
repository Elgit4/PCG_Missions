-- Contact-level follow-up reports, recipient-scoped alerts and native Web Push delivery.
-- Refuse to modify any database that is not exactly at schema 53 or lacks
-- the six-role/notification foundation this migration extends.
CREATE TABLE contact_followup_reports_v54_guard (ok INTEGER NOT NULL CHECK (ok = 1));
INSERT INTO contact_followup_reports_v54_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 53
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_notification')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task')
THEN 1 ELSE 0 END;

-- Reports are append-only operational records attached to the explicit assignment
-- that was current when the report was submitted. This does not restore the retired
-- standalone Ministry Reports workspace.

CREATE TABLE contact_followup_report (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  contact_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL REFERENCES contact_assignment(id) ON DELETE RESTRICT,
  author_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  interaction_type TEXT NOT NULL
    CHECK (interaction_type IN ('call','visit','message','meeting','other')),
  outcome_code TEXT NOT NULL
    CHECK (outcome_code IN ('connected','no_answer','follow_up_required','visit_completed','not_interested','other')),
  report_body TEXT NOT NULL CHECK (length(trim(report_body)) BETWEEN 10 AND 4000),
  next_action_at TEXT,
  next_action_note TEXT CHECK (next_action_note IS NULL OR length(trim(next_action_note)) <= 500),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 240),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX contact_followup_report_contact_time_idx
  ON contact_followup_report(contact_id, branch_id, created_at DESC, id DESC);
CREATE INDEX contact_followup_report_author_time_idx
  ON contact_followup_report(author_user_id, branch_id, created_at DESC);
CREATE INDEX contact_followup_report_assignment_time_idx
  ON contact_followup_report(assignment_id, created_at DESC);

CREATE TRIGGER contact_followup_report_assignment_guard
BEFORE INSERT ON contact_followup_report
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM contact_assignment ca
    JOIN contact c ON c.id = ca.contact_id AND c.branch_id = ca.branch_id
    WHERE ca.id = NEW.assignment_id
      AND ca.contact_id = NEW.contact_id
      AND ca.branch_id = NEW.branch_id
      AND c.contact_status = 'active'
      AND ca.starts_at <= NEW.created_at
      AND (ca.ends_at IS NULL OR ca.ends_at > NEW.created_at)
      AND ca.reason <> 'Auto-assigned to the capturing staff member'
      AND NOT EXISTS (
        SELECT 1 FROM contact_assignment_audit caa
        WHERE caa.assignment_id = ca.id AND caa.action = 'assigned'
          AND caa.reason = 'Auto-assigned to the capturing staff member'
      )
  ) THEN RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_ASSIGNMENT_INVALID') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM staff_profile actor
    JOIN staff_role_assignment ra ON ra.staff_profile_id = actor.id
      AND ra.branch_id = NEW.branch_id
    JOIN role r ON r.id = ra.role_id AND r.is_active = 1
    JOIN role_capability rc ON rc.role_id = r.id
    JOIN capability cap ON cap.id = rc.capability_id
      AND cap.code = 'contacts.followup_report.create' AND cap.is_active = 1
    JOIN branch b ON b.id = ra.branch_id AND b.is_active = 1
    JOIN contact_assignment ca ON ca.id = NEW.assignment_id
      AND ca.contact_id = NEW.contact_id AND ca.branch_id = NEW.branch_id
    WHERE actor.auth_user_id = NEW.author_user_id
      AND actor.account_status = 'active' AND actor.deactivated_at IS NULL
      AND ra.revoked_at IS NULL AND ra.starts_at <= NEW.created_at
      AND (ra.ends_at IS NULL OR ra.ends_at > NEW.created_at)
      AND (
        (rc.scope_mode = 'branch')
        OR (rc.scope_mode = 'assigned' AND ca.assignee_user_id = actor.auth_user_id)
        OR (rc.scope_mode = 'team' AND EXISTS (
          SELECT 1
          FROM staff_team_membership leader
          JOIN team active_team ON active_team.id = leader.team_id
            AND active_team.branch_id = leader.branch_id AND active_team.is_active = 1
          WHERE leader.staff_profile_id = actor.id
            AND leader.branch_id = NEW.branch_id
            AND leader.membership_role = 'leader'
            AND leader.revoked_at IS NULL AND leader.starts_at <= NEW.created_at
            AND (leader.ends_at IS NULL OR leader.ends_at > NEW.created_at)
            AND (
              ca.team_id = leader.team_id
              OR EXISTS (
                SELECT 1
                FROM followup_task ft
                JOIN staff_profile task_assignee ON task_assignee.auth_user_id = ft.assignee_user_id
                  AND task_assignee.account_status = 'active'
                  AND task_assignee.deactivated_at IS NULL
                JOIN staff_team_membership member ON member.staff_profile_id = task_assignee.id
                  AND member.team_id = leader.team_id AND member.branch_id = ft.branch_id
                JOIN team member_team ON member_team.id = member.team_id
                  AND member_team.branch_id = member.branch_id AND member_team.is_active = 1
                WHERE ft.contact_id = NEW.contact_id AND ft.branch_id = NEW.branch_id
                  AND ft.status IN ('open','in_progress')
                  AND member.revoked_at IS NULL AND member.starts_at <= NEW.created_at
                  AND (member.ends_at IS NULL OR member.ends_at > NEW.created_at)
              )
            )
        ))
      )
  ) THEN RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_AUTHOR_NOT_AUTHORIZED') END;
END;

CREATE TRIGGER contact_followup_report_no_update
BEFORE UPDATE ON contact_followup_report
BEGIN SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_APPEND_ONLY'); END;
CREATE TRIGGER contact_followup_report_no_delete
BEFORE DELETE ON contact_followup_report
BEGIN SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_APPEND_ONLY'); END;

-- Add a dedicated notification category and typed target without dropping inbox history.
DROP INDEX IF EXISTS staff_notification_recipient_unread_idx;
DROP INDEX IF EXISTS staff_notification_branch_created_idx;
ALTER TABLE staff_notification RENAME TO staff_notification_schema53;

CREATE TABLE staff_notification (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  recipient_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN (
    'followup_assigned','event_assigned','report_reviewed','contact_report_submitted','system'
  )),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 160),
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 500),
  target_type TEXT CHECK (target_type IS NULL OR target_type IN (
    'followup_task','event','ministry_report','contact_followup_report'
  )),
  target_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 240),
  created_at TEXT NOT NULL,
  read_at TEXT,
  CHECK (
    (target_type IS NULL AND target_id IS NULL)
    OR (target_type IS NOT NULL AND target_id IS NOT NULL)
  )
);

INSERT INTO staff_notification (
  id, branch_id, recipient_user_id, category, title, body,
  target_type, target_id, idempotency_key, created_at, read_at
)
SELECT
  id, branch_id, recipient_user_id, category, title, body,
  target_type, target_id, idempotency_key, created_at, read_at
FROM staff_notification_schema53;

DROP TABLE staff_notification_schema53;

CREATE INDEX staff_notification_recipient_unread_idx
  ON staff_notification(recipient_user_id, branch_id, read_at, created_at DESC);
CREATE INDEX staff_notification_branch_created_idx
  ON staff_notification(branch_id, created_at DESC);
CREATE INDEX staff_notification_target_idx
  ON staff_notification(target_type, target_id, created_at DESC)
  WHERE target_type IS NOT NULL;

INSERT INTO capability (id, code, description, sensitivity, is_active, created_at)
VALUES (
  'cap-contact-followup-report-create',
  'contacts.followup_report.create',
  'Submit an append-only operational follow-up report for a currently assigned contact.',
  'ordinary',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
)
ON CONFLICT(code) DO UPDATE SET
  description=excluded.description, sensitivity=excluded.sensitivity, is_active=1;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, grants.scope_mode, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM (
  SELECT 'admin_pastor' AS role_code, 'branch' AS scope_mode
  UNION ALL SELECT 'coordinator', 'branch'
  UNION ALL SELECT 'team_leader', 'team'
  UNION ALL SELECT 'field_worker', 'assigned'
  UNION ALL SELECT 'follow_up_volunteer', 'assigned'
) grants
JOIN role r ON r.code = grants.role_code AND r.is_active = 1
JOIN capability c ON c.code = 'contacts.followup_report.create' AND c.is_active = 1
WHERE 1 = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

UPDATE app_meta SET schema_version = 54 WHERE id = 1 AND schema_version = 53;

DELETE FROM contact_followup_reports_v54_guard;
INSERT INTO contact_followup_reports_v54_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 54
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_followup_report')
  AND EXISTS (SELECT 1 FROM capability WHERE code='contacts.followup_report.create' AND is_active=1)
  AND EXISTS (SELECT 1 FROM staff_notification
              WHERE category IN ('followup_assigned','event_assigned','report_reviewed','contact_report_submitted','system') LIMIT 1)
THEN 1 ELSE 0 END;
DROP TABLE contact_followup_reports_v54_guard;
