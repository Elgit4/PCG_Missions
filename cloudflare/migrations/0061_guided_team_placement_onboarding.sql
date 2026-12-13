-- Guided first-login team placement.
-- A newly provisioned staff member must first replace the temporary password;
-- only then may they request membership in an existing team or request a new team.
CREATE TABLE staff_team_placement_onboarding (
  id TEXT PRIMARY KEY,
  staff_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('required','requested','reviewing','approved','rejected')),
  requested_team_id TEXT REFERENCES team(id) ON DELETE RESTRICT,
  requested_team_name TEXT CHECK(requested_team_name IS NULL OR length(trim(requested_team_name)) BETWEEN 2 AND 160),
  request_reason TEXT CHECK(request_reason IS NULL OR length(trim(request_reason)) BETWEEN 10 AND 500),
  assigned_team_id TEXT REFERENCES team(id) ON DELETE RESTRICT,
  requested_at TEXT,
  reviewed_by TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT,
  reviewed_at TEXT,
  review_note TEXT CHECK(review_note IS NULL OR length(trim(review_note)) <= 500),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(staff_profile_id, branch_id),
  CHECK(requested_team_id IS NULL OR requested_team_name IS NULL),
  CHECK(
    (status = 'required' AND requested_at IS NULL AND assigned_team_id IS NULL)
    OR (status = 'requested' AND requested_at IS NOT NULL AND assigned_team_id IS NULL
        AND (requested_team_id IS NOT NULL OR requested_team_name IS NOT NULL))
    OR (status = 'reviewing' AND requested_at IS NOT NULL AND assigned_team_id IS NULL AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    OR (status = 'approved' AND requested_at IS NOT NULL AND assigned_team_id IS NOT NULL
        AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
    OR (status = 'rejected' AND requested_at IS NOT NULL AND assigned_team_id IS NULL
        AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);
CREATE INDEX staff_team_placement_pending_idx
  ON staff_team_placement_onboarding(branch_id, status, requested_at)
  WHERE status = 'requested';
CREATE INDEX staff_team_placement_staff_idx
  ON staff_team_placement_onboarding(staff_profile_id, branch_id, status);

CREATE TABLE staff_team_placement_audit (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES staff_team_placement_onboarding(id) ON DELETE RESTRICT,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK(action IN ('requested','approved','rejected')),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata) AND json_type(metadata) = 'object'),
  created_at TEXT NOT NULL
);
CREATE INDEX staff_team_placement_audit_request_idx
  ON staff_team_placement_audit(request_id, created_at);
CREATE TRIGGER staff_team_placement_audit_no_update
BEFORE UPDATE ON staff_team_placement_audit
BEGIN SELECT RAISE(ABORT,'TEAM_PLACEMENT_AUDIT_IMMUTABLE'); END;
CREATE TRIGGER staff_team_placement_audit_no_delete
BEFORE DELETE ON staff_team_placement_audit
BEGIN SELECT RAISE(ABORT,'TEAM_PLACEMENT_AUDIT_IMMUTABLE'); END;

UPDATE app_meta SET schema_version = 61
WHERE id = 1 AND schema_version = 60 AND environment IN ('production','non-production');
