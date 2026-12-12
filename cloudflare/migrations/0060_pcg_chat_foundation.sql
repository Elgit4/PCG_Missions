-- PCG Chat Phase 1: persistent conversation and membership foundation.
-- Additive and forward-only. No existing ministry records are modified.
-- Worker handlers must still enforce session, capability, branch and membership
-- predicates on every operation; database constraints are defence in depth.

CREATE TABLE chat_phase1_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO chat_phase1_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 59
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production', 'non-production')
  AND (SELECT COUNT(*) FROM role WHERE code IN (
    'admin_pastor', 'coordinator', 'team_leader',
    'field_worker', 'follow_up_volunteer', 'prayer_intercessor'
  ) AND is_active = 1) = 6
THEN 1 ELSE 0 END;

INSERT INTO capability (id, code, description, sensitivity, is_active, created_at) VALUES
('chat.use', 'chat.use', 'Use staff chat in an active branch; every conversation operation also requires active membership.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.group.create', 'chat.group.create', 'Create staff group conversations within the actor approved branch or team scope.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.group.manage', 'chat.group.manage', 'Manage group metadata and membership within authorized scope; conversation owner/admin checks also apply.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
('chat.moderate', 'chat.moderate', 'Reserved capability for explicitly approved chat moderation; not granted by this baseline.', 'highly_restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'));

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code = 'chat.use' AND c.is_active = 1
WHERE r.code IN (
  'admin_pastor', 'coordinator', 'team_leader',
  'field_worker', 'follow_up_volunteer', 'prayer_intercessor'
) AND r.is_active = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code IN ('chat.group.create', 'chat.group.manage') AND c.is_active = 1
WHERE r.code IN ('admin_pastor', 'coordinator') AND r.is_active = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

INSERT INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'team', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r
JOIN capability c ON c.code IN ('chat.group.create', 'chat.group.manage') AND c.is_active = 1
WHERE r.code = 'team_leader' AND r.is_active = 1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

CREATE TABLE chat_conversation (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  team_id TEXT,
  conversation_type TEXT NOT NULL CHECK (conversation_type IN ('direct', 'group')),
  title TEXT,
  description TEXT,
  history_policy TEXT NOT NULL DEFAULT 'from_joined_at'
    CHECK (history_policy IN ('from_joined_at', 'all_history')),
  direct_pair_key TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_message_at TEXT,
  UNIQUE (id, branch_id),
  FOREIGN KEY (team_id, branch_id)
    REFERENCES team(id, branch_id) ON DELETE RESTRICT,
  CHECK (
    (conversation_type = 'direct' AND direct_pair_key IS NOT NULL AND title IS NULL AND description IS NULL AND team_id IS NULL)
    OR
    (conversation_type = 'group' AND direct_pair_key IS NULL AND title IS NOT NULL
      AND length(trim(title)) BETWEEN 2 AND 100
      AND (description IS NULL OR length(description) <= 500))
  )
);

CREATE UNIQUE INDEX chat_direct_pair_unique
  ON chat_conversation(branch_id, direct_pair_key)
  WHERE conversation_type = 'direct' AND status = 'active';
CREATE INDEX chat_conversation_branch_recent_idx
  ON chat_conversation(branch_id, last_message_at DESC, created_at DESC);

