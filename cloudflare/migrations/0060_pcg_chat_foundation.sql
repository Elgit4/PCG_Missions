-- PCG Chat capability catalogue only. Chat records are stored in CHAT_DATA KV.
-- This migration deliberately creates no chat tables or D1 message storage.
CREATE TABLE pcg_chat_capability_v60_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO pcg_chat_capability_v60_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 59
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
  ) AND is_active = 1) = 6
THEN 1 ELSE 0 END;

INSERT INTO capability (id, code, description, sensitivity, is_active, created_at) VALUES
('chat.use', 'chat.use', 'Use staff chat in an active branch; every conversation operation also requires active KV membership.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.group.create', 'chat.group.create', 'Create staff group conversations within approved branch or team scope.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.group.manage', 'chat.group.manage', 'Manage group membership within approved scope and owner/admin policy.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.moderate', 'chat.moderate', 'Reserved for separately approved chat moderation; not granted by this migration.', 'highly_restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r JOIN capability c ON c.code='chat.use' AND c.is_active=1
WHERE r.code IN ('admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor')
  AND r.is_active=1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r JOIN capability c ON c.code IN ('chat.group.create','chat.group.manage') AND c.is_active=1
WHERE r.code IN ('admin_pastor','coordinator') AND r.is_active=1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'team', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r JOIN capability c ON c.code IN ('chat.group.create','chat.group.manage') AND c.is_active=1
WHERE r.code='team_leader' AND r.is_active=1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

UPDATE app_meta SET schema_version=60 WHERE id=1 AND schema_version=59;

DELETE FROM pcg_chat_capability_v60_guard;
INSERT INTO pcg_chat_capability_v60_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id=1)=60
  AND (SELECT COUNT(*) FROM role_capability rc
       JOIN role r ON r.id=rc.role_id JOIN capability c ON c.id=rc.capability_id
       WHERE c.code='chat.use' AND r.code IN (
         'admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor'
       ) AND rc.scope_mode='branch')=6
  AND EXISTS (SELECT 1 FROM role_capability rc JOIN role r ON r.id=rc.role_id
       JOIN capability c ON c.id=rc.capability_id
       WHERE r.code='team_leader' AND c.code='chat.group.create' AND rc.scope_mode='team')
  AND NOT EXISTS (SELECT 1 FROM role_capability rc JOIN capability c ON c.id=rc.capability_id
       WHERE c.code='chat.moderate')
  AND NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name IN (
    'chat_conversation','chat_member','chat_message','chat_message_receipt','chat_audit','chat_rate_limit'
  ))
THEN 1 ELSE 0 END;

DROP TABLE pcg_chat_capability_v60_guard;
