-- Contact-level follow-up reports, recipient-scoped alerts and native Web Push.
-- Apply only to the verified schema-53 Cloudflare D1 baseline.
CREATE TABLE contact_followup_reports_v54_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO contact_followup_reports_v54_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 53
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_notification')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment_audit')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_push_subscription')
THEN 1 ELSE 0 END;

-- Each report is permanently linked to the exact assignment that was active
-- when it was written. An idempotency key prevents duplicate reports after a
-- timeout, an interrupted connection or a client retry.
CREATE TABLE contact_followup_report (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  contact_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL REFERENCES contact_assignment(id) ON DELETE RESTRICT,
  author_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  interaction_type TEXT NOT NULL
    CHECK (interaction_type IN ('call','visit','message','meeting','other')),
  outcome_code TEXT NOT NULL
    CHECK (outcome_code IN (
      'connected','no_answer','follow_up_required',
      'visit_completed','not_interested','other'
    )),
  report_body TEXT NOT NULL CHECK (length(trim(report_body)) BETWEEN 20 AND 4000),
  next_action TEXT CHECK (next_action IS NULL OR length(trim(next_action)) <= 500),
  next_action_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
    CHECK (length(idempotency_key) BETWEEN 8 AND 240),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id)
    REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);

CREATE INDEX contact_followup_report_contact_time_idx
  ON contact_followup_report(contact_id, branch_id, created_at DESC, id DESC);
CREATE INDEX contact_followup_report_author_time_idx
  ON contact_followup_report(author_user_id, branch_id, created_at DESC);
CREATE INDEX contact_followup_report_assignment_time_idx
  ON contact_followup_report(assignment_id, created_at DESC);

-- Recheck both the immutable assignment reference and the author's active
-- permission inside D1. This closes the race where a contact is reassigned
-- after the Worker's initial authorization check.
CREATE TRIGGER contact_followup_report_authorize_insert
BEFORE INSERT ON contact_followup_report
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM contact_assignment ca
    JOIN contact c ON c.id = ca.contact_id AND c.branch_id = ca.branch_id
    WHERE ca.id = NEW.assignment_id
      AND ca.contact_id = NEW.contact_id
      AND ca.branch_id = NEW.branch_id
      AND c.contact_status <> 'merged'
      AND ca.starts_at <= NEW.created_at
      AND (ca.ends_at IS NULL OR ca.ends_at > NEW.created_at)
      AND ca.reason <> 'Auto-assigned to the capturing staff member'
      AND NOT EXISTS (
        SELECT 1
        FROM contact_assignment_audit caa
        WHERE caa.assignment_id = ca.id
          AND caa.action = 'assigned'
          AND caa.reason = 'Auto-assigned to the capturing staff member'
      )
      AND EXISTS (
        SELECT 1
        FROM staff_profile actor
        JOIN staff_role_assignment ra
          ON ra.staff_profile_id = actor.id AND ra.branch_id = NEW.branch_id
        JOIN role active_role
          ON active_role.id = ra.role_id AND active_role.is_active = 1
        JOIN role_capability rc ON rc.role_id = active_role.id
        JOIN capability cap
          ON cap.id = rc.capability_id
         AND cap.code = 'contacts.interaction.create'
         AND cap.is_active = 1
        JOIN branch active_branch
          ON active_branch.id = ra.branch_id AND active_branch.is_active = 1
        WHERE actor.auth_user_id = NEW.author_user_id
          AND actor.account_status = 'active'
          AND actor.deactivated_at IS NULL
          AND ra.revoked_at IS NULL
          AND ra.starts_at <= NEW.created_at
          AND (ra.ends_at IS NULL OR ra.ends_at > NEW.created_at)
          AND (
            (rc.scope_mode = 'branch' AND ca.assignee_user_id = actor.auth_user_id)
            OR (rc.scope_mode = 'assigned' AND ca.assignee_user_id = actor.auth_user_id)
            OR (rc.scope_mode = 'team'
              AND active_role.code = 'team_leader'
              AND ca.team_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM staff_team_membership leader
                JOIN team active_team
                  ON active_team.id = leader.team_id
                 AND active_team.branch_id = leader.branch_id
                 AND active_team.is_active = 1
                WHERE leader.staff_profile_id = actor.id
                  AND leader.team_id = ca.team_id
                  AND leader.branch_id = NEW.branch_id
                  AND leader.membership_role = 'leader'
                  AND leader.revoked_at IS NULL
                  AND leader.starts_at <= NEW.created_at
                  AND (leader.ends_at IS NULL OR leader.ends_at > NEW.created_at)
              )
            )
          )
      )
  ) THEN RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_NOT_AUTHORIZED') END;
END;

CREATE TRIGGER contact_followup_report_no_update
BEFORE UPDATE ON contact_followup_report
BEGIN
  SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_IMMUTABLE');
END;
CREATE TRIGGER contact_followup_report_no_delete
BEFORE DELETE ON contact_followup_report
BEGIN
  SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_IMMUTABLE');
END;

-- Extend the existing private inbox with a typed contact-report target while
-- preserving every historical notification and read receipt.
DROP INDEX IF EXISTS staff_notification_recipient_unread_idx;
DROP INDEX IF EXISTS staff_notification_branch_created_idx;
ALTER TABLE staff_notification RENAME TO staff_notification_schema53;

CREATE TABLE staff_notification (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  recipient_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  category TEXT NOT NULL CHECK (category IN (
    'followup_assigned','event_assigned','report_reviewed',
    'contact_report_submitted','system'
  )),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 160),
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 500),
  target_type TEXT CHECK (target_type IS NULL OR target_type IN (
    'followup_task','event','ministry_report','contact','contact_followup_report'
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

UPDATE app_meta SET schema_version = 54
WHERE id = 1 AND schema_version = 53;

DELETE FROM contact_followup_reports_v54_guard;
INSERT INTO contact_followup_reports_v54_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 54
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_followup_report')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_notification'
    AND sql LIKE '%contact_report_submitted%')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='index' AND name='staff_notification_target_idx')
THEN 1 ELSE 0 END;
DROP TABLE contact_followup_reports_v54_guard;