CREATE TABLE chat_member (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  staff_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  member_role TEXT NOT NULL DEFAULT 'member'
    CHECK (member_role IN ('owner', 'admin', 'member')),
  joined_at TEXT NOT NULL,
  left_at TEXT,
  added_by TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  CHECK (left_at IS NULL OR left_at >= joined_at),
  UNIQUE (id, conversation_id, branch_id),
  FOREIGN KEY (conversation_id, branch_id)
    REFERENCES chat_conversation(id, branch_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX chat_member_active_unique
  ON chat_member(conversation_id, staff_profile_id)
  WHERE left_at IS NULL;
CREATE UNIQUE INDEX chat_member_single_active_owner
  ON chat_member(conversation_id)
  WHERE member_role = 'owner' AND left_at IS NULL;
CREATE INDEX chat_member_staff_active_idx
  ON chat_member(staff_profile_id, branch_id, left_at, conversation_id);

CREATE TRIGGER chat_member_requires_active_staff
BEFORE INSERT ON chat_member
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM staff_profile sp
    JOIN staff_role_assignment sra ON sra.staff_profile_id = sp.id
    JOIN role r ON r.id = sra.role_id AND r.is_active = 1
    JOIN role_capability rc ON rc.role_id = r.id
    JOIN capability c ON c.id = rc.capability_id AND c.code = 'chat.use' AND c.is_active = 1
    JOIN branch b ON b.id = sra.branch_id AND b.is_active = 1
    WHERE sp.id = NEW.staff_profile_id
      AND sp.account_status = 'active'
      AND sra.branch_id = NEW.branch_id
      AND sra.revoked_at IS NULL
      AND sra.starts_at <= NEW.joined_at
      AND (sra.ends_at IS NULL OR sra.ends_at > NEW.joined_at)
  ) THEN RAISE(ABORT, 'CHAT_MEMBER_NOT_ACTIVE_IN_BRANCH') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM chat_conversation cc
    WHERE cc.id = NEW.conversation_id
      AND cc.branch_id = NEW.branch_id
      AND cc.team_id IS NOT NULL
  ) AND NOT EXISTS (
    SELECT 1
    FROM chat_conversation cc
    JOIN staff_team_membership tm ON tm.team_id = cc.team_id
      AND tm.branch_id = cc.branch_id
    JOIN team t ON t.id = tm.team_id AND t.branch_id = tm.branch_id AND t.is_active = 1
    WHERE cc.id = NEW.conversation_id
      AND cc.branch_id = NEW.branch_id
      AND tm.staff_profile_id = NEW.staff_profile_id
      AND tm.revoked_at IS NULL
      AND tm.starts_at <= NEW.joined_at
      AND (tm.ends_at IS NULL OR tm.ends_at > NEW.joined_at)
  ) THEN RAISE(ABORT, 'CHAT_MEMBER_NOT_ACTIVE_IN_CONVERSATION_TEAM') END;
END;

CREATE TABLE chat_message (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  sender_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  client_request_id TEXT NOT NULL CHECK (length(client_request_id) BETWEEN 16 AND 128),
  message_type TEXT NOT NULL DEFAULT 'text' CHECK (message_type = 'text'),
  body TEXT NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 4000),
  reply_to_message_id TEXT,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT,
  deleted_by TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT,
  UNIQUE (id, conversation_id, branch_id),
  UNIQUE (conversation_id, sender_profile_id, client_request_id),
  FOREIGN KEY (conversation_id, branch_id)
    REFERENCES chat_conversation(id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (reply_to_message_id, conversation_id, branch_id)
    REFERENCES chat_message(id, conversation_id, branch_id) ON DELETE RESTRICT,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL) OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL)),
  CHECK (edited_at IS NULL OR edited_at >= created_at),
  CHECK (deleted_at IS NULL OR deleted_at >= created_at)
);
CREATE INDEX chat_message_history_idx
  ON chat_message(conversation_id, branch_id, created_at DESC, id DESC);
CREATE INDEX chat_message_sender_idx
  ON chat_message(sender_profile_id, created_at DESC);

CREATE TRIGGER chat_message_sender_must_be_active_member
BEFORE INSERT ON chat_message
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM chat_member cm
    JOIN staff_profile sp ON sp.id = cm.staff_profile_id AND sp.account_status = 'active'
    WHERE cm.conversation_id = NEW.conversation_id
      AND cm.branch_id = NEW.branch_id
      AND cm.staff_profile_id = NEW.sender_profile_id
      AND cm.left_at IS NULL
      AND cm.joined_at <= NEW.created_at
  ) THEN RAISE(ABORT, 'CHAT_SENDER_NOT_ACTIVE_MEMBER') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM chat_conversation cc
    WHERE cc.id = NEW.conversation_id
      AND cc.branch_id = NEW.branch_id
      AND cc.status = 'active'
  ) THEN RAISE(ABORT, 'CHAT_CONVERSATION_NOT_ACTIVE') END;
END;

