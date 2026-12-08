-- Production Arkesel SMS safety foundation.
-- Live dispatch remains disabled until the Worker feature flag, sender ID and
-- production credentials are configured and the owner approves activation.

ALTER TABLE contact ADD COLUMN sms_consent_status TEXT NOT NULL DEFAULT 'unknown'
  CHECK (sms_consent_status IN ('unknown','opted_in','opted_out'));
ALTER TABLE contact ADD COLUMN sms_consent_source TEXT
  CHECK (sms_consent_source IS NULL OR sms_consent_source IN ('verbal','written','digital','import_verified','contact_request'));
ALTER TABLE contact ADD COLUMN sms_consent_at TEXT;
ALTER TABLE contact ADD COLUMN sms_consent_captured_by TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT;

CREATE TABLE contact_sms_consent_event (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  contact_id TEXT NOT NULL,
  phone_e164_snapshot TEXT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('opted_in','opted_out')),
  source TEXT NOT NULL CHECK (source IN ('verbal','written','digital','import_verified','contact_request')),
  evidence_reference TEXT CHECK (evidence_reference IS NULL OR length(evidence_reference) <= 160),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX contact_sms_consent_event_contact_time_idx
  ON contact_sms_consent_event(contact_id, created_at DESC);
CREATE TRIGGER contact_sms_consent_event_no_update
BEFORE UPDATE ON contact_sms_consent_event
BEGIN SELECT RAISE(ABORT, 'SMS_CONSENT_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER contact_sms_consent_event_no_delete
BEFORE DELETE ON contact_sms_consent_event
BEGIN SELECT RAISE(ABORT, 'SMS_CONSENT_AUDIT_APPEND_ONLY'); END;

CREATE TABLE sms_live_send_rate_limit (
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  window_started_at TEXT NOT NULL,
  attempt_count INTEGER NOT NULL CHECK (attempt_count BETWEEN 1 AND 10),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (branch_id, actor_profile_id)
);

CREATE TABLE sms_live_branch_daily_limit (
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  utc_day TEXT NOT NULL CHECK (length(utc_day) = 10),
  attempt_count INTEGER NOT NULL CHECK (attempt_count BETWEEN 1 AND 50),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (branch_id, utc_day)
);

CREATE TABLE sms_live_send_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  contact_id TEXT NOT NULL,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 16 AND 128),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'send_requested','send_accepted','send_rejected','send_error','delivery_update'
  )),
  recipient_masked TEXT NOT NULL CHECK (length(recipient_masked) BETWEEN 8 AND 24),
  sender_id TEXT NOT NULL CHECK (length(sender_id) BETWEEN 1 AND 11),
  message_characters INTEGER NOT NULL CHECK (message_characters BETWEEN 1 AND 320),
  provider_message_id TEXT CHECK (provider_message_id IS NULL OR length(provider_message_id) <= 128),
  provider_http_status INTEGER CHECK (provider_http_status IS NULL OR provider_http_status BETWEEN 100 AND 599),
  delivery_status TEXT CHECK (delivery_status IS NULL OR length(delivery_status) <= 40),
  detail_code TEXT CHECK (detail_code IS NULL OR length(detail_code) <= 80),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX sms_live_send_idempotency_event_idx
  ON sms_live_send_audit(branch_id, actor_profile_id, idempotency_key, event_type)
  WHERE event_type IN ('send_requested','send_accepted','send_rejected','send_error');
CREATE INDEX sms_live_send_audit_branch_time_idx
  ON sms_live_send_audit(branch_id, created_at DESC);
CREATE INDEX sms_live_send_audit_provider_idx
  ON sms_live_send_audit(provider_message_id) WHERE provider_message_id IS NOT NULL;
CREATE TRIGGER sms_live_send_audit_no_update
BEFORE UPDATE ON sms_live_send_audit
BEGIN SELECT RAISE(ABORT, 'SMS_LIVE_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER sms_live_send_audit_no_delete
BEFORE DELETE ON sms_live_send_audit
BEGIN SELECT RAISE(ABORT, 'SMS_LIVE_AUDIT_APPEND_ONLY'); END;

CREATE TABLE sms_live_delivery_callback (
  callback_id TEXT PRIMARY KEY NOT NULL CHECK (length(callback_id) BETWEEN 1 AND 128),
  payload_fingerprint TEXT NOT NULL UNIQUE CHECK (length(payload_fingerprint) = 64),
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  provider_message_id TEXT NOT NULL CHECK (length(provider_message_id) BETWEEN 1 AND 128),
  delivery_status TEXT NOT NULL CHECK (length(delivery_status) BETWEEN 1 AND 40),
  provider_timestamp INTEGER NOT NULL CHECK (provider_timestamp > 0),
  received_at TEXT NOT NULL
);
CREATE INDEX sms_live_delivery_callback_branch_time_idx
  ON sms_live_delivery_callback(branch_id, received_at DESC);
CREATE TRIGGER sms_live_delivery_callback_no_update
BEFORE UPDATE ON sms_live_delivery_callback
BEGIN SELECT RAISE(ABORT, 'SMS_LIVE_CALLBACK_APPEND_ONLY'); END;
CREATE TRIGGER sms_live_delivery_callback_no_delete
BEFORE DELETE ON sms_live_delivery_callback
BEGIN SELECT RAISE(ABORT, 'SMS_LIVE_CALLBACK_APPEND_ONLY'); END;

INSERT INTO capability (id, code, description, sensitivity, is_active, created_at)
VALUES
  ('sms-live-send', 'sms.live.send', 'Send one consented contact message through the approved live SMS provider.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('sms-consent-manage', 'sms.consent.manage', 'Record and revoke a contact SMS consent decision with evidence.', 'restricted', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
ON CONFLICT(code) DO UPDATE SET
  description=excluded.description, sensitivity=excluded.sensitivity, is_active=1;

INSERT INTO role_capability(role_id, capability_id, scope_mode, created_at)
SELECT r.id, c.id, 'branch', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role r CROSS JOIN capability c
JOIN app_meta m ON m.id=1 AND m.environment='production'
WHERE r.code IN ('admin_pastor','coordinator')
  AND c.code IN ('sms.live.send','sms.consent.manage')
  AND r.is_active=1 AND c.is_active=1
ON CONFLICT(role_id, capability_id, scope_mode) DO NOTHING;

UPDATE app_meta SET schema_version=55 WHERE id=1;
