-- Reconcile only the two owner-directed account-reset identities verified by the
-- production preflight. Match the application deletion contract: remove credentials and
-- personal identifiers, revoke access, and preserve non-identifying ministry/audit history.
-- This script is intentionally idempotent. The release workflow rechecks active work
-- immediately before execution; schema-53 triggers independently reject unsafe deletion.

-- Revoke the only permitted legacy assignment: the owner-audited Team Leader grant.
-- Any other active role remains in place and causes the schema-53 deletion guard to fail closed.
UPDATE staff_role_assignment
SET revoked_at = CASE
      WHEN starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN starts_at
      ELSE strftime('%Y-%m-%dT%H:%M:%fZ','now')
    END,
    revoked_by = (
      SELECT aa.actor_profile_id
      FROM staff_access_audit aa
      WHERE aa.target_profile_id = staff_role_assignment.staff_profile_id
        AND aa.action = 'account_deactivated'
        AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
      ORDER BY aa.created_at DESC, aa.id DESC
      LIMIT 1
    ),
    reason = 'Owner-directed permanent account deletion; preserve ministry audit history.'
WHERE revoked_at IS NULL
  AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND role_id = (SELECT id FROM role WHERE code = 'team_leader')
  AND EXISTS (
    SELECT 1 FROM staff_profile target
    JOIN staff_access_audit owner_audit ON owner_audit.target_profile_id = target.id
    WHERE target.id = staff_role_assignment.staff_profile_id
      AND owner_audit.action = 'account_deactivated'
      AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
  );

