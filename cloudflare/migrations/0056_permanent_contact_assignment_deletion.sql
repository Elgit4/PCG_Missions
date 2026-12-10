-- Permanently remove a contact assignment without losing follow-up provenance.
-- The contact, immutable reports, tasks and historical events remain. Assignment
-- references in historical tables become durable string identifiers, backed by
-- immutable deletion snapshots rather than a live-row foreign key.

CREATE TABLE permanent_contact_assignment_deletion_v56_guard (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
INSERT INTO permanent_contact_assignment_deletion_v56_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 55
  AND (SELECT environment FROM app_meta WHERE id = 1) IN ('production','non-production')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment_audit')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_followup_report')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task_event')
THEN 1 ELSE 0 END;

-- Keep a complete immutable assignment snapshot. assignment_id intentionally
-- has no FK: the live contact_assignment row is deleted after this insert.
CREATE TABLE contact_assignment_deletion_audit (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL UNIQUE,
  contact_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  assignee_user_id TEXT,
  team_id TEXT,
  assignee_type TEXT NOT NULL CHECK (assignee_type IN ('staff','team')),
  assignee_name TEXT,
  team_name TEXT,
  assigned_by_user_id TEXT NOT NULL,
  assigned_by_name TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT,
  assignment_reason TEXT,
  assignment_created_at TEXT NOT NULL,
  assignment_scope_team_id TEXT,
  actor_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  actor_name TEXT,
  deletion_reason TEXT NOT NULL CHECK (length(trim(deletion_reason)) BETWEEN 10 AND 500),
  deleted_at TEXT NOT NULL,
  CHECK ((assignee_user_id IS NOT NULL AND team_id IS NULL AND assignee_type = 'staff')
      OR (assignee_user_id IS NULL AND team_id IS NOT NULL AND assignee_type = 'team')),
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX contact_assignment_deletion_contact_time_idx
  ON contact_assignment_deletion_audit(contact_id, branch_id, deleted_at DESC);
CREATE INDEX contact_assignment_deletion_branch_time_idx
  ON contact_assignment_deletion_audit(branch_id, deleted_at DESC);
CREATE TRIGGER contact_assignment_deletion_audit_no_update
BEFORE UPDATE ON contact_assignment_deletion_audit
BEGIN SELECT RAISE(ABORT, 'CONTACT_ASSIGNMENT_DELETION_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER contact_assignment_deletion_audit_no_delete
BEFORE DELETE ON contact_assignment_deletion_audit
BEGIN SELECT RAISE(ABORT, 'CONTACT_ASSIGNMENT_DELETION_AUDIT_APPEND_ONLY'); END;

-- Rebuild followup_task to allow the explicit unassigned management-queue
-- state (both owner columns NULL); the API still requires one target at create
-- and reassignment time.
DROP TRIGGER IF EXISTS followup_task_set_updated_at;
DROP TRIGGER IF EXISTS followup_task_event_no_update;
DROP TRIGGER IF EXISTS followup_task_event_no_delete;
DROP TRIGGER IF EXISTS staff_profile_deleted_state_guard;
ALTER TABLE followup_task_event RENAME TO followup_task_event_schema55;
ALTER TABLE followup_task RENAME TO followup_task_schema55;

CREATE TABLE followup_task (
  id TEXT PRIMARY KEY,
  list_id TEXT,
  contact_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  assignee_user_id TEXT REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  team_id TEXT,
  priority INTEGER NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  due_at TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'completed', 'cancelled')),
  task_note TEXT,
  created_by TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  client_request_id TEXT,
  digest_key_version INTEGER,
  request_digest BLOB,
  FOREIGN KEY (list_id, branch_id) REFERENCES followup_list(id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT,
  FOREIGN KEY (team_id, branch_id) REFERENCES team(id, branch_id) ON DELETE RESTRICT,
  CHECK (assignee_user_id IS NULL OR team_id IS NULL),
  CHECK ((status = 'completed' AND completed_at IS NOT NULL) OR (status <> 'completed' AND completed_at IS NULL)),
  CHECK (
    (client_request_id IS NULL AND digest_key_version IS NULL AND request_digest IS NULL)
    OR (client_request_id IS NOT NULL AND digest_key_version IS NOT NULL AND digest_key_version > 0
        AND request_digest IS NOT NULL AND length(request_digest) = 32)
  )
);
INSERT INTO followup_task (
  id, list_id, contact_id, branch_id, assignee_user_id, team_id, priority,
  due_at, status, task_note, created_by, completed_at, created_at, updated_at,
  client_request_id, digest_key_version, request_digest
)
SELECT
  id, list_id, contact_id, branch_id, assignee_user_id, team_id, priority,
  due_at, status, task_note, created_by, completed_at, created_at, updated_at,
  client_request_id, digest_key_version, request_digest
FROM followup_task_schema55;

CREATE TABLE followup_task_event (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES followup_task(id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'created', 'assigned', 'reassigned', 'status_changed', 'note_added',
    'details_updated', 'completed', 'reopened', 'cancelled'
  )),
  from_status TEXT CHECK (from_status IS NULL OR from_status IN ('open', 'in_progress', 'completed', 'cancelled')),
  to_status TEXT CHECK (to_status IS NULL OR to_status IN ('open', 'in_progress', 'completed', 'cancelled')),
  details TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(details) AND json_type(details) = 'object'),
  created_at TEXT NOT NULL
);
INSERT INTO followup_task_event (
  id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at
)
SELECT
  id, task_id, actor_user_id, event_type, from_status, to_status, details, created_at
