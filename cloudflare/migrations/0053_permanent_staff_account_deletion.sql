-- Irreversible staff account deletion with privacy-preserving historical references.
-- Login credentials and personal details are purged; immutable ministry/audit history remains linked
-- to an anonymized tombstone so existing foreign keys and evidence are not destroyed.

ALTER TABLE staff_profile ADD COLUMN deleted_at TEXT;
ALTER TABLE staff_profile ADD COLUMN deleted_by_profile_id TEXT REFERENCES staff_profile(id) ON DELETE RESTRICT;
ALTER TABLE staff_profile ADD COLUMN deletion_branch_id TEXT REFERENCES branch(id) ON DELETE RESTRICT;
CREATE INDEX staff_profile_deleted_idx ON staff_profile(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE TABLE staff_account_deletion_audit (
  id TEXT PRIMARY KEY,
  branch_id TEXT NOT NULL REFERENCES branch(id) ON DELETE RESTRICT,
  actor_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  target_profile_id TEXT NOT NULL REFERENCES staff_profile(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action = 'account_deleted'),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 10 AND 500),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata) AND json_type(metadata) = 'object'),
  created_at TEXT NOT NULL
);
CREATE INDEX staff_account_deletion_audit_branch_time_idx
  ON staff_account_deletion_audit(branch_id, created_at DESC);
CREATE TRIGGER staff_account_deletion_audit_no_update
BEFORE UPDATE ON staff_account_deletion_audit
BEGIN SELECT RAISE(ABORT, 'STAFF_ACCOUNT_DELETION_AUDIT_APPEND_ONLY'); END;
CREATE TRIGGER staff_account_deletion_audit_no_delete
BEFORE DELETE ON staff_account_deletion_audit
BEGIN SELECT RAISE(ABORT, 'STAFF_ACCOUNT_DELETION_AUDIT_APPEND_ONLY'); END;

-- A deleted profile is a non-identifying historical reference, never a usable account.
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

