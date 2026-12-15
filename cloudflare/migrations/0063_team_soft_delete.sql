-- Soft-delete teams without breaking retained memberships, assignments or audit history.
-- The visible Teams directory excludes deleted teams; the historical records remain FK-safe.
CREATE TABLE team_soft_delete_guard_v62 (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO team_soft_delete_guard_v62 (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 62
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_management_audit')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='staff_team_membership')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='event_team_assignment')
THEN 1 ELSE 0 END;

ALTER TABLE team ADD COLUMN deleted_at TEXT;
ALTER TABLE team ADD COLUMN deleted_by_profile_id TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT;

CREATE INDEX team_active_directory_idx
  ON team(branch_id, name)
  WHERE deleted_at IS NULL AND is_active = 1;

CREATE TRIGGER team_soft_delete_guard
BEFORE UPDATE OF deleted_at ON team
WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.is_active <> 0 OR NEW.deleted_by_profile_id IS NULL
    THEN RAISE(ABORT,'TEAM_DELETE_METADATA_REQUIRED') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM staff_team_membership membership
    WHERE membership.team_id = OLD.id
      AND membership.branch_id = OLD.branch_id
      AND membership.revoked_at IS NULL
      AND (membership.ends_at IS NULL OR membership.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT,'TEAM_DELETE_HAS_ACTIVE_MEMBERS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM contact_assignment assignment
    JOIN contact ON contact.id = assignment.contact_id AND contact.branch_id = assignment.branch_id
    WHERE assignment.team_id = OLD.id
      AND assignment.branch_id = OLD.branch_id
      AND contact.contact_status = 'active'
      AND (assignment.ends_at IS NULL OR assignment.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT,'TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM followup_task task
    WHERE task.team_id = OLD.id
      AND task.branch_id = OLD.branch_id
      AND task.status IN ('open','in_progress')
  ) THEN RAISE(ABORT,'TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM event_team_assignment assignment
    JOIN event ON event.id = assignment.event_id AND event.branch_id = assignment.branch_id
    WHERE assignment.team_id = OLD.id
      AND assignment.branch_id = OLD.branch_id
      AND assignment.revoked_at IS NULL
      AND event.status NOT IN ('cancelled','completed')
      AND event.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (assignment.ends_at IS NULL OR assignment.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT,'TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS') END;
END;

CREATE TRIGGER team_deleted_record_immutable
BEFORE UPDATE ON team
WHEN OLD.deleted_at IS NOT NULL
  AND (
    NEW.deleted_at IS NOT OLD.deleted_at
    OR NEW.deleted_by_profile_id IS NOT OLD.deleted_by_profile_id
    OR NEW.is_active <> 0
    OR NEW.name IS NOT OLD.name
    OR NEW.description IS NOT OLD.description
    OR NEW.branch_id IS NOT OLD.branch_id
  )
BEGIN
  SELECT RAISE(ABORT,'TEAM_DELETED_RECORD_IMMUTABLE');
END;

UPDATE app_meta SET schema_version = 63
WHERE id = 1 AND schema_version = 62 AND environment IN ('production','non-production');

DELETE FROM team_soft_delete_guard_v62;
INSERT INTO team_soft_delete_guard_v62 (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 63
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='team_soft_delete_guard')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='team_deleted_record_immutable')
THEN 1 ELSE 0 END;
DROP TABLE team_soft_delete_guard_v62;