FROM followup_task_event_schema55;

DROP TABLE followup_task_event_schema55;
DROP TABLE followup_task_schema55;

CREATE TRIGGER staff_profile_deleted_state_guard
BEFORE UPDATE OF deleted_at ON staff_profile
WHEN NEW.deleted_at IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.account_status <> 'inactive'
      OR NEW.deactivated_at IS NULL
      OR NEW.full_name <> 'Deleted staff member'
      OR NEW.email IS NOT NULL
      OR NEW.phone_e164 IS NOT NULL
      OR NEW.must_change_password <> 0
      OR NEW.password_setup_expires_at IS NOT NULL
      OR NEW.password_changed_at IS NOT NULL
      OR NEW.deleted_by_profile_id IS NULL
      OR NEW.deletion_branch_id IS NULL
    THEN RAISE(ABORT, 'STAFF_DELETION_ANONYMIZATION_REQUIRED') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM staff_role_assignment assignment
    JOIN branch active_branch ON active_branch.id = assignment.branch_id AND active_branch.is_active = 1
    WHERE assignment.staff_profile_id = NEW.id
      AND assignment.revoked_at IS NULL
      AND (assignment.ends_at IS NULL OR assignment.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT, 'STAFF_DELETION_ACTIVE_ROLE_ASSIGNMENTS') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM staff_team_membership membership
    WHERE membership.staff_profile_id = NEW.id
      AND membership.revoked_at IS NULL
      AND (membership.ends_at IS NULL OR membership.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT, 'STAFF_DELETION_ACTIVE_TEAM_MEMBERSHIPS') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM followup_task
    WHERE assignee_user_id = NEW.auth_user_id
      AND status IN ('open','in_progress')
  ) OR EXISTS (
    SELECT 1 FROM contact_assignment
    WHERE assignee_user_id = NEW.auth_user_id
      AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) OR EXISTS (
    SELECT 1 FROM event_staff_assignment
    WHERE staff_auth_user_id = NEW.auth_user_id
      AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) OR EXISTS (
    SELECT 1 FROM prayer_assignment
    WHERE intercessor_user_id = NEW.auth_user_id
      AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) OR EXISTS (
    SELECT 1 FROM care_assignment
    WHERE assignee_user_id = NEW.auth_user_id
      AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) OR EXISTS (
    SELECT 1 FROM staff_record_share
    WHERE staff_profile_id = NEW.id
      AND revoked_at IS NULL
      AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  ) THEN RAISE(ABORT, 'STAFF_DELETION_ACTIVE_RESPONSIBILITIES') END;