CREATE TABLE chat_message_receipt (
  message_id TEXT NOT NULL,
  chat_member_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  branch_id TEXT NOT NULL,
  delivered_at TEXT,
  read_at TEXT,
  PRIMARY KEY (message_id, chat_member_id),
  FOREIGN KEY (message_id, conversation_id, branch_id)
    REFERENCES chat_message(id, conversation_id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (chat_member_id, conversation_id, branch_id)
    REFERENCES chat_member(id, conversation_id, branch_id) ON DELETE RESTRICT,
  CHECK (read_at IS NULL OR delivered_at IS NOT NULL),
  CHECK (read_at IS NULL OR read_at >= delivered_at)
);
CREATE INDEX chat_receipt_member_unread_idx
  ON chat_message_receipt(chat_member_id, read_at, delivered_at);

CREATE TRIGGER chat_receipt_requires_active_member
BEFORE INSERT ON chat_message_receipt
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM chat_member cm
    JOIN chat_message msg ON msg.id = NEW.message_id
      AND msg.conversation_id = NEW.conversation_id
      AND msg.branch_id = NEW.branch_id
    WHERE cm.id = NEW.chat_member_id
      AND cm.conversation_id = NEW.conversation_id
      AND cm.branch_id = NEW.branch_id
      AND cm.left_at IS NULL
      AND msg.created_at >= cm.joined_at
  ) THEN RAISE(ABORT, 'CHAT_RECEIPT_MEMBER_NOT_ACTIVE') END;
END;

CREATE TABLE chat_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  conversation_id TEXT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  target_profile_id TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN (
    'conversation_created', 'member_added', 'member_removed',
    'group_updated', 'history_policy_changed', 'message_moderated'
  )),
  reason TEXT,
  metadata TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(metadata) AND json_type(metadata) = 'object'),
  created_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id, branch_id)
    REFERENCES chat_conversation(id, branch_id) ON DELETE RESTRICT,
  CHECK (reason IS NULL OR length(trim(reason)) BETWEEN 10 AND 500)
);
CREATE INDEX chat_audit_branch_created_idx
  ON chat_audit(branch_id, created_at DESC);
CREATE INDEX chat_audit_conversation_created_idx
  ON chat_audit(conversation_id, created_at DESC);

CREATE TRIGGER chat_audit_no_update
BEFORE UPDATE ON chat_audit
BEGIN
  SELECT RAISE(ABORT, 'CHAT_AUDIT_APPEND_ONLY');
END;
CREATE TRIGGER chat_audit_no_delete
BEFORE DELETE ON chat_audit
BEGIN
  SELECT RAISE(ABORT, 'CHAT_AUDIT_APPEND_ONLY');
END;

-- Fixed-window throttling buckets. These contain no message content or PII.
CREATE TABLE chat_rate_limit (
  bucket_key TEXT PRIMARY KEY,
  window_started_at INTEGER NOT NULL,
  hit_count INTEGER NOT NULL CHECK (hit_count >= 1),
  expires_at INTEGER NOT NULL
);
CREATE INDEX chat_rate_limit_expiry_idx ON chat_rate_limit(expires_at);

UPDATE app_meta SET schema_version = 60
WHERE id = 1 AND schema_version = 59;

DELETE FROM chat_phase1_guard;
INSERT INTO chat_phase1_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 60
  AND (SELECT COUNT(*) FROM chat_conversation) = 0
  AND (SELECT COUNT(*) FROM chat_member) = 0
  AND (SELECT COUNT(*) FROM chat_message) = 0
  AND (SELECT COUNT(*) FROM chat_audit) = 0
  AND (SELECT COUNT(*) FROM role_capability rc
       JOIN role r ON r.id = rc.role_id
       JOIN capability c ON c.id = rc.capability_id
       WHERE c.code = 'chat.use'
         AND r.code IN ('admin_pastor','coordinator','team_leader','field_worker','follow_up_volunteer','prayer_intercessor')
         AND rc.scope_mode = 'branch') = 6
  AND NOT EXISTS (
    SELECT 1 FROM role_capability rc
    JOIN role r ON r.id = rc.role_id
    JOIN capability c ON c.id = rc.capability_id
    WHERE c.code = 'chat.moderate'
  )
THEN 1 ELSE 0 END;

DROP TABLE chat_phase1_guard;
