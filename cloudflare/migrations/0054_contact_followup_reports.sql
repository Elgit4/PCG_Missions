-- Assigned-contact follow-up reports.
-- Reports are immutable operational updates on contacts currently assigned to
-- the author individually or to a team the author actively leads. Report text
-- must never contain prayer/pastoral-care narratives or private credentials.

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

-- The report endpoints have their own grants so ordinary note/interaction
-- permissions do not implicitly grant report access.
INSERT INTO capability (id, code, description, sensitivity, is_active, created_at)
VALUES
  ('cap-contact-followup-report-create','contacts.followup_report.create',
   'Write follow-up reports for contacts within the current assignment scope.','restricted',1,strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('cap-contact-followup-report-read','contacts.followup_report.read',
   'Read follow-up reports for contacts within the current assignment scope.','restricted',1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(code) DO UPDATE SET
  description=excluded.description,
  sensitivity=excluded.sensitivity,
  is_active=1;

-- Preserve the established six-role model: Prayer Intercessors do not receive
-- ordinary contact/report access. Branch oversight sees branch reports;
-- Team Leaders see reports for their team scope; Field Workers and Follow-up
-- Volunteers see only their directly assigned contacts.
INSERT OR IGNORE INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id,
  CASE r.code
    WHEN 'admin_pastor' THEN 'branch'
    WHEN 'coordinator' THEN 'branch'
    WHEN 'team_leader' THEN 'team'
    ELSE 'assigned'
  END,
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code IN (
  'contacts.followup_report.create',
  'contacts.followup_report.read'
)
WHERE r.code IN (
  'admin_pastor','coordinator','team_leader',
  'field_worker','follow_up_volunteer'
);

UPDATE app_meta SET schema_version=54
WHERE id=1 AND schema_version=53;
