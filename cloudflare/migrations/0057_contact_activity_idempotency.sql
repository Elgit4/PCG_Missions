-- Add retry-safe writes for ordinary contact notes and interaction records.
-- The client idempotency token is opaque and never contains note/interaction text.
CREATE TABLE contact_activity_idempotency_v57_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO contact_activity_idempotency_v57_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 56
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_note')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_interaction')
THEN 1 ELSE 0 END;

ALTER TABLE contact_note ADD COLUMN client_request_id TEXT;
ALTER TABLE contact_note ADD COLUMN request_digest BLOB;
ALTER TABLE contact_interaction ADD COLUMN client_request_id TEXT;
ALTER TABLE contact_interaction ADD COLUMN request_digest BLOB;

CREATE UNIQUE INDEX contact_note_branch_author_request_unique
  ON contact_note(branch_id, author_user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE UNIQUE INDEX contact_interaction_branch_actor_request_unique
  ON contact_interaction(branch_id, actor_user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE TRIGGER contact_note_idempotency_guard_insert
BEFORE INSERT ON contact_note
WHEN (NEW.client_request_id IS NULL AND NEW.request_digest IS NOT NULL)
  OR (NEW.client_request_id IS NOT NULL AND (
    length(NEW.client_request_id) < 8 OR length(NEW.client_request_id) > 128
    OR NEW.request_digest IS NULL OR length(NEW.request_digest) <> 32
  ))
BEGIN
  SELECT RAISE(ABORT, 'CONTACT_NOTE_IDEMPOTENCY_INVALID');
END;

CREATE TRIGGER contact_interaction_idempotency_guard_insert
BEFORE INSERT ON contact_interaction
WHEN (NEW.client_request_id IS NULL AND NEW.request_digest IS NOT NULL)
  OR (NEW.client_request_id IS NOT NULL AND (
    length(NEW.client_request_id) < 8 OR length(NEW.client_request_id) > 128
    OR NEW.request_digest IS NULL OR length(NEW.request_digest) <> 32
  ))
BEGIN
  SELECT RAISE(ABORT, 'CONTACT_INTERACTION_IDEMPOTENCY_INVALID');
END;

UPDATE app_meta SET schema_version = 57
WHERE id = 1 AND schema_version = 56;

DELETE FROM contact_activity_idempotency_v57_guard;
INSERT INTO contact_activity_idempotency_v57_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 57
  AND EXISTS (SELECT 1 FROM pragma_table_info('contact_note') WHERE name = 'client_request_id')
  AND EXISTS (SELECT 1 FROM pragma_table_info('contact_note') WHERE name = 'request_digest')
  AND EXISTS (SELECT 1 FROM pragma_table_info('contact_interaction') WHERE name = 'client_request_id')
  AND EXISTS (SELECT 1 FROM pragma_table_info('contact_interaction') WHERE name = 'request_digest')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'contact_note_branch_author_request_unique')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'index' AND name = 'contact_interaction_branch_actor_request_unique')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'contact_note_idempotency_guard_insert')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'contact_interaction_idempotency_guard_insert')
THEN 1 ELSE 0 END;

DROP TABLE contact_activity_idempotency_v57_guard;
