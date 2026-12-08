export interface ReminderPreparedStatement {
  bind(...values: unknown[]): ReminderPreparedStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
}

export interface ReminderDatabase {
  prepare(query: string): ReminderPreparedStatement;
  batch(statements: ReminderPreparedStatement[]): Promise<Array<{ success: boolean; meta?: { changes?: number } }>>;
}

export interface ReminderEnvironment {
  DB: ReminderDatabase;
}

interface DueFollowupRecipient {
  id: string;
  branch_id: string;
  recipient_user_id: string;
  due_at: string;
}

const MAX_REMINDERS_PER_INVOCATION = 50;

/**
 * Create one private in-app reminder per currently responsible staff member
 * for each due follow-up task. A direct task assignment targets one staff member;
 * a team assignment targets active Team Leaders with the team-scoped follow-up
 * read and update capability, so every notification recipient can open and act on the task.
 * When a contact has an explicit current owner, the task assignment must match
 * that owner. Contact handoffs move active tasks first; stale former owners are
 * therefore excluded from reminder selection and write-time revalidation.
 *
 * The idempotency key includes the task, exact due instant and recipient. A
 * reschedule or reassignment therefore has a new reminder identity, while
 * overlapping Cron invocations cannot duplicate the same recipient reminder.
 * No contact data or task notes are copied into the inbox.
 */