CREATE TRIGGER staff_profile_deleted_identity_immutable
BEFORE UPDATE OF auth_user_id, full_name, email, phone_e164, deleted_at, deleted_by_profile_id, deletion_branch_id
ON staff_profile
WHEN OLD.deleted_at IS NOT NULL AND (
  NEW.auth_user_id IS NOT OLD.auth_user_id
  OR NEW.full_name IS NOT OLD.full_name
  OR NEW.email IS NOT OLD.email
  OR NEW.phone_e164 IS NOT OLD.phone_e164
  OR NEW.deleted_at IS NOT OLD.deleted_at
  OR NEW.deleted_by_profile_id IS NOT OLD.deleted_by_profile_id
  OR NEW.deletion_branch_id IS NOT OLD.deletion_branch_id
)
BEGIN
  SELECT RAISE(ABORT, 'STAFF_DELETED_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER staff_profile_prevent_deleted_reactivation
BEFORE UPDATE OF account_status ON staff_profile
WHEN OLD.deleted_at IS NOT NULL AND NEW.account_status <> 'inactive'
BEGIN
  SELECT RAISE(ABORT, 'STAFF_ACCOUNT_PERMANENTLY_DELETED');
END;

-- Permit a deletion transaction to retire a profile whose old role assignment has ended,
-- while normal status changes still require a current branch assignment.
DROP TRIGGER staff_profile_account_status_authorize;
CREATE TRIGGER staff_profile_account_status_authorize
BEFORE UPDATE OF account_status ON staff_profile
WHEN OLD.account_status <> NEW.account_status
BEGIN
  SELECT CASE WHEN NEW.account_status NOT IN ('active','inactive','suspended')
    THEN RAISE(ABORT, 'STAFF_ACCOUNT_STATUS_TRANSITION_INVALID') END;
  SELECT CASE WHEN NEW.account_status_changed_by IS NULL
      OR NEW.account_status_changed_branch_id IS NULL
      OR NEW.account_status_reason IS NULL
      OR length(trim(NEW.account_status_reason)) NOT BETWEEN 10 AND 500
    THEN RAISE(ABORT, 'STAFF_ACCOUNT_STATUS_CHANGE_METADATA_REQUIRED') END;
  SELECT CASE WHEN NEW.id = NEW.account_status_changed_by
    THEN RAISE(ABORT, 'STAFF_CANNOT_CHANGE_OWN_ACCOUNT_STATUS') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
    FROM staff_profile actor
    JOIN staff_role_assignment ra ON ra.staff_profile_id = actor.id
    JOIN role r ON r.id = ra.role_id AND r.is_active = 1
    JOIN role_capability rc ON rc.role_id = r.id
    JOIN capability c ON c.id = rc.capability_id AND c.is_active = 1
    JOIN branch b ON b.id = ra.branch_id AND b.is_active = 1
    WHERE actor.id = NEW.account_status_changed_by
      AND actor.account_status = 'active'
      AND actor.deleted_at IS NULL
      AND ra.branch_id = NEW.account_status_changed_branch_id
      AND ra.revoked_at IS NULL
      AND ra.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (ra.ends_at IS NULL OR ra.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND c.code = 'staff.account.manage'
  ) THEN RAISE(ABORT, 'STAFF_ACCOUNT_CHANGE_NOT_AUTHORIZED') END;
  -- Preserve the schema-47 branch-evidence rule for status changes, and
  -- allow deletion only where the profile has role, access-audit, or account-audit
  -- history in the actor's selected branch.
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM staff_role_assignment target_assignment
    WHERE target_assignment.staff_profile_id = NEW.id
      AND target_assignment.branch_id = NEW.account_status_changed_branch_id
  ) AND NOT EXISTS (
    SELECT 1 FROM staff_access_audit target_audit
    WHERE target_audit.target_profile_id = NEW.id
      AND target_audit.branch_id = NEW.account_status_changed_branch_id
  ) AND NOT EXISTS (
    SELECT 1 FROM staff_account_audit target_audit
    WHERE target_audit.target_profile_id = NEW.id
      AND target_audit.branch_id = NEW.account_status_changed_branch_id
  ) THEN RAISE(ABORT, 'STAFF_TARGET_NOT_IN_BRANCH') END;
  SELECT CASE WHEN NEW.account_status IN ('inactive','suspended') AND EXISTS (
    SELECT 1
    FROM staff_role_assignment target_admin
    JOIN role ar ON ar.id = target_admin.role_id AND ar.code = 'admin_pastor' AND ar.is_active = 1
    JOIN branch target_branch ON target_branch.id = target_admin.branch_id AND target_branch.is_active = 1
    WHERE target_admin.staff_profile_id = NEW.id
      AND target_admin.revoked_at IS NULL
      AND target_admin.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND (target_admin.ends_at IS NULL OR target_admin.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      AND NOT EXISTS (
        SELECT 1
        FROM staff_role_assignment other_admin
        JOIN role rr ON rr.id = other_admin.role_id AND rr.code = 'admin_pastor' AND rr.is_active = 1
        JOIN staff_profile other_staff ON other_staff.id = other_admin.staff_profile_id
        JOIN branch other_branch ON other_branch.id = other_admin.branch_id AND other_branch.is_active = 1
        WHERE other_admin.branch_id = target_admin.branch_id
          AND other_admin.staff_profile_id <> NEW.id
          AND other_staff.account_status = 'active'
          AND other_staff.deleted_at IS NULL
          AND other_admin.revoked_at IS NULL
          AND other_admin.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (other_admin.ends_at IS NULL OR other_admin.ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      )
  ) THEN RAISE(ABORT, 'CANNOT_DEACTIVATE_LAST_ACTIVE_ADMIN_PASTOR') END;
END;

-- Invitation records are historical. Allow only their PII fields to be anonymized after
-- the accepted profile has been deleted; all provenance and lifecycle fields stay immutable.
DROP TRIGGER staff_invitation_immutable_fields;
CREATE TRIGGER staff_invitation_immutable_fields
BEFORE UPDATE OF id, branch_id, invited_by, email, full_name, phone_e164, role_id, expires_at, reason, created_at
ON staff_invitation
WHEN NOT (
  OLD.accepted_profile_id IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM staff_profile deleted_profile
    WHERE deleted_profile.id = OLD.accepted_profile_id
      AND deleted_profile.deleted_at IS NOT NULL
  )
  AND NEW.id IS OLD.id
  AND NEW.branch_id IS OLD.branch_id
  AND NEW.invited_by IS OLD.invited_by
  AND NEW.role_id IS OLD.role_id
  AND NEW.expires_at IS OLD.expires_at
  AND NEW.reason IS OLD.reason
  AND NEW.created_at IS OLD.created_at
  AND NEW.full_name = 'Deleted staff member'
  AND NEW.phone_e164 IS NULL
  AND length(NEW.email) = 56
  AND substr(NEW.email, 1, 8) = 'deleted+'
  AND substr(NEW.email, 9, 32) NOT GLOB '*[^0-9a-f]*'
  AND substr(NEW.email, -16) = '@deleted.invalid'
)
BEGIN
  SELECT RAISE(ABORT, 'STAFF_INVITATION_IMMUTABLE_FIELDS');
END;

UPDATE capability
SET description = 'Create and permanently delete staff accounts; trigger invitation and password reset workflows.'
WHERE code = 'staff.account.manage';

UPDATE app_meta
SET schema_version = 53
WHERE id = 1 AND schema_version = 52;
