-- Arkesel sandbox-only test messaging foundation.
-- No live-send capability is created or granted by this migration.

INSERT INTO capability (id, code, description, sensitivity, is_active, created_at)
VALUES (
  'sms-sandbox-test',
  'sms.sandbox.test',
  'Submit one explicitly entered message through the Arkesel sandbox only.',
  'restricted',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
)
ON CONFLICT(code) DO UPDATE SET
  description=excluded.description,
  sensitivity=excluded.sensitivity,
  is_active=1;

-- Only Admin/Pastor and Coordinator may run a single-message sandbox test.
INSERT INTO role_capability(role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r CROSS JOIN capability c
WHERE r.code IN ('admin_pastor','coordinator')
  AND c.code='sms.sandbox.test'
  AND r.is_active=1 AND c.is_active=1
  AND EXISTS (SELECT 1 FROM app_meta WHERE id=1 AND environment='non-production')
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

CREATE TABLE sms_sandbox_test_rate_limit (
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  window_started_at TEXT NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count BETWEEN 1 AND 5),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (branch_id, actor_profile_id)
);

CREATE TABLE sms_sandbox_test_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'send_requested','send_accepted','send_rejected','send_error','rate_limited'
  )),
  recipient_masked TEXT NOT NULL CHECK (length(recipient_masked) BETWEEN 8 AND 24),
  sender_id TEXT NOT NULL CHECK (length(sender_id) BETWEEN 1 AND 11),
  message_characters INTEGER NOT NULL CHECK (message_characters BETWEEN 1 AND 320),
  provider_message_id TEXT CHECK (provider_message_id IS NULL OR length(provider_message_id) <= 128),
  provider_http_status INTEGER CHECK (provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
  detail_code TEXT CHECK (detail_code IS NULL OR length(detail_code) <= 80),
  created_at TEXT NOT NULL
);

CREATE INDEX sms_sandbox_test_audit_branch_time_idx
  ON sms_sandbox_test_audit(branch_id, created_at DESC);
CREATE INDEX sms_sandbox_test_audit_actor_time_idx
  ON sms_sandbox_test_audit(actor_profile_id, created_at DESC);

CREATE TRIGGER sms_sandbox_test_audit_no_update
BEFORE UPDATE ON sms_sandbox_test_audit
BEGIN
  SELECT RAISE(ABORT, 'SMS_SANDBOX_AUDIT_APPEND_ONLY');
END;

CREATE TRIGGER sms_sandbox_test_audit_no_delete
BEFORE DELETE ON sms_sandbox_test_audit
BEGIN
  SELECT RAISE(ABORT, 'SMS_SANDBOX_AUDIT_APPEND_ONLY');
END;

UPDATE app_meta SET schema_version=50 WHERE id=1;