export async function processDueFollowupReminders(
  env: ReminderEnvironment,
  scheduledAt: number,
): Promise<{ due_tasks_found: number; notifications_created: number }> {
  if (!Number.isFinite(scheduledAt) || scheduledAt <= 0) {
    throw new Error("SCHEDULED_TIME_INVALID");
  }

  const now = new Date(scheduledAt).toISOString();
  const due = await env.DB.prepare(`
    WITH task_recipients AS (
      SELECT ft.id, ft.branch_id, ft.due_at,
             ft.assignee_user_id AS recipient_user_id
      FROM followup_task ft
      WHERE ft.assignee_user_id IS NOT NULL

      UNION

      SELECT ft.id, ft.branch_id, ft.due_at,
             member.auth_user_id AS recipient_user_id
      FROM followup_task ft
      JOIN team assigned_team
        ON assigned_team.id = ft.team_id
        AND assigned_team.branch_id = ft.branch_id
        AND assigned_team.is_active = 1
      JOIN staff_team_membership tm
        ON tm.team_id = assigned_team.id
        AND tm.branch_id = ft.branch_id
        AND tm.membership_role = 'leader'
        AND tm.revoked_at IS NULL
        AND datetime(tm.starts_at) <= datetime(?)
        AND (tm.ends_at IS NULL OR datetime(tm.ends_at) > datetime(?))
      JOIN staff_profile member
        ON member.id = tm.staff_profile_id
        AND member.account_status = 'active'
        AND member.deactivated_at IS NULL
      WHERE ft.team_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM staff_role_assignment team_leader_role
          JOIN role team_leader ON team_leader.id = team_leader_role.role_id
            AND team_leader.code = 'team_leader' AND team_leader.is_active = 1
          JOIN role_capability team_read_grant ON team_read_grant.role_id = team_leader.id
            AND team_read_grant.scope_mode = 'team'
          JOIN capability followup_read ON followup_read.id = team_read_grant.capability_id
            AND followup_read.code = 'followup.read' AND followup_read.is_active = 1
          JOIN role_capability team_update_grant ON team_update_grant.role_id = team_leader.id
            AND team_update_grant.scope_mode = team_read_grant.scope_mode
          JOIN capability followup_update ON followup_update.id = team_update_grant.capability_id
            AND followup_update.code = 'followup.update' AND followup_update.is_active = 1
          WHERE team_leader_role.staff_profile_id = member.id
            AND team_leader_role.branch_id = ft.branch_id
            AND team_leader_role.revoked_at IS NULL
            AND datetime(team_leader_role.starts_at) <= datetime(?)
            AND (team_leader_role.ends_at IS NULL OR datetime(team_leader_role.ends_at) > datetime(?))
        )
    )
    SELECT tr.id, tr.branch_id, tr.recipient_user_id, tr.due_at
    FROM task_recipients tr
    JOIN followup_task ft
      ON ft.id = tr.id AND ft.branch_id = tr.branch_id
    JOIN staff_profile recipient
      ON recipient.auth_user_id = tr.recipient_user_id
      AND recipient.account_status = 'active'
      AND recipient.deactivated_at IS NULL
    WHERE ft.status IN ('open', 'in_progress')
      AND ft.due_at IS NOT NULL
      AND datetime(ft.due_at) <= datetime(?)
      AND EXISTS (
        SELECT 1
        FROM staff_role_assignment a
        JOIN role r ON r.id = a.role_id AND r.is_active = 1
          JOIN role_capability followup_read_grant ON followup_read_grant.role_id = r.id
            AND followup_read_grant.scope_mode IN ('branch', 'team', 'assigned')
          JOIN capability followup_read ON followup_read.id = followup_read_grant.capability_id
            AND followup_read.code = 'followup.read' AND followup_read.is_active = 1
          JOIN role_capability followup_update_grant ON followup_update_grant.role_id = r.id
            AND followup_update_grant.scope_mode = followup_read_grant.scope_mode
          JOIN capability followup_update ON followup_update.id = followup_update_grant.capability_id
            AND followup_update.code = 'followup.update' AND followup_update.is_active = 1
        WHERE a.staff_profile_id = recipient.id
          AND a.branch_id = ft.branch_id
          AND a.revoked_at IS NULL
          AND datetime(a.starts_at) <= datetime(?)
          AND (a.ends_at IS NULL OR datetime(a.ends_at) > datetime(?))
      )
      AND NOT EXISTS (
        SELECT 1
        FROM contact_assignment current_owner
        WHERE current_owner.contact_id = ft.contact_id
          AND current_owner.branch_id = ft.branch_id
          AND datetime(current_owner.starts_at) <= datetime(?)
          AND (current_owner.ends_at IS NULL OR datetime(current_owner.ends_at) > datetime(?))
          AND COALESCE(current_owner.reason, '') <> 'Auto-assigned to the capturing staff member'
          AND NOT EXISTS (
            SELECT 1
            FROM contact_assignment_audit current_owner_audit
            WHERE current_owner_audit.assignment_id = current_owner.id
              AND current_owner_audit.action = 'assigned'
              AND current_owner_audit.reason = 'Auto-assigned to the capturing staff member'
          )
          AND (
            (current_owner.assignee_user_id IS NOT NULL
              AND (ft.assignee_user_id IS NULL OR current_owner.assignee_user_id <> ft.assignee_user_id))
            OR (current_owner.team_id IS NOT NULL
              AND (ft.team_id IS NULL OR current_owner.team_id <> ft.team_id))
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM staff_notification n
        WHERE n.idempotency_key =
          'followup-due:' || tr.id || ':' || tr.due_at || ':' || tr.recipient_user_id
      )
    ORDER BY datetime(tr.due_at) ASC, tr.id ASC, tr.recipient_user_id ASC
    LIMIT ${MAX_REMINDERS_PER_INVOCATION}
  `).bind(now, now, now, now, now, now, now, now, now).all<DueFollowupRecipient>();

  const recipients = due.results ?? [];
  if (recipients.length === 0) {
    return { due_tasks_found: 0, notifications_created: 0 };
  }

  const statements = recipients.map((item) => {
    const idempotencyKey = `followup-due:${item.id}:${item.due_at}:${item.recipient_user_id}`;
    return env.DB.prepare(`
      INSERT OR IGNORE INTO staff_notification
        (id, branch_id, recipient_user_id, category, title, body,
         target_type, target_id, idempotency_key, created_at)
      SELECT ?, ?, ?, 'system', 'Follow-up due',
             'A follow-up task is due. Open Follow-up to review it.',
             'followup_task', ?, ?, ?
      WHERE EXISTS (
        SELECT 1
        FROM followup_task ft
        JOIN staff_profile recipient
          ON recipient.auth_user_id = ?
          AND recipient.account_status = 'active'
          AND recipient.deactivated_at IS NULL
        WHERE ft.id = ?
          AND ft.branch_id = ?
          AND ft.due_at = ?
          AND ft.status IN ('open', 'in_progress')
          AND EXISTS (
            SELECT 1
            FROM staff_role_assignment a
            JOIN role r ON r.id = a.role_id AND r.is_active = 1
          JOIN role_capability followup_read_grant ON followup_read_grant.role_id = r.id
            AND followup_read_grant.scope_mode IN ('branch', 'team', 'assigned')
          JOIN capability followup_read ON followup_read.id = followup_read_grant.capability_id
            AND followup_read.code = 'followup.read' AND followup_read.is_active = 1
          JOIN role_capability followup_update_grant ON followup_update_grant.role_id = r.id
            AND followup_update_grant.scope_mode = followup_read_grant.scope_mode
          JOIN capability followup_update ON followup_update.id = followup_update_grant.capability_id
            AND followup_update.code = 'followup.update' AND followup_update.is_active = 1
            WHERE a.staff_profile_id = recipient.id
              AND a.branch_id = ft.branch_id
              AND a.revoked_at IS NULL
              AND datetime(a.starts_at) <= datetime(?)
              AND (a.ends_at IS NULL OR datetime(a.ends_at) > datetime(?))
          )
          AND (
            ft.assignee_user_id = recipient.auth_user_id
            OR (
              ft.team_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM team assigned_team
                JOIN staff_team_membership tm
                  ON tm.team_id = assigned_team.id
                  AND tm.branch_id = assigned_team.branch_id
                WHERE assigned_team.id = ft.team_id
                  AND assigned_team.branch_id = ft.branch_id
                  AND assigned_team.is_active = 1
                  AND tm.staff_profile_id = recipient.id
                  AND tm.membership_role = 'leader'
                  AND tm.revoked_at IS NULL
                  AND datetime(tm.starts_at) <= datetime(?)
                  AND EXISTS (
                    SELECT 1
                    FROM staff_role_assignment team_leader_role
                    JOIN role team_leader ON team_leader.id = team_leader_role.role_id
                      AND team_leader.code = 'team_leader' AND team_leader.is_active = 1
                    JOIN role_capability team_read_grant ON team_read_grant.role_id = team_leader.id
                      AND team_read_grant.scope_mode = 'team'
                    JOIN capability followup_read ON followup_read.id = team_read_grant.capability_id
                      AND followup_read.code = 'followup.read' AND followup_read.is_active = 1
                    JOIN role_capability team_update_grant ON team_update_grant.role_id = team_leader.id
                      AND team_update_grant.scope_mode = team_read_grant.scope_mode
                    JOIN capability followup_update ON followup_update.id = team_update_grant.capability_id
                      AND followup_update.code = 'followup.update' AND followup_update.is_active = 1
                    WHERE team_leader_role.staff_profile_id = recipient.id
                      AND team_leader_role.branch_id = ft.branch_id
                      AND team_leader_role.revoked_at IS NULL
                      AND datetime(team_leader_role.starts_at) <= datetime(?)
                      AND (team_leader_role.ends_at IS NULL OR datetime(team_leader_role.ends_at) > datetime(?))
                  )
                  AND (tm.ends_at IS NULL OR datetime(tm.ends_at) > datetime(?))
              )
            )
          )
          AND NOT EXISTS (
            SELECT 1
            FROM contact_assignment current_owner
            WHERE current_owner.contact_id = ft.contact_id
              AND current_owner.branch_id = ft.branch_id
              AND datetime(current_owner.starts_at) <= datetime(?)
              AND (current_owner.ends_at IS NULL OR datetime(current_owner.ends_at) > datetime(?))
              AND COALESCE(current_owner.reason, '') <> 'Auto-assigned to the capturing staff member'
              AND NOT EXISTS (
                SELECT 1
                FROM contact_assignment_audit current_owner_audit
                WHERE current_owner_audit.assignment_id = current_owner.id
                  AND current_owner_audit.action = 'assigned'
                  AND current_owner_audit.reason = 'Auto-assigned to the capturing staff member'
              )
              AND (
                (current_owner.assignee_user_id IS NOT NULL
                  AND (ft.assignee_user_id IS NULL OR current_owner.assignee_user_id <> ft.assignee_user_id))
                OR (current_owner.team_id IS NOT NULL
                  AND (ft.team_id IS NULL OR current_owner.team_id <> ft.team_id))
              )
          )
      )
    `).bind(
      crypto.randomUUID(),
      item.branch_id,
      item.recipient_user_id,
      item.id,
      idempotencyKey,
      now,
      item.recipient_user_id,
      item.id,
      item.branch_id,
      item.due_at,
      now,
      now,
      now,
      now,
      now,
      now,
      now,
      now,
    );
  });

  const results = await env.DB.batch(statements);
  if (results.length !== statements.length || results.some((result) => !result.success)) {
    throw new Error("SCHEDULED_FOLLOWUP_NOTIFICATION_BATCH_FAILED");
  }

  return {
    due_tasks_found: new Set(recipients.map((item) => item.id)).size,
    notifications_created: results.reduce((count, result) => count + (result.meta?.changes ?? 0), 0),
  };
}