-- Preserve an immutable audit event for the role assignment retired above.
INSERT OR IGNORE INTO staff_access_audit
  (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
SELECT
  'owner-reset-deletion-role-revoked-' || assignment.id,
  assignment.branch_id,
  assignment.revoked_by,
  assignment.staff_profile_id,
  'role_revoked',
  'Owner-directed permanent account deletion; preserve ministry audit history.',
  json_object(
    'operation', 'owner_directed_account_deletion_reconciled',
    'assignment_id', assignment.id,
    'role_code', role.code,
    'identity_anonymized', 1
  ),
  strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM staff_role_assignment assignment
JOIN role ON role.id = assignment.role_id AND role.code = 'team_leader'
WHERE assignment.revoked_at IS NOT NULL
  AND assignment.revoked_by IS NOT NULL
  AND assignment.reason = 'Owner-directed permanent account deletion; preserve ministry audit history.'
  AND EXISTS (
    SELECT 1 FROM staff_access_audit owner_audit
    WHERE owner_audit.target_profile_id = assignment.staff_profile_id
      AND owner_audit.action = 'account_deactivated'
      AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
  );

-- Retire any active memberships before anonymizing the staff profile.
UPDATE staff_team_membership
SET revoked_at = CASE
      WHEN starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') THEN starts_at
      ELSE strftime('%Y-%m-%dT%H:%M:%fZ','now')
    END
WHERE revoked_at IS NULL
  AND (ends_at IS NULL OR ends_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  AND EXISTS (
    SELECT 1 FROM staff_access_audit owner_audit
    WHERE owner_audit.target_profile_id = staff_team_membership.staff_profile_id
      AND owner_audit.action = 'account_deactivated'
      AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
  );

-- Mark the account deleted before anonymizing accepted invitation PII. Migration 0053
-- deliberately permits invitation PII changes only after this deletion tombstone exists.
UPDATE staff_profile
SET account_status = 'inactive',
    deactivated_at = COALESCE(deactivated_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    account_status_changed_by = (
      SELECT aa.actor_profile_id
      FROM staff_access_audit aa
      WHERE aa.target_profile_id = staff_profile.id
        AND aa.action = 'account_deactivated'
        AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
      ORDER BY aa.created_at DESC, aa.id DESC
      LIMIT 1
    ),
    account_status_changed_branch_id = (
      SELECT aa.branch_id
      FROM staff_access_audit aa
      WHERE aa.target_profile_id = staff_profile.id
        AND aa.action = 'account_deactivated'
        AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
      ORDER BY aa.created_at DESC, aa.id DESC
      LIMIT 1
    ),
    account_status_reason = 'Owner-directed permanent account deletion; preserve ministry audit history.',
    deleted_at = COALESCE(deleted_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    deleted_by_profile_id = (
      SELECT aa.actor_profile_id
      FROM staff_access_audit aa
      WHERE aa.target_profile_id = staff_profile.id
        AND aa.action = 'account_deactivated'
        AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
      ORDER BY aa.created_at DESC, aa.id DESC
      LIMIT 1
    ),
    deletion_branch_id = (
      SELECT aa.branch_id
      FROM staff_access_audit aa
      WHERE aa.target_profile_id = staff_profile.id
        AND aa.action = 'account_deactivated'
        AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
      ORDER BY aa.created_at DESC, aa.id DESC
      LIMIT 1
    ),
    full_name = 'Deleted staff member',
    email = NULL,
    phone_e164 = NULL,
    last_active_at = NULL,
    must_change_password = 0,
    password_setup_expires_at = NULL,
    password_changed_at = NULL,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE deleted_at IS NULL
  AND EXISTS (
    SELECT 1 FROM staff_access_audit owner_audit
    WHERE owner_audit.target_profile_id = staff_profile.id
      AND owner_audit.action = 'account_deactivated'
      AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
  );

-- Record completed owner-directed deletion using the append-only audit table
-- already present in production schema 45. The active orphan is recorded by the
-- account-status trigger; the inactive legacy Team Leader needs this explicit row.
INSERT OR IGNORE INTO staff_account_audit
  (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
SELECT
  'owner-reset-deletion-account-audit-' || target.id,
  (SELECT aa.branch_id FROM staff_access_audit aa WHERE aa.target_profile_id=target.id
    AND aa.action='account_deactivated'
    AND json_extract(aa.metadata,'$.operation')='owner_directed_account_reset'
    ORDER BY aa.created_at DESC, aa.id DESC LIMIT 1),
  (SELECT aa.actor_profile_id FROM staff_access_audit aa WHERE aa.target_profile_id=target.id
    AND aa.action='account_deactivated'
    AND json_extract(aa.metadata,'$.operation')='owner_directed_account_reset'
    ORDER BY aa.created_at DESC, aa.id DESC LIMIT 1),
  target.id,
  'account_deactivated',
  'Owner-directed permanent account deletion; preserve ministry audit history.',
  json_object('operation','owner_directed_account_deletion_reconciled',
    'credentials_removed',1,'sessions_revoked',1,'identity_anonymized',1,
    'historical_references_preserved',1),
  COALESCE(target.deleted_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
FROM staff_profile target
WHERE target.deleted_at IS NOT NULL
  AND EXISTS (SELECT 1 FROM staff_access_audit aa WHERE aa.target_profile_id=target.id
    AND aa.action='account_deactivated'
    AND json_extract(aa.metadata,'$.operation')='owner_directed_account_reset')
  AND NOT EXISTS (SELECT 1 FROM staff_account_audit existing
    WHERE existing.target_profile_id=target.id
      AND existing.action='account_deactivated'
      AND existing.reason='Owner-directed permanent account deletion; preserve ministry audit history.');

-- Remove accepted invitation identity fields only after the staff deletion tombstone exists.
UPDATE staff_invitation
SET email = 'deleted+' || lower(hex(randomblob(16))) || '@deleted.invalid',
    full_name = 'Deleted staff member',
    phone_e164 = NULL
WHERE accepted_profile_id IN (
  SELECT target.id
  FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
)
AND NOT (
  full_name = 'Deleted staff member'
  AND phone_e164 IS NULL
  AND length(email) = 56
  AND substr(email, 1, 8) = 'deleted+'
  AND substr(email, 9, 32) NOT GLOB '*[^0-9a-f]*'
  AND substr(email, -16) = '@deleted.invalid'
);

-- Scrub pending reset-request PII, then remove all authentication and delivery credentials.
UPDATE staff_password_reset_request
SET target_profile_id = NULL,
    email_normalized = NULL,
    email_fingerprint = lower(hex(randomblob(32)))
WHERE target_profile_id IN (
  SELECT target.id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

DELETE FROM staff_notification
WHERE recipient_user_id IN (
  SELECT target.auth_user_id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

DELETE FROM staff_push_subscription
WHERE staff_profile_id IN (
  SELECT target.id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

DELETE FROM verification
WHERE lower(identifier) IN (
  SELECT lower(u.email)
  FROM staff_profile target
  JOIN "user" u ON u.id = target.auth_user_id
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

DELETE FROM session
WHERE userId IN (
  SELECT target.auth_user_id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

DELETE FROM account
WHERE userId IN (
  SELECT target.auth_user_id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
);

-- Keep only a non-routable, non-identifying auth-user tombstone for historical references.
UPDATE "user"
SET name = 'Deleted staff member',
    email = 'deleted+' || lower(hex(randomblob(16))) || '@deleted.invalid',
    emailVerified = 0,
    image = NULL,
    updatedAt = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE id IN (
  SELECT target.auth_user_id FROM staff_profile target
  WHERE target.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM staff_access_audit owner_audit
      WHERE owner_audit.target_profile_id = target.id
        AND owner_audit.action = 'account_deactivated'
        AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
    )
)
AND NOT (
  name = 'Deleted staff member'
  AND emailVerified = 0
  AND image IS NULL
  AND length(email) = 56
  AND substr(email, 1, 8) = 'deleted+'
  AND substr(email, 9, 32) NOT GLOB '*[^0-9a-f]*'
  AND substr(email, -16) = '@deleted.invalid'
);

-- Append a deletion audit exactly once per affected owner-directed account.
INSERT OR IGNORE INTO staff_account_deletion_audit
  (id, branch_id, actor_profile_id, target_profile_id, action, reason, metadata, created_at)
SELECT
  'owner-reset-deletion-audit-' || target.id,
  (
    SELECT aa.branch_id FROM staff_access_audit aa
    WHERE aa.target_profile_id = target.id
      AND aa.action = 'account_deactivated'
      AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
    ORDER BY aa.created_at DESC, aa.id DESC
    LIMIT 1
  ),
  (
    SELECT aa.actor_profile_id FROM staff_access_audit aa
    WHERE aa.target_profile_id = target.id
      AND aa.action = 'account_deactivated'
      AND json_extract(aa.metadata, '$.operation') = 'owner_directed_account_reset'
    ORDER BY aa.created_at DESC, aa.id DESC
    LIMIT 1
  ),
  target.id,
  'account_deleted',
  'Owner-directed permanent account deletion; preserve ministry audit history.',
  json_object(
    'operation', 'owner_directed_account_deletion_reconciled',
    'credentials_removed', 1,
    'sessions_revoked', 1,
    'identity_anonymized', 1,
    'historical_references_preserved', 1
  ),
  COALESCE(target.deleted_at, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
FROM staff_profile target
WHERE target.deleted_at IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM staff_access_audit owner_audit
    WHERE owner_audit.target_profile_id = target.id
      AND owner_audit.action = 'account_deactivated'
      AND json_extract(owner_audit.metadata, '$.operation') = 'owner_directed_account_reset'
  );
