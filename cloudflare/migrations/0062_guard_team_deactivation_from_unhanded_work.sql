-- Team deactivation must never orphan active ministry work.
-- Handover API must transfer/revoke all dependencies before is_active can be cleared.
CREATE TABLE team_deactivation_work_guard_v61 (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO team_deactivation_work_guard_v61 (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 61
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='event_team_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_management_audit')
THEN 1 ELSE 0 END;

CREATE TRIGGER team_deactivation_active_contact_assignments_guard
BEFORE UPDATE OF is_active ON team
WHEN OLD.is_active = 1 AND NEW.is_active = 0
BEGIN
  -- The Worker records the chosen destination before deactivation. Recheck
  -- that destination inside D1 so a concurrent deactivation of the target
  -- cannot strand transferred contacts, tasks, events or memberships.
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM team_management_audit handover
    WHERE handover.branch_id = OLD.branch_id
      AND handover.target_type = 'team'
      AND handover.target_id = OLD.id
      AND handover.action = 'team.handover_deactivated'
      AND handover.created_at = NEW.updated_at
      AND json_extract(handover.metadata, '$.source') = 'team_handover'
      AND NOT EXISTS (
        SELECT 1 FROM team destination_team
        WHERE destination_team.id = json_extract(handover.metadata, '$.target_team_id')
          AND destination_team.branch_id = OLD.branch_id
          AND destination_team.is_active = 1
      )
  ) THEN RAISE(ABORT,'TEAM_HANDOVER_TARGET_NOT_ACTIVE') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM contact_assignment assignment
    JOIN contact ON contact.id = assignment.contact_id AND contact.branch_id = assignment.branch_id
    WHERE assignment.team_id = OLD.id
      AND assignment.branch_id = OLD.branch_id
      AND contact.contact_status = 'active'
      AND (assignment.ends_at IS NULL OR assignment.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND NOT EXISTS (
        SELECT 1 FROM team_management_audit handover
        WHERE handover.branch_id = OLD.branch_id
          AND handover.target_type = 'team'
          AND handover.target_id = OLD.id
          AND handover.action = 'team.handover_deactivated'
          AND handover.created_at = NEW.updated_at
          AND json_extract(handover.metadata, '$.source') = 'team_handover'
          AND EXISTS (
            SELECT 1 FROM contact_assignment destination_assignment
            WHERE destination_assignment.contact_id = assignment.contact_id
              AND destination_assignment.branch_id = assignment.branch_id
              AND destination_assignment.team_id = json_extract(handover.metadata, '$.target_team_id')
              AND destination_assignment.starts_at = handover.created_at
              AND destination_assignment.ends_at IS NULL
          )
      )
  ) THEN RAISE(ABORT,'TEAM_HAS_ACTIVE_CONTACT_ASSIGNMENTS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM followup_task task
    WHERE task.team_id = OLD.id
      AND task.branch_id = OLD.branch_id
      AND task.status IN ('open','in_progress')
  ) THEN RAISE(ABORT,'TEAM_HAS_ACTIVE_FOLLOWUP_TASKS') END;

  SELECT CASE WHEN EXISTS (
    SELECT 1
    FROM event_team_assignment assignment
    JOIN event ON event.id = assignment.event_id AND event.branch_id = assignment.branch_id
    WHERE assignment.team_id = OLD.id
      AND assignment.branch_id = OLD.branch_id
      AND assignment.revoked_at IS NULL
      AND event.status <> 'cancelled'
      AND event.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (assignment.ends_at IS NULL OR assignment.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT,'TEAM_HAS_ACTIVE_EVENT_ASSIGNMENTS') END;
END;

UPDATE app_meta SET schema_version = 62
WHERE id = 1 AND schema_version = 61 AND environment IN ('production','non-production');

DELETE FROM team_deactivation_work_guard_v61;
INSERT INTO team_deactivation_work_guard_v61 (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 62
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='team_deactivation_active_contact_assignments_guard')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='team_deactivation_active_members_guard')
THEN 1 ELSE 0 END;
DROP TABLE team_deactivation_work_guard_v61;
