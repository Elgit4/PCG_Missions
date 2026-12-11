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

-- Staff who own follow-up work need the contact phone/email, but only inside
-- their existing assignment scope. Private care fields remain Admin/Pastor-only.
WITH scoped_contact_detail_grants(role_code, scope_mode) AS (
  VALUES
    ('coordinator', 'branch'),
    ('field_worker', 'assigned'),
    ('follow_up_volunteer', 'assigned'),
    ('team_leader', 'team')
)
INSERT OR IGNORE INTO role_capability (role_id, capability_id, scope_mode, created_at)
SELECT role.id, capability.id, g.scope_mode, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM scoped_contact_detail_grants g
JOIN role ON role.code = g.role_code
JOIN capability ON capability.code = 'contacts.contact_details.read';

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
  AND EXISTS (SELECT 1 FROM role_capability rc JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'coordinator' AND c.code = 'contacts.contact_details.read' AND rc.scope_mode = 'branch')
  AND EXISTS (SELECT 1 FROM role_capability rc JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'field_worker' AND c.code = 'contacts.contact_details.read' AND rc.scope_mode = 'assigned')
  AND EXISTS (SELECT 1 FROM role_capability rc JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'follow_up_volunteer' AND c.code = 'contacts.contact_details.read' AND rc.scope_mode = 'assigned')
  AND EXISTS (SELECT 1 FROM role_capability rc JOIN role r ON r.id = rc.role_id JOIN capability c ON c.id = rc.capability_id
    WHERE r.code = 'team_leader' AND c.code = 'contacts.contact_details.read' AND rc.scope_mode = 'team')
THEN 1 ELSE 0 END;

DROP TABLE contact_activity_idempotency_v57_guard;
