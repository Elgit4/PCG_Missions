-- Supervisory queue management and assigned execution are different powers.
-- Keep manual task creation with branch/team managers, and align contact details
-- and note access with the approved six-role staff policy.
CREATE TABLE staff_contact_scope_v59_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO staff_contact_scope_v59_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 58
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'contacts.contact_details.read' AND is_active = 1)
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'contact.note.create' AND is_active = 1)
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'contact.note.read.scoped' AND is_active = 1)
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'contacts.note.create' AND is_active = 1)
THEN 1 ELSE 0 END;

-- Follow-up Volunteers may work assigned tasks and record task interactions,
-- but do not receive general contact-note creation or note-history access.
DELETE FROM role_capability
WHERE role_id = (SELECT id FROM role WHERE code = 'follow_up_volunteer')
  AND capability_id IN (
    SELECT id FROM capability
    WHERE code IN ('contact.note.create','contact.note.read.scoped','contacts.note.create')
  );

-- Phone/email are required for the native phone follow-up actions, but remain
-- scoped to each role's actual contact responsibility. This is not private-field
-- access and does not grant branch-wide contact browsing to assigned roles.
INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id,
       CASE r.code
         WHEN 'coordinator' THEN 'branch'
         WHEN 'team_leader' THEN 'team'
         ELSE 'assigned'
       END,
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code = 'contacts.contact_details.read' AND c.is_active = 1
WHERE r.code IN ('coordinator','team_leader','field_worker','follow_up_volunteer')
  AND r.is_active = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

UPDATE app_meta SET schema_version = 59
WHERE id = 1 AND schema_version = 58;

DELETE FROM staff_contact_scope_v59_guard;
INSERT INTO staff_contact_scope_v59_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 59
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'admin_pastor' AND c.code = 'contacts.contact_details.read'
      AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'coordinator' AND c.code = 'contacts.contact_details.read'
      AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'team_leader' AND c.code = 'contacts.contact_details.read'
      AND rc.scope_mode = 'team'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'field_worker' AND c.code = 'contacts.contact_details.read'
      AND rc.scope_mode = 'assigned'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'follow_up_volunteer' AND c.code = 'contacts.contact_details.read'
      AND rc.scope_mode = 'assigned'
  )
  AND NOT EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'follow_up_volunteer'
      AND c.code IN ('contact.note.create','contact.note.read.scoped','contacts.note.create')
  )
THEN 1 ELSE 0 END;

DROP TABLE staff_contact_scope_v59_guard;