END;



CREATE INDEX followup_task_branch_status_due_idx ON followup_task(branch_id, status, due_at);
CREATE UNIQUE INDEX followup_task_branch_request_id_unique
  ON followup_task(branch_id, client_request_id)
  WHERE client_request_id IS NOT NULL;
CREATE INDEX followup_task_contact_created_idx ON followup_task(contact_id, created_at DESC);
CREATE INDEX followup_task_assignee_status_due_idx ON followup_task(assignee_user_id, status, due_at) WHERE assignee_user_id IS NOT NULL;
CREATE INDEX followup_task_team_status_due_idx ON followup_task(team_id, status, due_at) WHERE team_id IS NOT NULL;
CREATE INDEX followup_task_list_idx ON followup_task(list_id, created_at DESC) WHERE list_id IS NOT NULL;
CREATE INDEX followup_task_event_task_time_idx ON followup_task_event(task_id, created_at DESC);
CREATE INDEX followup_task_event_actor_time_idx ON followup_task_event(actor_user_id, created_at DESC);
CREATE TRIGGER followup_task_set_updated_at AFTER UPDATE ON followup_task
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE followup_task SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;
CREATE TRIGGER followup_task_event_no_update BEFORE UPDATE ON followup_task_event
BEGIN SELECT RAISE(ABORT, 'FOLLOWUP_TASK_EVENT_APPEND_ONLY'); END;
CREATE TRIGGER followup_task_event_no_delete BEFORE DELETE ON followup_task_event
BEGIN SELECT RAISE(ABORT, 'FOLLOWUP_TASK_EVENT_APPEND_ONLY'); END;

