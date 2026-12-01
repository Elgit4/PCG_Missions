-- Signed, replay-resistant Arkesel sandbox delivery callback storage.
-- Storage only: this migration creates no sending capability or production secret.

CREATE TABLE sms_sandbox_delivery_callback (
  callback_id TEXT PRIMARY KEY NOT NULL CHECK (length(callback_id) BETWEEN 1 AND 128),
  payload_fingerprint TEXT NOT NULL UNIQUE CHECK (length(payload_fingerprint) = 64),
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  provider_message_id TEXT NOT NULL CHECK (length(provider_message_id) BETWEEN 1 AND 128),
  delivery_status TEXT NOT NULL CHECK (length(delivery_status) BETWEEN 1 AND 40),
  provider_timestamp INTEGER NOT NULL CHECK (provider_timestamp > 0),
  received_at TEXT NOT NULL
);

CREATE INDEX sms_sandbox_delivery_callback_branch_time_idx
  ON sms_sandbox_delivery_callback(branch_id, received_at DESC);
CREATE INDEX sms_sandbox_delivery_callback_message_time_idx
  ON sms_sandbox_delivery_callback(provider_message_id, received_at DESC);

CREATE TRIGGER sms_sandbox_delivery_callback_no_update
BEFORE UPDATE ON sms_sandbox_delivery_callback
BEGIN
  SELECT RAISE(ABORT, 'SMS_DELIVERY_CALLBACK_APPEND_ONLY');
END;

CREATE TRIGGER sms_sandbox_delivery_callback_no_delete
BEFORE DELETE ON sms_sandbox_delivery_callback
BEGIN
  SELECT RAISE(ABORT, 'SMS_DELIVERY_CALLBACK_APPEND_ONLY');
END;

UPDATE app_meta SET schema_version=51 WHERE id=1;
