-- Allow the roles that already capture contacts to record visitor phone/email
-- without granting those roles broader identity-read or identity-update access.
CREATE TABLE contact_identity_capture_v64_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO contact_identity_capture_v64_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 63
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
  AND EXISTS (SELECT 1 FROM capability WHERE code = 'contact.identity.capture' AND is_active = 1)
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'admin_pastor' AND c.code = 'contact.identity.capture'
      AND rc.scope_mode = 'branch'
  )
THEN 1 ELSE 0 END;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id,
       CASE r.code
         WHEN 'coordinator' THEN 'branch'
         WHEN 'team_leader' THEN 'team'
         ELSE 'assigned'
       END,
       strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code = 'contact.identity.capture' AND c.is_active = 1
WHERE r.code IN ('coordinator','team_leader','field_worker')
  AND r.is_active = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

UPDATE app_meta SET schema_version = 64
WHERE id = 1 AND schema_version = 63
  AND environment IN ('production','non-production');

DELETE FROM contact_identity_capture_v64_guard;
INSERT INTO contact_identity_capture_v64_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 64
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'admin_pastor' AND c.code = 'contact.identity.capture' AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'coordinator' AND c.code = 'contact.identity.capture' AND rc.scope_mode = 'branch'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'team_leader' AND c.code = 'contact.identity.capture' AND rc.scope_mode = 'team'
  )
  AND EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'field_worker' AND c.code = 'contact.identity.capture' AND rc.scope_mode = 'assigned'
  )
  AND NOT EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code IN ('follow_up_volunteer','prayer_intercessor')
      AND c.code = 'contact.identity.capture'
  )
THEN 1 ELSE 0 END;

DROP TABLE contact_identity_capture_v64_guard;
