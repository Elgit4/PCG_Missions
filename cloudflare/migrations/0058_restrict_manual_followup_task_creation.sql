-- Manual task creation is a supervisory queue-management privilege.
-- Field Workers and Follow-up Volunteers execute assigned work and may create
-- a linked next-action task only through an authorised contact follow-up report.
-- Admin/Pastor and Coordinator retain branch scope; Team Leader retains team scope.
CREATE TABLE followup_task_creation_scope_v58_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO followup_task_creation_scope_v58_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 57
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'followup.task.create' AND is_active = 1)
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'followup.create' AND is_active = 1)
THEN 1 ELSE 0 END;

-- Remove both the canonical Worker grant and the compatibility-alias grant.
-- Scope restrictions do not convert task execution roles into task creators.
DELETE FROM role_capability
WHERE role_id IN (
  SELECT id FROM role
  WHERE code IN ('field_worker','follow_up_volunteer','prayer_intercessor')
)
AND capability_id IN (
  SELECT id FROM capability
  WHERE code IN ('followup.task.create','followup.create')
);

UPDATE app_meta SET schema_version = 58
WHERE id = 1 AND schema_version = 57;

DELETE FROM followup_task_creation_scope_v58_guard;
INSERT INTO followup_task_creation_scope_v58_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 58
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'admin_pastor' AND c.code = 'followup.task.create'
      AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'coordinator' AND c.code = 'followup.task.create'
      AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'team_leader' AND c.code = 'followup.task.create'
      AND rc.scope_mode = 'team'
  )
  AND NOT EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code IN ('field_worker','follow_up_volunteer','prayer_intercessor')
      AND c.code IN ('followup.task.create','followup.create')
  )
THEN 1 ELSE 0 END;

DROP TABLE followup_task_creation_scope_v58_guard;
