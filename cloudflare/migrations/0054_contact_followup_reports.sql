-- Assigned-contact follow-up reports.
-- Immutable operational updates attached to one canonical contact. Only the
-- current individual assignee or a current member of the assigned team may
-- submit. Prayer/pastoral-care narratives and private credentials do not
-- belong in this ordinary contact workflow.

CREATE TABLE contact_followup_report (
  id TEXT PRIMARY KEY,
  contact_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  author_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  interaction_type TEXT NOT NULL
    CHECK (interaction_type IN ('call','visit','message','meeting','other')),
  outcome_code TEXT NOT NULL
    CHECK (outcome_code IN (
      'connected','no_answer','follow_up_required',
      'visit_completed','not_interested','other'
    )),
  report_body TEXT NOT NULL
    CHECK (length(trim(report_body)) BETWEEN 20 AND 4000),
  next_action TEXT
    CHECK (next_action IS NULL OR length(trim(next_action)) <= 500),
  next_action_at TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id)
    REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);

CREATE INDEX contact_followup_report_contact_time_idx
  ON contact_followup_report(contact_id, branch_id, created_at DESC, id DESC);
CREATE INDEX contact_followup_report_author_time_idx
  ON contact_followup_report(author_user_id, branch_id, created_at DESC);

-- The Worker checks capability and assignment before submission. This trigger
-- independently rechecks current contact assignment at the D1 write boundary
-- so a concurrent handoff cannot leave a report authored by the old owner.
CREATE TRIGGER contact_followup_report_authorize_insert
BEFORE INSERT ON contact_followup_report
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM contact c
    JOIN staff_profile author ON author.auth_user_id = NEW.author_user_id
    WHERE c.id = NEW.contact_id
      AND c.branch_id = NEW.branch_id
      AND c.contact_status <> 'merged'
      AND author.account_status = 'active'
      AND author.deactivated_at IS NULL
      AND (
        EXISTS (
          SELECT 1
          FROM contact_assignment ca
          WHERE ca.contact_id = c.id
            AND ca.branch_id = c.branch_id
            AND ca.assignee_user_id = author.auth_user_id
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
        )
        OR EXISTS (
          SELECT 1
          FROM contact_assignment ca
          JOIN team assigned_team
            ON assigned_team.id = ca.team_id
           AND assigned_team.branch_id = ca.branch_id
           AND assigned_team.is_active = 1
          JOIN staff_team_membership membership
            ON membership.team_id = ca.team_id
           AND membership.branch_id = ca.branch_id
           AND membership.staff_profile_id = author.id
            AND membership.membership_role = 'leader'
          WHERE ca.contact_id = c.id
            AND ca.branch_id = c.branch_id
            AND ca.team_id IS NOT NULL
            AND ca.starts_at <= NEW.created_at
            AND (ca.ends_at IS NULL OR ca.ends_at > NEW.created_at)
            AND membership.revoked_at IS NULL
            AND membership.starts_at <= NEW.created_at
            AND (membership.ends_at IS NULL OR membership.ends_at > NEW.created_at)
            AND ca.reason <> 'Auto-assigned to the capturing staff member'
            AND NOT EXISTS (
              SELECT 1
              FROM contact_assignment_audit caa
              WHERE caa.assignment_id = ca.id
                AND caa.action = 'assigned'
                AND caa.reason = 'Auto-assigned to the capturing staff member'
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

UPDATE app_meta SET schema_version=54
WHERE id=1 AND schema_version=53;