-- An unassigned task remains a real actionable commitment. This immutable
-- record preserves its former owner and team scope for the management queue.
CREATE TABLE followup_task_assignment_removal_audit (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES followup_task(id) ON DELETE RESTRICT,
  assignment_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  previous_assignee_user_id TEXT,
  previous_team_id TEXT,
  unassigned_from_team_id TEXT,
  previous_status TEXT NOT NULL CHECK (previous_status IN ('open','in_progress','completed','cancelled')),
  actor_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
CREATE INDEX followup_task_assignment_removal_scope_idx
  ON followup_task_assignment_removal_audit(task_id, branch_id, unassigned_from_team_id, created_at DESC);
CREATE INDEX followup_task_assignment_removal_contact_idx
  ON followup_task_assignment_removal_audit(contact_id, branch_id, created_at DESC);
CREATE TRIGGER followup_task_assignment_removal_audit_no_update
BEFORE UPDATE ON followup_task_assignment_removal_audit
BEGIN SELECT RAISE(ABORT, 'FOLLOWUP_TASK_ASSIGNMENT_REMOVAL_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER followup_task_assignment_removal_audit_no_delete
BEFORE DELETE ON followup_task_assignment_removal_audit
BEGIN SELECT RAISE(ABORT, 'FOLLOWUP_TASK_ASSIGNMENT_REMOVAL_AUDIT_APPEND_ONLY'); END;

-- Drop the restrictive assignment FK from the historical audit, preserving
-- every event and its original string identifier.
DROP TRIGGER IF EXISTS contact_assignment_audit_insert;
DROP TRIGGER IF EXISTS contact_assignment_audit_end;
DROP TRIGGER IF EXISTS contact_assignment_audit_no_update;
DROP TRIGGER IF EXISTS contact_assignment_audit_no_delete;
ALTER TABLE contact_assignment_audit RENAME TO contact_assignment_audit_schema55;
CREATE TABLE contact_assignment_audit (
  id TEXT PRIMARY KEY,
  assignment_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('assigned','ended','ended_early')),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
INSERT INTO contact_assignment_audit
  (id, assignment_id, contact_id, branch_id, actor_user_id, action, reason, created_at)
SELECT
  id, assignment_id, contact_id, branch_id, actor_user_id, action, reason, created_at
FROM contact_assignment_audit_schema55;
DROP TABLE contact_assignment_audit_schema55;
CREATE INDEX contact_assignment_audit_branch_time_idx
  ON contact_assignment_audit(branch_id, created_at DESC);
CREATE INDEX contact_assignment_audit_contact_time_idx
  ON contact_assignment_audit(contact_id, created_at DESC);
CREATE TRIGGER contact_assignment_audit_no_update
BEFORE UPDATE ON contact_assignment_audit
BEGIN SELECT RAISE(ABORT, 'CONTACT_ASSIGNMENT_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER contact_assignment_audit_no_delete
BEFORE DELETE ON contact_assignment_audit
BEGIN SELECT RAISE(ABORT, 'CONTACT_ASSIGNMENT_AUDIT_APPEND_ONLY'); END;

-- Reports keep their immutable assignment_id text reference for provenance.
-- New reports are still required to reference a live authorised assignment by
-- the insert trigger below; deleting an assignment no longer deletes history.
DROP TRIGGER IF EXISTS contact_followup_report_authorize_insert;
DROP TRIGGER IF EXISTS contact_followup_report_no_update;
DROP TRIGGER IF EXISTS contact_followup_report_no_delete;
ALTER TABLE contact_followup_report RENAME TO contact_followup_report_schema55;
CREATE TABLE contact_followup_report (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  contact_id TEXT NOT NULL,
  assignment_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL REFERENCES staff_profile(auth_user_id) ON DELETE RESTRICT,
  interaction_type TEXT NOT NULL
    CHECK (interaction_type IN ('call','visit','message','meeting','other')),
  outcome_code TEXT NOT NULL
    CHECK (outcome_code IN (
      'connected','no_answer','follow_up_required',
      'visit_completed','not_interested','other'
    )),
  report_body TEXT NOT NULL CHECK (length(trim(report_body)) BETWEEN 20 AND 4000),
  next_action TEXT CHECK (next_action IS NULL OR length(trim(next_action)) <= 500),
  next_action_at TEXT,
  idempotency_key TEXT NOT NULL UNIQUE
    CHECK (length(idempotency_key) BETWEEN 8 AND 240),
  created_at TEXT NOT NULL,
  FOREIGN KEY (contact_id, branch_id) REFERENCES contact(id, branch_id) ON DELETE RESTRICT
);
INSERT INTO contact_followup_report (
  id, branch_id, contact_id, assignment_id, author_user_id, interaction_type,
  outcome_code, report_body, next_action, next_action_at, idempotency_key, created_at
)
SELECT
  id, branch_id, contact_id, assignment_id, author_user_id, interaction_type,
  outcome_code, report_body, next_action, next_action_at, idempotency_key, created_at
FROM contact_followup_report_schema55;
DROP TABLE contact_followup_report_schema55;
CREATE INDEX contact_followup_report_contact_time_idx
  ON contact_followup_report(contact_id, branch_id, created_at DESC, id DESC);
CREATE INDEX contact_followup_report_author_time_idx
  ON contact_followup_report(author_user_id, branch_id, created_at DESC);
CREATE INDEX contact_followup_report_assignment_time_idx
  ON contact_followup_report(assignment_id, created_at DESC);

CREATE TRIGGER contact_followup_report_authorize_insert
BEFORE INSERT ON contact_followup_report
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM contact_assignment ca
    JOIN contact c ON c.id = ca.contact_id AND c.branch_id = ca.branch_id
    WHERE ca.id = NEW.assignment_id
      AND ca.contact_id = NEW.contact_id
      AND ca.branch_id = NEW.branch_id
      AND c.contact_status <> 'merged'
      AND ca.starts_at <= NEW.created_at
      AND (ca.ends_at IS NULL OR ca.ends_at > NEW.created_at)
      AND ca.reason <> 'Auto-assigned to the capturing staff member'
      AND NOT EXISTS (
        SELECT 1 FROM contact_assignment_audit caa
        WHERE caa.assignment_id = ca.id
          AND caa.action = 'assigned'
          AND caa.reason = 'Auto-assigned to the capturing staff member'
      )
      AND EXISTS (
        SELECT 1
        FROM staff_profile actor
        JOIN staff_role_assignment ra
          ON ra.staff_profile_id = actor.id AND ra.branch_id = NEW.branch_id
        JOIN role active_role
          ON active_role.id = ra.role_id AND active_role.is_active = 1
        JOIN role_capability rc ON rc.role_id = active_role.id
        JOIN capability cap
          ON cap.id = rc.capability_id
         AND cap.code = 'contacts.interaction.create'
         AND cap.is_active = 1
        JOIN branch active_branch
          ON active_branch.id = ra.branch_id AND active_branch.is_active = 1
        WHERE actor.auth_user_id = NEW.author_user_id
          AND actor.account_status = 'active'
          AND actor.deactivated_at IS NULL
          AND ra.revoked_at IS NULL
          AND ra.starts_at <= NEW.created_at
          AND (ra.ends_at IS NULL OR ra.ends_at > NEW.created_at)
          AND (
            (rc.scope_mode = 'branch' AND ca.assignee_user_id = actor.auth_user_id)
            OR (rc.scope_mode = 'assigned' AND ca.assignee_user_id = actor.auth_user_id)
            OR (rc.scope_mode = 'team'
              AND active_role.code = 'team_leader'
              AND ca.team_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM staff_team_membership leader
                JOIN team active_team
                  ON active_team.id = leader.team_id
                 AND active_team.branch_id = leader.branch_id
                 AND active_team.is_active = 1
                WHERE leader.staff_profile_id = actor.id
                  AND leader.team_id = ca.team_id
                  AND leader.branch_id = NEW.branch_id
                  AND leader.membership_role = 'leader'
                  AND leader.revoked_at IS NULL
                  AND leader.starts_at <= NEW.created_at
                  AND (leader.ends_at IS NULL OR leader.ends_at > NEW.created_at)
              )
            )
          )
      )
  ) THEN RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_NOT_AUTHORIZED') END;
END;
CREATE TRIGGER contact_followup_report_no_update
BEFORE UPDATE ON contact_followup_report
BEGIN SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_IMMUTABLE'); END;
CREATE TRIGGER contact_followup_report_no_delete
BEFORE DELETE ON contact_followup_report
BEGIN SELECT RAISE(ABORT, 'CONTACT_FOLLOWUP_REPORT_IMMUTABLE'); END;

-- Deletion is only valid after its immutable snapshot exists, all active work
-- has been returned to the management queue, and the actor still has the
-- branch-scoped assignment capability.
CREATE TRIGGER contact_assignment_audit_insert
AFTER INSERT ON contact_assignment
BEGIN
  INSERT INTO contact_assignment_audit
    (id, assignment_id, contact_id, branch_id, actor_user_id, action, reason, created_at)
  VALUES (
    'contact-assigned-' || lower(hex(randomblob(16))),
    NEW.id,
    NEW.contact_id,
    NEW.branch_id,
    NEW.assigned_by,
    'assigned',
    COALESCE(NEW.reason, 'Contact assigned to a staff member or team'),
    NEW.created_at
  );
END;

CREATE TRIGGER contact_assignment_audit_end
AFTER UPDATE OF ends_at ON contact_assignment
WHEN NEW.ends_at IS NOT NULL
  AND (
    OLD.ends_at IS NULL
    OR julianday(NEW.ends_at) < julianday(OLD.ends_at)
  )
BEGIN
  INSERT INTO contact_assignment_audit
    (id, assignment_id, contact_id, branch_id, actor_user_id, action, reason, created_at)
  VALUES (
    'contact-ended-' || lower(hex(randomblob(16))),
    NEW.id,
    NEW.contact_id,
    NEW.branch_id,
    NEW.ended_by,
    CASE WHEN OLD.ends_at IS NULL THEN 'ended' ELSE 'ended_early' END,
    COALESCE(NEW.reason, 'Contact assignment ended'),
    NEW.ends_at
  );
END;

CREATE TRIGGER contact_assignment_delete_guard
BEFORE DELETE ON contact_assignment
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM contact_assignment_deletion_audit deletion
    WHERE deletion.assignment_id = OLD.id
      AND deletion.contact_id = OLD.contact_id
      AND deletion.branch_id = OLD.branch_id
  ) THEN RAISE(ABORT, 'CONTACT_ASSIGNMENT_DELETION_SNAPSHOT_REQUIRED') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM followup_task task
    WHERE task.contact_id = OLD.contact_id AND task.branch_id = OLD.branch_id
      AND task.status IN ('open','in_progress','completed','cancelled')
      AND (task.assignee_user_id IS NOT NULL OR task.team_id IS NOT NULL)
  ) THEN RAISE(ABORT, 'CONTACT_ASSIGNMENT_TASKS_NOT_UNASSIGNED') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM contact_assignment_deletion_audit deletion
    JOIN staff_profile actor ON actor.auth_user_id = deletion.actor_user_id
    JOIN staff_role_assignment actor_assignment
      ON actor_assignment.staff_profile_id = actor.id
     AND actor_assignment.branch_id = deletion.branch_id
    JOIN role actor_role
      ON actor_role.id = actor_assignment.role_id AND actor_role.is_active = 1
    JOIN role_capability actor_grant ON actor_grant.role_id = actor_role.id
    JOIN capability actor_capability
      ON actor_capability.id = actor_grant.capability_id
     AND actor_capability.code = 'contacts.assign'
     AND actor_capability.is_active = 1
    JOIN branch active_branch ON active_branch.id = actor_assignment.branch_id AND active_branch.is_active = 1
    WHERE deletion.assignment_id = OLD.id
      AND actor.account_status = 'active'
      AND actor.deactivated_at IS NULL
      AND actor_assignment.revoked_at IS NULL
      AND actor_assignment.starts_at <= deletion.deleted_at
      AND (actor_assignment.ends_at IS NULL OR actor_assignment.ends_at > deletion.deleted_at)
      AND (
        actor_grant.scope_mode = 'branch'
        OR (actor_grant.scope_mode = 'assigned'
          AND deletion.assignee_user_id = deletion.actor_user_id)
        OR (actor_grant.scope_mode = 'team'
          AND deletion.assignment_scope_team_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM staff_team_membership leader
            WHERE leader.staff_profile_id = actor.id
              AND leader.team_id = deletion.assignment_scope_team_id
              AND leader.branch_id = deletion.branch_id
              AND leader.membership_role = 'leader'
              AND leader.revoked_at IS NULL
              AND leader.starts_at <= deletion.deleted_at
              AND (leader.ends_at IS NULL OR leader.ends_at > deletion.deleted_at)
          )
        )
      )
  ) THEN RAISE(ABORT, 'CONTACT_ASSIGNMENT_DELETION_NOT_AUTHORIZED') END;
END;

UPDATE app_meta SET schema_version = 56 WHERE id = 1 AND schema_version = 55;

DELETE FROM permanent_contact_assignment_deletion_v56_guard;
INSERT INTO permanent_contact_assignment_deletion_v56_guard (ok)
SELECT CASE WHEN
  (SELECT schema_version FROM app_meta WHERE id = 1) = 56
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_assignment_deletion_audit')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='followup_task_assignment_removal_audit')
  AND EXISTS (SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_followup_report')
  AND EXISTS (
    SELECT 1 FROM pragma_foreign_key_list('contact_followup_report')
    WHERE "table" = 'contact_assignment'
  ) = 0
  AND EXISTS (
    SELECT 1 FROM pragma_foreign_key_list('contact_assignment_audit')
    WHERE "table" = 'contact_assignment'
  ) = 0
THEN 1 ELSE 0 END;
DROP TABLE permanent_contact_assignment_deletion_v56_guard;
