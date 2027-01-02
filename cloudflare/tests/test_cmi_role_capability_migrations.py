import re
import sqlite3
import unittest
from pathlib import Path


MIGRATIONS = Path(__file__).resolve().parents[1] / "migrations"


class CmiRoleCapabilityMigrationTests(unittest.TestCase):
    """Replay the complete D1 chain and assert the owner-approved six-role grants."""

    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys = ON")
        for migration in sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql")):
            try:
                self.db.executescript(migration.read_text(encoding="utf-8"))
            except sqlite3.Error as error:
                diagnostics = {
                    "schema": self.db.execute("SELECT schema_version, environment FROM app_meta").fetchone(),
                    "roles": self.db.execute("SELECT COUNT(*) FROM role").fetchone()[0],
                    "grants": self.db.execute("SELECT COUNT(*) FROM role_capability").fetchone()[0],
                    "capabilities": self.db.execute("SELECT COUNT(*) FROM capability").fetchone()[0],
                    "active_capabilities": self.db.execute("SELECT COUNT(*) FROM capability WHERE is_active = 1").fetchone()[0],
                }
                raise AssertionError(f"Migration {migration.name} failed: {error}; state={diagnostics}") from error

    def tearDown(self):
        self.db.close()

    def role_codes(self):
        return {
            row[0] for row in self.db.execute(
                "SELECT code FROM role WHERE is_active = 1"
            )
        }

    def grants(self, role_code):
        return {
            (row[0], row[1]) for row in self.db.execute(
                """
                SELECT c.code, rc.scope_mode
                FROM role_capability rc
                JOIN role r ON r.id = rc.role_id
                JOIN capability c ON c.id = rc.capability_id
                WHERE r.code = ? AND r.is_active = 1 AND c.is_active = 1
                """,
                (role_code,),
            )
        }

    def test_full_migration_chain_reaches_schema_64(self):
        self.assertEqual(
            self.db.execute(
                "SELECT schema_version, environment FROM app_meta WHERE id = 1"
            ).fetchone(),
            (64, "non-production"),
        )
        self.assertEqual(
            self.role_codes(),
            {
                "admin_pastor",
                "coordinator",
                "team_leader",
                "field_worker",
                "follow_up_volunteer",
                "prayer_intercessor",
            },
        )


    def test_team_handover_contact_exception_requires_matching_destination_assignment(self):
        trigger = self.db.execute(
            "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='team_deactivation_active_contact_assignments_guard'"
        ).fetchone()[0]
        self.assertIn("destination_assignment", trigger)
        self.assertIn(
            "destination_assignment.team_id = json_extract(handover.metadata, '$.target_team_id')",
            trigger,
        )
        self.assertIn("destination_assignment.starts_at = handover.created_at", trigger)
        self.assertIn("destination_assignment.ends_at IS NULL", trigger)
        self.assertIn("TEAM_HANDOVER_TARGET_NOT_ACTIVE", trigger)
        self.assertIn("destination_team.is_active = 1", trigger)
        self.assertIn("destination_team.branch_id = OLD.branch_id", trigger)

    def _seed_soft_delete_team(self, suffix):
        now = "2026-12-15T00:00:00.000Z"
        church_id = "soft-delete-church-" + suffix
        branch_id = "soft-delete-branch-" + suffix
        staff_id = "soft-delete-staff-" + suffix
        auth_id = "soft-delete-user-" + suffix
        team_id = "soft-delete-team-" + suffix
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Soft Delete Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,created_at,updated_at) VALUES(?,?,?,?,?)",
            (branch_id, church_id, "Soft Delete Branch", now, now),
        )
        self.db.execute(
            'INSERT INTO "user"(id,name,email,emailVerified,createdAt,updatedAt) VALUES(?,?,?,?,?,?)',
            (auth_id, "Deletion Admin", auth_id + "@example.test", 1, 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,account_status,created_at,updated_at,must_change_password)
               VALUES(?,?,?,'active',?,?,0)""",
            (staff_id, auth_id, "Deletion Admin", now, now),
        )
        self.db.execute(
            """INSERT INTO team(id,branch_id,name,description,is_active,created_at,updated_at)
               VALUES(?,?,?,NULL,1,?,?)""",
            (team_id, branch_id, "Removable Team " + suffix, now, now),
        )
        return team_id, branch_id, staff_id, now

    def test_team_soft_delete_hides_directory_row_but_preserves_the_historical_record(self):
        team_id, branch_id, staff_id, now = self._seed_soft_delete_team("empty")
        self.db.execute(
            """UPDATE team SET is_active=0,deleted_at=?,deleted_by_profile_id=?,updated_at=?
               WHERE id=? AND branch_id=?""",
            (now, staff_id, now, team_id, branch_id),
        )
        row = self.db.execute(
            "SELECT is_active,deleted_at,deleted_by_profile_id FROM team WHERE id=? AND branch_id=?",
            (team_id, branch_id),
        ).fetchone()
        self.assertEqual(row, (0, now, staff_id))
        self.assertEqual(
            self.db.execute(
                "SELECT COUNT(*) FROM team WHERE id=? AND branch_id=? AND deleted_at IS NULL",
                (team_id, branch_id),
            ).fetchone()[0],
            0,
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM team WHERE id=? AND branch_id=?", (team_id, branch_id)).fetchone()[0],
            1,
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "TEAM_DELETED_RECORD_IMMUTABLE"):
            self.db.execute("UPDATE team SET name='Restored Team' WHERE id=?", (team_id,))

    def test_team_soft_delete_contains_guards_for_active_members_and_open_responsibilities(self):
        trigger = self.db.execute(
            "SELECT sql FROM sqlite_master WHERE type='trigger' AND name='team_soft_delete_guard'"
        ).fetchone()[0]
        for code in (
            "TEAM_DELETE_HAS_ACTIVE_MEMBERS",
            "TEAM_DELETE_HAS_ACTIVE_CONTACT_ASSIGNMENTS",
            "TEAM_DELETE_HAS_ACTIVE_FOLLOWUP_TASKS",
            "TEAM_DELETE_HAS_ACTIVE_EVENT_ASSIGNMENTS",
        ):
            self.assertIn(code, trigger)
        self.assertIn("FROM staff_team_membership", trigger)
        self.assertIn("FROM contact_assignment", trigger)
        self.assertIn("FROM followup_task", trigger)
        self.assertIn("FROM event_team_assignment", trigger)

    def test_manual_followup_task_creation_is_limited_to_supervisory_roles(self):
        create_capabilities = {"followup.task.create", "followup.create"}
        for role in ("admin_pastor", "coordinator"):
            self.assertTrue(
                {(code, scope) for code, scope in self.grants(role) if code in create_capabilities} >=
                {( "followup.task.create", "branch"), ("followup.create", "branch")},
                f"{role} must retain branch-scoped task creation",
            )
        self.assertTrue(
            {(code, scope) for code, scope in self.grants("team_leader") if code in create_capabilities} >=
            {("followup.task.create", "team"), ("followup.create", "team")},
            "Team Leaders retain team-scoped task creation",
        )

        for role in ("field_worker", "follow_up_volunteer", "prayer_intercessor"):
            self.assertFalse(
                {code for code, _scope in self.grants(role)} & create_capabilities,
                f"{role} must not receive manual task-creation grants",
            )

        # Removing task creation must not remove the operational ability to
        # open and update work that a supervisor has already assigned.
        for role in ("field_worker", "follow_up_volunteer"):
            grants = self.grants(role)
            self.assertIn(("followup.task.read.scoped", "assigned"), grants)
            self.assertIn(("followup.task.update.scoped", "assigned"), grants)
            self.assertFalse(any(code in {"followup.task.assign.scoped", "followup.assign"} for code, _ in grants))


    def test_contact_detail_grants_are_scoped_and_followup_volunteers_cannot_read_notes(self):
        expected_detail_scopes = {
            "admin_pastor": "branch",
            "coordinator": "branch",
            "team_leader": "team",
            "field_worker": "assigned",
            "follow_up_volunteer": "assigned",
        }
        for role, scope in expected_detail_scopes.items():
            self.assertIn(
                ("contacts.contact_details.read", scope),
                self.grants(role),
                f"{role} must receive contact detail access only at its approved scope",
            )
        self.assertFalse(
            any(code == "contacts.contact_details.read" for code, _scope in self.grants("prayer_intercessor")),
            "Prayer Intercessors must not receive visitor identity access",
        )

        expected_capture_scopes = {
            "admin_pastor": "branch",
            "coordinator": "branch",
            "team_leader": "team",
            "field_worker": "assigned",
        }
        for role, scope in expected_capture_scopes.items():
            self.assertIn(
                ("contact.identity.capture", scope), self.grants(role),
                f"{role} must capture phone/email only within {scope} scope",
            )
        for role in ("follow_up_volunteer", "prayer_intercessor"):
            self.assertFalse(
                any(code == "contact.identity.capture" for code, _scope in self.grants(role)),
                f"{role} must not receive phone/email capture access",
            )
        self.assertEqual(
            {scope for code, scope in self.grants("admin_pastor") if code == "contact.identity.update.scoped"},
            {"branch"},
        )
        for role in ("coordinator", "team_leader", "field_worker", "follow_up_volunteer", "prayer_intercessor"):
            self.assertFalse(
                any(code == "contact.identity.update.scoped" for code, _scope in self.grants(role)),
                f"{role} must not inherit Admin/Pastor identity-update permission",
            )

        volunteer_grants = self.grants("follow_up_volunteer")
        for forbidden in ("contact.note.create", "contact.note.read.scoped", "contacts.note.create"):
            self.assertFalse(
                any(code == forbidden for code, _scope in volunteer_grants),
                f"Follow-up Volunteers must not receive {forbidden}",
            )
        self.assertIn(("contacts.interaction.create", "assigned"), volunteer_grants)
        self.assertIn(("followup.read", "assigned"), volunteer_grants)
        self.assertIn(("followup.update", "assigned"), volunteer_grants)

    def test_permanent_assignment_deletion_keeps_history_and_allows_unassigned_tasks(self):
        self.assertEqual(
            self.db.execute("SELECT schema_version FROM app_meta WHERE id=1").fetchone()[0],
            64,
        )

        for table in ("contact_assignment_audit", "contact_followup_report"):
            foreign_tables = {
                row[2] for row in self.db.execute(f"PRAGMA foreign_key_list({table})")
            }
            self.assertNotIn("contact_assignment", foreign_tables, table)

        event_foreign_tables = {
            row[2] for row in self.db.execute("PRAGMA foreign_key_list(followup_task_event)")
        }
        self.assertIn("followup_task", event_foreign_tables)
        self.assertNotIn("followup_task_schema55", event_foreign_tables)

        task_definition = self.db.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='followup_task'"
        ).fetchone()[0]
        self.assertIn("assignee_user_id IS NULL OR team_id IS NULL", task_definition)

        trigger_names = {
            row[0] for row in self.db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger'"
            )
        }
        for trigger in (
            "contact_assignment_audit_insert",
            "contact_assignment_audit_end",
            "contact_assignment_audit_no_update",
            "contact_assignment_audit_no_delete",
            "contact_assignment_deletion_audit_no_update",
            "contact_assignment_deletion_audit_no_delete",
            "followup_task_assignment_removal_audit_no_update",
            "followup_task_assignment_removal_audit_no_delete",
            "contact_assignment_delete_guard",
            "contact_followup_report_no_update",
            "contact_followup_report_no_delete",
        ):
            self.assertIn(trigger, trigger_names)

        self.db.execute("PRAGMA foreign_keys = OFF")
        try:
            self.db.execute(
                """INSERT INTO followup_task
                   (id,contact_id,branch_id,created_by,status,created_at,updated_at)
                   VALUES ('unassigned-task','contact-x','branch-x','staff-x',
                           'open','2026-12-10T10:00:00.000Z','2026-12-10T10:00:00.000Z')"""
            )
            with self.assertRaisesRegex(sqlite3.IntegrityError, "CHECK constraint failed"):
                self.db.execute(
                    """INSERT INTO followup_task
                       (id,contact_id,branch_id,assignee_user_id,team_id,created_by,status,created_at,updated_at)
                       VALUES ('double-owner-task','contact-x','branch-x','staff-x','team-x',
                               'staff-x','open','2026-12-10T10:00:00.000Z','2026-12-10T10:00:00.000Z')"""
                )
        finally:
            self.db.execute("PRAGMA foreign_keys = ON")

    def test_deleted_staff_profile_is_anonymized_and_cannot_be_reactivated(self):
        self.db.execute(
            "INSERT INTO church (id,name,created_at,updated_at) VALUES ('delete-church','Deletion Test','2026-01-01','2026-01-01')"
        )
        self.db.execute(
            "INSERT INTO branch (id,church_id,name,created_at,updated_at) VALUES ('delete-branch','delete-church','Main','2026-01-01','2026-01-01')"
        )
        for user_id, name, email, profile_id in (
            ('delete-actor-user','Authorised Admin','admin-delete@example.test','delete-actor'),
            ('delete-target-user','Staff Member','target-delete@example.test','delete-target'),
        ):
            self.db.execute(
                'INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)',
                (user_id,name,email,1,1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,email,account_status,created_at,updated_at)
                   VALUES (?,?,?,?,'active','2026-01-01','2026-01-01')""",
                (profile_id,user_id,name,email),
            )

        with self.assertRaisesRegex(sqlite3.IntegrityError, "STAFF_DELETION_ANONYMIZATION_REQUIRED"):
            self.db.execute(
                "UPDATE staff_profile SET deleted_at='2026-01-02' WHERE id='delete-target'"
            )

        # The Worker uses one authorised D1 batch. Drop only the SQL permission
        # trigger here to isolate the tombstone invariants from role fixture setup.
        self.db.execute("DROP TRIGGER staff_profile_account_status_authorize")
        self.db.execute(
            """UPDATE staff_profile
               SET account_status='inactive',deactivated_at='2026-01-02',
                   account_status_changed_by='delete-actor',
                   account_status_changed_branch_id='delete-branch',
                   account_status_reason='Approved permanent staff deletion',
                   deleted_at='2026-01-02',deleted_by_profile_id='delete-actor',
                   deletion_branch_id='delete-branch',
                   full_name='Deleted staff member',email=NULL,phone_e164=NULL,
                   last_active_at=NULL,must_change_password=0,
                   password_setup_expires_at=NULL,password_changed_at=NULL,
                   updated_at='2026-01-02'
               WHERE id='delete-target'"""
        )
        anonymized = self.db.execute(
            "SELECT full_name,email,phone_e164,account_status,deleted_at FROM staff_profile WHERE id='delete-target'"
        ).fetchone()
        self.assertEqual(anonymized, ('Deleted staff member',None,None,'inactive','2026-01-02'))
        with self.assertRaisesRegex(sqlite3.IntegrityError, "STAFF_ACCOUNT_PERMANENTLY_DELETED"):
            self.db.execute(
                "UPDATE staff_profile SET account_status='active',deactivated_at=NULL WHERE id='delete-target'"
            )

    def test_staff_account_deletion_audit_is_append_only(self):
        self.db.execute(
            "INSERT INTO church (id,name,created_at,updated_at) VALUES ('audit-delete-church','Audit Test','2026-01-01','2026-01-01')"
        )
        self.db.execute(
            "INSERT INTO branch (id,church_id,name,created_at,updated_at) VALUES ('audit-delete-branch','audit-delete-church','Main','2026-01-01','2026-01-01')"
        )
        for user_id, name, email, profile_id in (
            ('audit-delete-actor-user','Audit Actor','audit-delete-actor@example.test','audit-delete-actor'),
            ('audit-delete-target-user','Deleted staff member','deleted+audit-delete@example.invalid','audit-delete-target'),
        ):
            self.db.execute(
                'INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)',
                (user_id,name,email,1,1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,account_status,created_at,updated_at)
                   VALUES (?,?,?,'active','2026-01-01','2026-01-01')""",
                (profile_id,user_id,name),
            )
        self.db.execute(
            """INSERT INTO staff_account_deletion_audit
               (id,branch_id,actor_profile_id,target_profile_id,action,reason,metadata,created_at)
               VALUES ('delete-audit-1','audit-delete-branch','audit-delete-actor',
                       'audit-delete-target','account_deleted','Approved account deletion',
                       '{"credentials_removed":true}','2026-01-02')"""
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "STAFF_ACCOUNT_DELETION_AUDIT_APPEND_ONLY"):
            self.db.execute("UPDATE staff_account_deletion_audit SET reason='Tampered' WHERE id='delete-audit-1'")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "STAFF_ACCOUNT_DELETION_AUDIT_APPEND_ONLY"):
            self.db.execute("DELETE FROM staff_account_deletion_audit WHERE id='delete-audit-1'")

    def test_sms_sandbox_permission_is_limited_to_admin_and_coordinator(self):
        expected = {("sms.sandbox.test", "branch")}
        self.assertEqual(self.grants("admin_pastor") & expected, expected)
        self.assertEqual(self.grants("coordinator") & expected, expected)
        for role in ("team_leader", "field_worker", "follow_up_volunteer", "prayer_intercessor"):
            self.assertFalse(self.grants(role) & expected)

        granted_sms = {
            row[0]
            for row in self.db.execute(
                """
                SELECT DISTINCT c.code FROM role_capability rc
                JOIN capability c ON c.id=rc.capability_id
                WHERE c.code LIKE 'sms.%'
                """
            )
        }
        self.assertLessEqual(granted_sms, {"sms.sandbox.test"})
        self.assertEqual(
            self.db.execute(
                """SELECT COUNT(*) FROM role_capability rc
                   JOIN capability c ON c.id=rc.capability_id
                   WHERE c.code IN ('sms.dispatch','sms.bulk.send',
                                    'sms.individual.send.scoped',
                                    'sms.campaign.send.scoped','sms.provider.configure',
                                    'sms.automation.configure')"""
            ).fetchone()[0],
            0,
            "Live and automated SMS capability grants must remain absent",
        )

    def test_arkesel_delivery_callback_table_is_minimal_and_append_only(self):
        columns = {
            row[1] for row in self.db.execute("PRAGMA table_info(sms_sandbox_delivery_callback)")
        }
        self.assertEqual(columns, {
            "callback_id", "payload_fingerprint", "branch_id", "actor_profile_id",
            "provider_message_id", "delivery_status", "provider_timestamp", "received_at",
        })
        self.assertNotIn("recipient", columns)
        self.assertNotIn("message", columns)
        trigger_names = {
            row[0] for row in self.db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='sms_sandbox_delivery_callback'"
            )
        }
        self.assertIn("sms_sandbox_delivery_callback_no_update", trigger_names)
        self.assertIn("sms_sandbox_delivery_callback_no_delete", trigger_names)

    def test_sms_sandbox_audit_is_append_only_and_stores_no_message_body(self):
        columns = {
            row[1] for row in self.db.execute("PRAGMA table_info(sms_sandbox_test_audit)")
        }
        self.assertNotIn("message", columns)
        self.assertNotIn("recipient", columns)
        self.assertIn("recipient_masked", columns)
        trigger_names = {
            row[0] for row in self.db.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='sms_sandbox_test_audit'"
            )
        }
        self.assertIn("sms_sandbox_test_audit_no_update", trigger_names)
        self.assertIn("sms_sandbox_test_audit_no_delete", trigger_names)

    def test_sms_sandbox_rate_limit_is_branch_and_actor_scoped_and_capped_at_five(self):
        columns = {
            row[1] for row in self.db.execute("PRAGMA table_info(sms_sandbox_test_rate_limit)")
        }
        self.assertEqual(
            columns,
            {"branch_id", "actor_profile_id", "window_started_at", "attempt_count", "updated_at"},
        )
        definition = self.db.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='sms_sandbox_test_rate_limit'"
        ).fetchone()[0]
        self.assertIn("BETWEEN 1 AND 5", definition)
        primary_key = {
            row[1]: row[5] for row in self.db.execute("PRAGMA table_info(sms_sandbox_test_rate_limit)")
        }
        self.assertEqual(primary_key["branch_id"], 1)
        self.assertEqual(primary_key["actor_profile_id"], 2)


    def test_removed_module_capabilities_are_inactive_but_history_is_preserved(self):
        retired = {
            "announcement.create.scoped",
            "announcement.publish.scoped",
            "announcement.read.scoped",
            "announcements.manage",
            "announcements.read",
            "area.manage",
            "area.read",
            "calendar.manage.scoped",
            "calendar.read.scoped",
            "calendar.manage",
            "calendar.read",
            "content.manage.draft",
            "content.publish",
            "content.manage",
            "report.export.scoped",
            "report.read.scoped",
            "report.review.scoped",
            "report.submit.scoped",
        }
        rows = {
            row[0]: row[1]
            for row in self.db.execute(
                "SELECT code, is_active FROM capability WHERE code IN (" +
                ",".join("?" for _ in retired) + ")",
                tuple(sorted(retired)),
            )
        }
        self.assertEqual(set(rows), retired)
        self.assertTrue(all(active == 0 for active in rows.values()))

        historical_grants = self.db.execute(
            """
            SELECT COUNT(*)
            FROM role_capability rc
            JOIN capability c ON c.id = rc.capability_id
            WHERE c.code IN (""" + ",".join("?" for _ in retired) + ")",
            tuple(sorted(retired)),
        ).fetchone()[0]
        self.assertGreater(historical_grants, 0)

        retained = {
            "event.read.scoped",
            "event.manage.scoped",
            "event.checkin.scoped",
            "event.closeout.submit",
            "event.closeout.review",
            "team.read",
            "team.manage",
        }
        active_retained = {
            row[0]
            for row in self.db.execute(
                "SELECT code FROM capability WHERE is_active = 1 AND code IN (" +
                ",".join("?" for _ in retained) + ")",
                tuple(sorted(retained)),
            )
        }
        self.assertEqual(active_retained, retained)
        self.assertEqual(len(self.role_codes()), 6)

    def test_branch_admin_can_deactivate_audited_staff_profile_without_active_role(self):
        now = "2026-11-23T12:00:00.000Z"
        church_id = "orphan-deactivation-church"
        branch_id = "orphan-deactivation-branch"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Deactivation Test Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,timezone,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (branch_id, church_id, "Deactivation Test Branch", "Africa/Accra", now, now),
        )
        self.db.execute(
            'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
            ("orphan-admin-user", "Admin", "orphan-admin@example.test", 1, None, 1, 1),
        )
        self.db.execute(
            'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
            ("orphan-target-user", "Test Member", "orphan-target@example.test", 1, None, 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password)
               VALUES('orphan-admin-profile','orphan-admin-user','Admin','orphan-admin@example.test','active',?,?,0)""",
            (now, now),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password)
               VALUES('orphan-target-profile','orphan-target-user','Test Member','orphan-target@example.test','active',?,?,1)""",
            (now, now),
        )
        admin_role_id = self.db.execute(
            "SELECT id FROM role WHERE code='admin_pastor'"
        ).fetchone()[0]
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES('orphan-admin-assignment','orphan-admin-profile',?,?,'orphan-admin-profile',?,?)""",
            (admin_role_id, branch_id, now, now),
        )
        # The target has a verified branch history but no current assignment.
        self.db.execute(
            """INSERT INTO staff_access_audit
               (id,branch_id,actor_profile_id,target_profile_id,action,reason,metadata,created_at)
               VALUES(?,?,?,?,?,?,?,?)""",
            ("orphan-target-history", branch_id, "orphan-admin-profile",
             "orphan-target-profile", "account_created", "Created for controlled onboarding test",
             "{}", now),
        )
        self.db.execute(
            """INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId)
               VALUES('orphan-target-session',9999999999,'orphan-target-session-token',1,1,'orphan-target-user')"""
        )
        self.db.execute(
            """UPDATE staff_profile
               SET account_status='inactive',deactivated_at=?,
                   account_status_changed_by='orphan-admin-profile',
                   account_status_changed_branch_id=?,
                   account_status_reason='Owner-directed removal of test login',
                   updated_at=?
               WHERE id='orphan-target-profile'""",
            (now, branch_id, now),
        )
        self.assertEqual(
            self.db.execute("SELECT account_status FROM staff_profile WHERE id='orphan-target-profile'").fetchone()[0],
            "inactive",
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM session WHERE userId='orphan-target-user'").fetchone()[0],
            0,
        )
        self.assertEqual(
            self.db.execute("""SELECT COUNT(*) FROM staff_account_audit
                               WHERE target_profile_id='orphan-target-profile' AND action='account_deactivated'""").fetchone()[0],
            1,
        )
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_contact_assignment_can_be_ended_early_for_team_handoff(self):
        now = "2026-11-23T12:00:00.000Z"
        transition_at = "2026-11-23T12:00:01.000Z"
        future_end = "2026-11-26T12:00:00.000Z"
        church_id = "handoff-church"
        branch_id = "handoff-branch"
        admin_user_id = "handoff-admin-user"
        worker_user_id = "handoff-worker-user"
        admin_profile_id = "handoff-admin-profile"
        worker_profile_id = "handoff-worker-profile"
        contact_id = "handoff-contact"
        assignment_id = "handoff-existing-assignment"
        team_id = "handoff-team"

        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Handoff Test Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,timezone,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (branch_id, church_id, "Handoff Test Branch", "Africa/Accra", now, now),
        )
        for user_id, name, email in (
            (admin_user_id, "Admin", "handoff-admin@example.test"),
            (worker_user_id, "Field Worker", "handoff-worker@example.test"),
        ):
            self.db.execute(
                'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
                (user_id, name, email, 1, None, 1, 1),
            )
        for profile_id, user_id, name, email in (
            (admin_profile_id, admin_user_id, "Admin", "handoff-admin@example.test"),
            (worker_profile_id, worker_user_id, "Field Worker", "handoff-worker@example.test"),
        ):
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password)
                   VALUES(?,?,?,?, 'active',?,?,0)""",
                (profile_id, user_id, name, email, now, now),
            )
        admin_role_id = self.db.execute(
            "SELECT id FROM role WHERE code='admin_pastor'"
        ).fetchone()[0]
        worker_role_id = self.db.execute(
            "SELECT id FROM role WHERE code='field_worker'"
        ).fetchone()[0]
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES('handoff-admin-role',?,?,?, ?,?,?)""",
            (admin_profile_id, admin_role_id, branch_id, admin_profile_id, now, now),
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES('handoff-worker-role',?,?,?, ?,?,?)""",
            (worker_profile_id, worker_role_id, branch_id, admin_profile_id, now, now),
        )
        self.db.execute(
            "INSERT INTO team(id,branch_id,name,created_at,updated_at) VALUES(?,?,?,?,?)",
            (team_id, branch_id, "Follow-up Team", now, now),
        )
        self.db.execute(
            """INSERT INTO contact(id,branch_id,first_name,last_name,created_at,updated_at)
               VALUES(?,?,?,?,?,?)""",
            (contact_id, branch_id, "Handoff", "Contact", now, now),
        )
        self.db.execute(
            """INSERT INTO contact_assignment
               (id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,starts_at,ends_at,reason,created_at)
               VALUES(?,?,?,?,NULL,?,?,?,?,?)""",
            (assignment_id, contact_id, branch_id, worker_user_id, admin_user_id,
             now, future_end, "Initial field-worker assignment", now),
        )

        self.db.execute(
            """UPDATE contact_assignment
               SET ends_at=?,ended_by=?,reason=?
               WHERE id=?""",
            (transition_at, admin_user_id, "Early handoff to the ministry team", assignment_id),
        )
        ended = self.db.execute(
            "SELECT ends_at,ended_by,reason FROM contact_assignment WHERE id=?",
            (assignment_id,),
        ).fetchone()
        self.assertEqual(ended, (transition_at, admin_user_id, "Early handoff to the ministry team"))
        self.assertEqual(
            self.db.execute(
                "SELECT action FROM contact_assignment_audit WHERE assignment_id=? ORDER BY created_at DESC LIMIT 1",
                (assignment_id,),
            ).fetchone()[0],
            "ended_early",
        )

        self.db.execute(
            """INSERT INTO contact_assignment
               (id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,starts_at,reason,created_at)
               VALUES('handoff-team-assignment',?,?,NULL,?,?,?,?,?)""",
            (contact_id, branch_id, team_id, admin_user_id, transition_at,
             "Transferred to the follow-up team", transition_at),
        )
        self.assertEqual(
            self.db.execute(
                "SELECT COUNT(*) FROM contact_assignment WHERE contact_id=? AND team_id=? AND ends_at IS NULL",
                (contact_id, team_id),
            ).fetchone()[0],
            1,
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_ASSIGNMENT_ALREADY_ENDED"):
            self.db.execute(
                "UPDATE contact_assignment SET ends_at=? WHERE id=?",
                ("2026-11-27T12:00:00.000Z", assignment_id),
            )

    def test_owner_directed_staff_cleanup_permanently_deletes_only_audited_identities(self):
        now = "2026-11-24T12:00:00.000Z"
        church_id = "owner-cleanup-church"
        branch_id = "owner-cleanup-branch"
        old_reason = "Owner-directed removal of login access; preserve ministry history."
        deletion_reason = "Owner-directed permanent account deletion; preserve ministry audit history."
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Owner Cleanup Test Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,timezone,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (branch_id, church_id, "Owner Cleanup Test Branch", "Africa/Accra", now, now),
        )
        identities = [
            ("cleanup-admin-user", "cleanup-admin-profile", "Admin", "cleanup-admin@example.test", 0),
            ("cleanup-orphan-user", "cleanup-orphan-profile", "Orphan Member", "cleanup-orphan@example.test", 1),
            ("cleanup-inactive-user", "cleanup-inactive-profile", "Inactive Leader", "cleanup-inactive@example.test", 1),
            ("cleanup-unrelated-user", "cleanup-unrelated-profile", "Unrelated Pending", "cleanup-unrelated@example.test", 1),
        ]
        for user_id, profile_id, name, email, must_change in identities:
            self.db.execute(
                'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
                (user_id, name, email, 1, None, 1, 1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,email,account_status,created_at,updated_at,
                    must_change_password,password_setup_expires_at)
                   VALUES(?,?,?,?, 'active',?,?,?,'2000-01-01T00:00:00.000Z')""",
                (profile_id, user_id, name, email, now, now, must_change),
            )

        admin_role_id = self.db.execute("SELECT id FROM role WHERE code='admin_pastor'").fetchone()[0]
        leader_role_id = self.db.execute("SELECT id FROM role WHERE code='team_leader'").fetchone()[0]
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES('cleanup-admin-assignment','cleanup-admin-profile',?,?,'cleanup-admin-profile','2000-01-01T00:00:00.000Z',?)""",
            (admin_role_id, branch_id, now),
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at,reason)
               VALUES('cleanup-inactive-assignment','cleanup-inactive-profile',?,?,'cleanup-admin-profile','2000-01-01T00:00:00.000Z',?,
                      'Previously approved team leader assignment restored during account reactivation.')""",
            (leader_role_id, branch_id, now),
        )
        self.db.execute(
            """UPDATE staff_profile
               SET account_status='inactive',deactivated_at=?,
                   account_status_changed_by='cleanup-admin-profile',
                   account_status_changed_branch_id=?,
                   account_status_reason=?,updated_at=?
               WHERE id='cleanup-inactive-profile'""",
            (now, branch_id, old_reason, now),
        )
        for audit_id, target_id in [
            ("cleanup-orphan-owner-audit", "cleanup-orphan-profile"),
            ("cleanup-inactive-owner-audit", "cleanup-inactive-profile"),
        ]:
            self.db.execute(
                """INSERT INTO staff_access_audit
                   (id,branch_id,actor_profile_id,target_profile_id,action,reason,metadata,created_at)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (audit_id, branch_id, "cleanup-admin-profile", target_id, "account_deactivated",
                 old_reason, '{"operation":"owner_directed_account_reset","identity_anonymized":true}', now),
            )

        for user_id in ("cleanup-orphan-user", "cleanup-inactive-user"):
            self.db.execute(
                "INSERT INTO account(id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES(?,?,'credential',?,?,1,1)",
                (user_id + ":credential", user_id, user_id, "synthetic-bcrypt-hash"),
            )
            self.db.execute(
                """INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId)
                   VALUES(?,9999999999,?,1,1,?)""",
                (user_id + ":session", user_id + ":opaque-session", user_id),
            )
            email = user_id.replace("-user", "") + "@example.test"
            self.db.execute(
                """INSERT INTO verification(id,identifier,value,expiresAt,createdAt,updatedAt)
                   VALUES(?,?,?,9999999999,1,1)""",
                (user_id + ":verification", email, "one-time-token"),
            )

        self.db.execute(
            """INSERT INTO staff_invitation
               (id,branch_id,invited_by,email,full_name,phone_e164,role_id,token_hash,expires_at,
                status,accepted_at,accepted_user_id,accepted_profile_id,revoked_at,revoked_by,
                reason,created_at,updated_at)
               VALUES('cleanup-inactive-invitation',?,'cleanup-admin-profile','accepted-invite@example.test',
                'Inactive Leader',NULL,?,NULL,'2026-12-01T00:00:00.000Z','accepted',
                '2026-11-20T12:00:00.000Z','cleanup-inactive-user','cleanup-inactive-profile',
                NULL,NULL,'Accepted during controlled cleanup test',?,?)""",
            (branch_id, leader_role_id, now, now),
        )
        self.db.execute(
            """INSERT INTO staff_password_reset_request
               (id,target_profile_id,branch_id,email_normalized,email_fingerprint,ip_fingerprint,
                status,requested_at,expires_at)
               VALUES('cleanup-reset-request','cleanup-orphan-profile',?,'cleanup-orphan@example.test',
                ?,?,'pending',?,?)""",
            (branch_id, "a" * 64, "b" * 64, now, "2026-12-01T00:00:00.000Z"),
        )

        script = (Path(__file__).resolve().parents[1] / "scripts" /
                  "reconcile_owner_directed_staff_cleanup.sql").read_text(encoding="utf-8")
        self.db.executescript(script)
        first_tombstones = self.db.execute(
            'SELECT email FROM "user" WHERE id IN (\'cleanup-orphan-user\',\'cleanup-inactive-user\') ORDER BY id'
        ).fetchall()
        first_invitations = self.db.execute(
            "SELECT email FROM staff_invitation WHERE id='cleanup-inactive-invitation'"
        ).fetchone()
        self.db.executescript(script)
        self.assertEqual(
            self.db.execute(
                'SELECT email FROM "user" WHERE id IN (\'cleanup-orphan-user\',\'cleanup-inactive-user\') ORDER BY id'
            ).fetchall(),
            first_tombstones,
        )
        self.assertEqual(
            self.db.execute(
                "SELECT email FROM staff_invitation WHERE id='cleanup-inactive-invitation'"
            ).fetchone(),
            first_invitations,
        )

        for profile_id in ("cleanup-orphan-profile", "cleanup-inactive-profile"):
            self.assertEqual(
                self.db.execute(
                    "SELECT account_status,full_name,email,phone_e164,must_change_password,deleted_at IS NOT NULL FROM staff_profile WHERE id=?",
                    (profile_id,),
                ).fetchone(),
                ("inactive", "Deleted staff member", None, None, 0, 1),
            )
        self.assertEqual(
            self.db.execute("""SELECT COUNT(*) FROM staff_account_deletion_audit
                               WHERE target_profile_id IN ('cleanup-orphan-profile','cleanup-inactive-profile')
                                 AND action='account_deleted'
                                 AND json_extract(metadata,'$.operation')='owner_directed_account_deletion_reconciled'""").fetchone()[0],
            2,
        )
        self.assertEqual(
            self.db.execute("""SELECT COUNT(DISTINCT target_profile_id) FROM staff_account_audit
                               WHERE target_profile_id IN ('cleanup-orphan-profile','cleanup-inactive-profile')
                                 AND action='account_deactivated'
                                 AND reason=?""", (deletion_reason,)).fetchone()[0],
            2,
        )
        self.assertEqual(
            self.db.execute('SELECT name,emailVerified,image FROM "user" WHERE id=?', ("cleanup-orphan-user",)).fetchone(),
            ("Deleted staff member", 0, None),
        )
        tombstone_email = self.db.execute(
            'SELECT email FROM "user" WHERE id="cleanup-orphan-user"'
        ).fetchone()[0]
        self.assertRegex(tombstone_email, r"^deleted\+[0-9a-f]{32}@deleted\.invalid$")
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM account WHERE userId IN ('cleanup-orphan-user','cleanup-inactive-user')").fetchone()[0],
            0,
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM session WHERE userId IN ('cleanup-orphan-user','cleanup-inactive-user')").fetchone()[0],
            0,
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM verification WHERE identifier IN ('cleanup-orphan@example.test','cleanup-inactive@example.test')").fetchone()[0],
            0,
        )
        reset = self.db.execute(
            "SELECT target_profile_id,email_normalized,length(email_fingerprint) FROM staff_password_reset_request WHERE id='cleanup-reset-request'"
        ).fetchone()
        self.assertEqual(reset, (None, None, 64))
        invite = self.db.execute(
            "SELECT full_name,phone_e164,email FROM staff_invitation WHERE id='cleanup-inactive-invitation'"
        ).fetchone()
        self.assertEqual(invite[:2], ("Deleted staff member", None))
        self.assertRegex(invite[2], r"^deleted\+[0-9a-f]{32}@deleted\.invalid$")

        assignment = self.db.execute(
            "SELECT revoked_at,revoked_by,reason FROM staff_role_assignment WHERE id='cleanup-inactive-assignment'"
        ).fetchone()
        self.assertIsNotNone(assignment[0])
        self.assertEqual(assignment[1:], ("cleanup-admin-profile", deletion_reason))
        self.assertEqual(
            self.db.execute("""SELECT COUNT(*) FROM staff_access_audit
                               WHERE id='owner-reset-deletion-role-revoked-cleanup-inactive-assignment'
                                 AND action='role_revoked'
                                 AND json_extract(metadata,'$.operation')='owner_directed_account_deletion_reconciled'""").fetchone()[0],
            1,
        )
        self.assertEqual(
            self.db.execute("SELECT account_status FROM staff_profile WHERE id='cleanup-unrelated-profile'").fetchone()[0],
            "active",
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM staff_access_audit WHERE id IN ('cleanup-orphan-owner-audit','cleanup-inactive-owner-audit')").fetchone()[0],
            2,
        )
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_event_registration_staff_checkin_and_closeout_lifecycle(self):
        now = "2026-11-22T23:00:00.000Z"
        church_id = "acceptance-church"
        branch_id = "acceptance-branch"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Acceptance Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,timezone,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            (branch_id, church_id, "Acceptance Branch", "Africa/Accra", now, now),
        )

        identities = {
            "author": ("acceptance-author-user", "acceptance-author-profile", "Field Worker", "author@example.test", "field_worker"),
            "admin": ("acceptance-admin-user", "acceptance-admin-profile", "Admin Pastor", "admin@example.test", "admin_pastor"),
            "reviewer": ("acceptance-reviewer-user", "acceptance-reviewer-profile", "Coordinator", "reviewer@example.test", "coordinator"),
        }
        for key, (user_id, profile_id, name, email, role_code) in identities.items():
            self.db.execute(
                'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
                (user_id, name, email, 1, None, 1795390000000, 1795390000000),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password)
                   VALUES(?,?,?,?,'active',?,?,0)""",
                (profile_id, user_id, name, email, now, now),
            )
        for key, (user_id, profile_id, name, email, role_code) in identities.items():
            role_id = self.db.execute("SELECT id FROM role WHERE code=?", (role_code,)).fetchone()[0]
            assigned_by = identities["admin"][1] if key != "admin" else profile_id
            self.db.execute(
                """INSERT INTO staff_role_assignment
                   (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                ("assignment-" + key, profile_id, role_id, branch_id, assigned_by, "2026-11-01T00:00:00.000Z", now),
            )

        author_user, author_profile = identities["author"][0], identities["author"][1]
        admin_user, admin_profile = identities["admin"][0], identities["admin"][1]
        reviewer_user, reviewer_profile = identities["reviewer"][0], identities["reviewer"][1]

        event_id = "acceptance-event"
        self.db.execute(
            """INSERT INTO event
               (id,branch_id,title,starts_at,ends_at,timezone,registration_state,visibility,status,created_by,last_modified_by,created_at,updated_at)
               VALUES(?,?,?,'2026-11-30T10:00:00.000Z','2026-11-30T11:00:00.000Z',
                      'Africa/Accra','open','staff','published',?,?,?,?)""",
            (event_id, branch_id, "Acceptance Event", admin_user, admin_user, now, now),
        )
        self.db.execute(
            """INSERT INTO event_staff_assignment
               (id,event_id,branch_id,staff_auth_user_id,assignment_role,assigned_by,starts_at,created_at)
               VALUES(?,?,?,?, 'owner',?,?,?)""",
            ("acceptance-event-assignment", event_id, branch_id, author_user, admin_user, now, now),
        )
        registration_id = "acceptance-registration"
        self.db.execute(
            """INSERT INTO event_registration
               (id,event_id,branch_id,attendee_name_snapshot,registration_source,status,registered_at,client_request_id,created_by)
               VALUES(?,?,?,'Synthetic Guest','staff','registered',?,?,?)""",
            (registration_id, event_id, branch_id, now, "acceptance-register-1", author_user),
        )
        self.db.execute(
            """INSERT INTO event_checkin
               (id,event_id,branch_id,registration_id,attendee_name_snapshot,checked_in_at,recorded_by,source,client_request_id)
               VALUES(?,?,?,?,?,?,?,'staff',?)""",
            ("acceptance-checkin", event_id, branch_id, registration_id, "Synthetic Guest", now, author_user, "acceptance-checkin-1"),
        )
        self.db.execute(
            "UPDATE event_registration SET status='attended' WHERE id=?",
            (registration_id,),
        )

        closeout_id = "acceptance-closeout"
        self.db.execute(
            """INSERT INTO event_closeout
               (id,event_id,branch_id,submitted_by,submitted_at,status,attendee_count,registration_count,
                transport_seat_count,summary_notes,created_at,updated_at)
               VALUES(?,?,?,?,?,'submitted',1,1,0,'Synthetic acceptance run',?,?)""",
            (closeout_id, event_id, branch_id, admin_user, now, now, now),
        )
        self.db.execute(
            """INSERT INTO event_closeout_event
               (id,closeout_id,actor_user_id,action,details,created_at)
               VALUES(?,?,?,'submitted','{"attendee_count":1}',?)""",
            ("acceptance-closeout-submitted", closeout_id, admin_user, now),
        )
        self.db.execute(
            "UPDATE event_closeout SET status='approved',reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=?",
            (reviewer_user, now, now, closeout_id),
        )
        self.db.execute(
            """INSERT INTO event_closeout_event
               (id,closeout_id,actor_user_id,action,details,created_at)
               VALUES(?,?,?,'approved','{"reason":"Acceptance reviewer approval"}',?)""",
            ("acceptance-closeout-approved", closeout_id, reviewer_user, now),
        )

        self.assertEqual(
            self.db.execute("SELECT status FROM event_registration WHERE id=?", (registration_id,)).fetchone()[0],
            "attended",
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM event_checkin WHERE event_id=?", (event_id,)).fetchone()[0],
            1,
        )
        self.assertEqual(
            self.db.execute("SELECT status FROM event_closeout WHERE id=?", (closeout_id,)).fetchone()[0],
            "approved",
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM event_closeout_event WHERE closeout_id=?", (closeout_id,)).fetchone()[0],
            2,
        )
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])

    def test_team_management_is_branch_scoped_and_admin_only(self):
        self.assertIn(("team.manage", "branch"), self.grants("admin_pastor"))
        for role_code in (
            "coordinator",
            "team_leader",
            "field_worker",
            "follow_up_volunteer",
            "prayer_intercessor",
        ):
            self.assertNotIn(
                ("team.manage", "branch"),
                self.grants(role_code),
                f"{role_code} must not receive branch team administration",
            )

    def test_team_management_is_not_implicitly_widened_to_other_scopes(self):
        for role_code in (
            "admin_pastor",
            "coordinator",
            "team_leader",
            "field_worker",
            "follow_up_volunteer",
            "prayer_intercessor",
        ):
            self.assertEqual(
                {grant for grant in self.grants(role_code) if grant[0] == "team.manage"},
                {("team.manage", "branch")} if role_code == "admin_pastor" else set(),
            )


    def test_live_source_grants_and_worker_aliases_are_least_privilege(self):
        actual_counts = {
            row[0]: row[1]
            for row in self.db.execute(
                """
                SELECT r.code, COUNT(*)
                FROM role_capability rc
                JOIN role r ON r.id = rc.role_id
                JOIN capability c ON c.id = rc.capability_id
                WHERE r.is_active = 1 AND c.is_active = 1
                GROUP BY r.code
                """
            )
        }
        self.assertEqual(set(actual_counts), self.role_codes())
        self.assertTrue(all(count > 0 for count in actual_counts.values()))
        # Retired product grants stay inactive; the four chat capabilities are
        # additive and are included in the active catalogue count.
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM capability WHERE is_active = 1").fetchone()[0],
            77,
        )
        retired_standalone_capabilities = (
            "announcement.create.scoped", "announcement.publish.scoped", "announcement.read.scoped",
            "announcements.manage", "announcements.read", "area.manage", "area.read",
            "calendar.manage.scoped", "calendar.read.scoped", "calendar.manage", "calendar.read",
            "content.manage.draft", "content.publish", "content.manage", "event.registration.manage.scoped",
            "report.export.scoped", "report.read.scoped", "report.review.scoped", "report.submit.scoped",
        )
        active_retired = self.db.execute(
            "SELECT code FROM capability WHERE is_active = 1 AND code IN (" +
            ",".join("?" for _ in retired_standalone_capabilities) + ")",
            retired_standalone_capabilities,
        ).fetchall()
        self.assertEqual(active_retired, [])

        admin = self.grants("admin_pastor")
        coordinator = self.grants("coordinator")
        field_worker = self.grants("field_worker")
        follow_up = self.grants("follow_up_volunteer")
        prayer = self.grants("prayer_intercessor")
        team_leader = self.grants("team_leader")

        # The frontend's canonical capabilities and Worker compatibility names
        # must carry the same role/scope from the live CMI grant matrix.
        self.assertIn(("contact.read.scoped", "branch"), admin)
        self.assertIn(("contacts.read", "branch"), admin)
        self.assertIn(("contact.read.scoped", "branch"), coordinator)
        self.assertIn(("contacts.read", "branch"), coordinator)
        self.assertIn(("contact.read.scoped", "assigned"), field_worker)
        self.assertIn(("contacts.read", "assigned"), field_worker)
        self.assertIn(("contact.read.scoped", "assigned"), follow_up)
        self.assertIn(("contacts.read", "assigned"), follow_up)
        self.assertIn(("contact.read.scoped", "team"), team_leader)
        self.assertIn(("contacts.read", "team"), team_leader)

        # Phone/email details are readable only in each role's active work scope.
        self.assertIn(("contacts.contact_details.read", "branch"), admin)
        self.assertIn(("contacts.contact_details.read", "branch"), coordinator)
        self.assertIn(("contacts.contact_details.read", "assigned"), field_worker)
        self.assertIn(("contacts.contact_details.read", "assigned"), follow_up)
        self.assertIn(("contacts.contact_details.read", "team"), team_leader)
        for grants in (coordinator, field_worker, follow_up, team_leader, prayer):
            self.assertFalse(
                grants
                & {
                    ("contact.identity.read.scoped", "branch"),
                    ("contacts.private_fields.read", "branch"),
                    ("contacts.private_fields.read", "assigned"),
                    ("contacts.private_fields.read", "team"),
                }
            )

        # Staff governance and account security stay Admin/Pastor-only.
        self.assertIn(("access.role.assign", "branch"), admin)
        self.assertIn(("staff.role.assign", "branch"), admin)
        self.assertIn(("staff.role.approve", "branch"), admin)
        self.assertIn(("staff.account.manage", "branch"), admin)
        for grants in (coordinator, field_worker, follow_up, prayer, team_leader):
            self.assertFalse(
                {
                    ("staff.role.assign", "branch"),
                    ("staff.role.approve", "branch"),
                    ("staff.account.manage", "branch"),
                    ("staff.directory.read", "branch"),
                } & grants
            )

        # Intercessors receive only the assigned-request ministry capability,
        # plus the separate staff-chat capability; chat does not grant prayer-record access.
        self.assertEqual(prayer, {
            ("prayer.request.read.assigned", "assigned"),
            ("chat.use", "branch"),
        })
        # No staff role receives an SMS dispatch/configuration grant.
        all_grants = [
            row[0]
            for row in self.db.execute(
                """
                SELECT c.code
                FROM role_capability rc
                JOIN capability c ON c.id = rc.capability_id
                """
            )
        ]
        sandbox_grants = {
            (row[0], row[1], row[2])
            for row in self.db.execute(
                """
                SELECT r.code, c.code, rc.scope_mode FROM role_capability rc
                JOIN role r ON r.id=rc.role_id JOIN capability c ON c.id=rc.capability_id
                WHERE c.code='sms.sandbox.test'
                """
            )
        }
        self.assertEqual(sandbox_grants, {
            ("admin_pastor", "sms.sandbox.test", "branch"),
            ("coordinator", "sms.sandbox.test", "branch"),
        })
        self.assertFalse(any(code.startswith("sms.") and code != "sms.sandbox.test" for code in all_grants))

    def test_all_canonical_grants_match_the_live_source_policy(self):
        migration = (MIGRATIONS / "0041_align_live_authorization_catalogue.sql").read_text(encoding="utf-8")
        start = migration.index("WITH source_grants(")
        end = migration.index("\n)\nINSERT INTO role_capability", start)
        expected = {
            (role_code, capability_code, scope_mode)
            for role_code, capability_code, scope_mode in re.findall(
                r"\('([^']+)','([^']+)','([^']+)','[^']+'\)",
                migration[start:end],
            )
        }
        self.assertEqual(len(expected), 65)
        retired_codes = {
            "announcement.create.scoped", "announcement.publish.scoped", "announcement.read.scoped",
            "announcements.manage", "announcements.read", "area.manage", "area.read",
            "calendar.manage.scoped", "calendar.read.scoped", "calendar.manage", "calendar.read",
            "content.manage.draft", "content.publish", "content.manage",
            "report.export.scoped", "report.read.scoped", "report.review.scoped", "report.submit.scoped",
        }
        expected = {grant for grant in expected if grant[1] not in retired_codes}
        # Schema 64 restores identity capture for existing contact-capture roles;
        # this does not change phone/email read or identity-update authority.
        expected |= {
            ("coordinator", "contact.identity.capture", "branch"),
            ("team_leader", "contact.identity.capture", "team"),
            ("field_worker", "contact.identity.capture", "assigned"),
        }
        # Schema 58 supersedes the original seed grant for execution-only roles:
        # manual task creation is supervisory, even if the earlier baseline seed
        # still records the historical grant in migration 0041.
        execution_roles = {"field_worker", "follow_up_volunteer", "prayer_intercessor"}
        expected = {
            grant for grant in expected
            if not (
                (grant[0] in execution_roles and grant[1] == "followup.task.create")
                or (
                    grant[0] == "follow_up_volunteer"
                    and grant[1] in {"contact.note.create", "contact.note.read.scoped"}
                )
            )
        }

        capability_codes = sorted({code for _, code, _ in expected})
        placeholders = ",".join("?" for _ in capability_codes)
        actual = {
            (row[0], row[1], row[2])
            for row in self.db.execute(
                f"""
                SELECT r.code, c.code, rc.scope_mode
                FROM role_capability rc
                JOIN role r ON r.id = rc.role_id
                JOIN capability c ON c.id = rc.capability_id
                WHERE c.code IN ({placeholders}) AND c.is_active = 1
                """,
                capability_codes,
            )
        }
        self.assertEqual(actual, expected, "D1 canonical grants must exactly match the six-role source policy")

    def test_team_directory_capabilities_have_only_the_retained_grants(self):
        expected = {
            "admin_pastor": {("team.manage", "branch"), ("team.read", "branch")},
            "coordinator": {("team.read", "branch")},
            "team_leader": {("team.read", "team")},
            "field_worker": set(),
            "follow_up_volunteer": set(),
            "prayer_intercessor": set(),
        }
        for role_code, allowed in expected.items():
            actual = {
                grant for grant in self.grants(role_code)
                if grant[0] in {"team.manage", "team.read"}
            }
            self.assertEqual(actual, allowed, f"unexpected team scope for {role_code}")

    def test_worker_compatibility_grants_match_the_explicit_migration_allowlist(self):
        migration = (MIGRATIONS / "0042_worker_route_capability_compatibility.sql").read_text(encoding="utf-8")
        start = migration.index("WITH worker_aliases(")
        end = migration.index("\n)\nINSERT INTO role_capability", start)
        declared = {
            (role_code, capability_code, scope_mode)
            for role_code, capability_code, scope_mode in re.findall(
                r"\('([^']+)','([^']+)','([^']+)','[^']+'\)",
                migration[start:end],
            )
        }
        self.assertEqual(len(declared), 55, "compatibility allowlist changed; review the policy before updating the test")
        retired_codes = {
            "announcement.create.scoped", "announcement.publish.scoped", "announcement.read.scoped",
            "announcements.manage", "announcements.read", "area.manage", "area.read",
            "calendar.manage.scoped", "calendar.read.scoped", "calendar.manage", "calendar.read",
            "content.manage.draft", "content.publish", "content.manage",
            "report.export.scoped", "report.read.scoped", "report.review.scoped", "report.submit.scoped",
        }
        declared = {grant for grant in declared if grant[1] not in retired_codes}
        # Schema 58 removes the legacy create alias from execution-only roles.
        execution_roles = {"field_worker", "follow_up_volunteer", "prayer_intercessor"}
        declared = {
            grant for grant in declared
            if not (
                (grant[0] in execution_roles and grant[1] == "followup.create")
                or (grant[0] == "follow_up_volunteer" and grant[1] == "contacts.note.create")
            )
        }

        capability_codes = sorted({code for _, code, _ in declared})
        placeholders = ",".join("?" for _ in capability_codes)
        actual = {
            (row[0], row[1], row[2])
            for row in self.db.execute(
                f"""
                SELECT r.code, c.code, rc.scope_mode
                FROM role_capability rc
                JOIN role r ON r.id = rc.role_id
                JOIN capability c ON c.id = rc.capability_id
                WHERE c.code IN ({placeholders}) AND c.is_active = 1
                """,
                capability_codes,
            )
        }
        approved_contact_detail_scopes = {
            ("coordinator", "contacts.contact_details.read", "branch"),
            ("field_worker", "contacts.contact_details.read", "assigned"),
            ("follow_up_volunteer", "contacts.contact_details.read", "assigned"),
            ("team_leader", "contacts.contact_details.read", "team"),
        }
        self.assertTrue(approved_contact_detail_scopes <= actual)
        actual -= approved_contact_detail_scopes
        self.assertEqual(actual, declared, "Worker aliases must not gain unreviewed roles or wider scopes")

        sandbox_grants = {
            (row[0], row[1], row[2])
            for row in self.db.execute(
                """
                SELECT r.code, c.code, rc.scope_mode FROM role_capability rc
                JOIN role r ON r.id=rc.role_id JOIN capability c ON c.id=rc.capability_id
                WHERE c.code LIKE 'sms.%'
                """
            )
        }
        self.assertEqual(sandbox_grants, {
            ("admin_pastor", "sms.sandbox.test", "branch"),
            ("coordinator", "sms.sandbox.test", "branch"),
        })
        self.assertFalse(
            self.db.execute(
                """
                SELECT 1 FROM role_capability rc
                JOIN capability c ON c.id = rc.capability_id
                WHERE c.code IN ('prayer.request.read', 'prayer.request.share')
                LIMIT 1
                """
            ).fetchone(),
            "legacy broad prayer-read/share aliases must not be granted",
        )

    def test_sensitive_pastoral_read_grants_are_minimal_across_all_six_roles(self):
        expected = {
            "admin_pastor": {
                ("care.oversight.read", "oversight"),
                ("prayer.oversight.read", "oversight"),
            },
            "coordinator": set(),
            "team_leader": set(),
            "field_worker": set(),
            "follow_up_volunteer": set(),
            "prayer_intercessor": {
                ("prayer.request.read.assigned", "assigned"),
            },
        }
        sensitive_codes = {
            "care.oversight.read",
            "care.record.read.assigned",
            "prayer.oversight.read",
            "prayer.request.read.assigned",
        }
        for role_code, allowed in expected.items():
            actual = {
                grant for grant in self.grants(role_code)
                if grant[0] in sensitive_codes
            }
            self.assertEqual(actual, allowed, f"unexpected sensitive-read grants for {role_code}")

    def test_six_role_pastoral_grants_require_an_active_branch_assignment(self):
        now = "2026-11-22T12:00:00.000Z"
        church_id = "pastoral-authz-church"
        branch_id = "pastoral-authz-branch"
        other_branch_id = "pastoral-authz-other-branch"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Pastoral Authorization Test Church", now, now),
        )
        self.db.execute(
            """INSERT INTO branch(id,church_id,name,created_at,updated_at)
               VALUES(?,?,?,?,?),(?,?,?,?,?)""",
            (branch_id, church_id, "Assigned Branch", now, now,
             other_branch_id, church_id, "Other Branch", now, now),
        )
        role_codes = (
            "admin_pastor", "coordinator", "team_leader",
            "field_worker", "follow_up_volunteer", "prayer_intercessor",
        )
        profiles = {}
        for index, role_code in enumerate(role_codes, start=1):
            auth_id = f"pastoral-authz-user-{index}"
            profile_id = f"pastoral-authz-staff-{index}"
            role_id = self.db.execute(
                "SELECT id FROM role WHERE code = ?", (role_code,)
            ).fetchone()[0]
            self.db.execute(
                """INSERT INTO "user"
                   (id,name,email,emailVerified,createdAt,updatedAt)
                   VALUES(?,?,?,?,?,?)""",
                (auth_id, role_code, f"{role_code}@pastoral.example.test", 1, 1, 1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,account_status,created_at,updated_at,must_change_password)
                   VALUES(?,?,?,'active',?,?,0)""",
                (profile_id, auth_id, role_code, now, now),
            )
            self.db.execute(
                """INSERT INTO staff_role_assignment
                   (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (f"pastoral-authz-assignment-{index}", profile_id, role_id, branch_id, profile_id, now, now),
            )
            profiles[role_code] = profile_id

        expected = {
            "admin_pastor": {
                ("care.oversight.read", "oversight"),
                ("prayer.oversight.read", "oversight"),
            },
            "coordinator": set(),
            "team_leader": set(),
            "field_worker": set(),
            "follow_up_volunteer": set(),
            "prayer_intercessor": {
                ("prayer.request.read.assigned", "assigned"),
            },
        }
        sensitive = {
            "care.oversight.read",
            "care.record.read.assigned",
            "prayer.oversight.read",
            "prayer.request.read.assigned",
        }
        for role_code in role_codes:
            profile_id = profiles[role_code]
            with self.subTest(role=role_code):
                assignment = self.db.execute(
                    """SELECT 1 FROM staff_role_assignment sra
                       JOIN staff_profile sp ON sp.id = sra.staff_profile_id
                       JOIN branch b ON b.id = sra.branch_id
                       WHERE sra.staff_profile_id = ? AND sra.branch_id = ?
                         AND sp.account_status = 'active' AND b.is_active = 1
                         AND sra.revoked_at IS NULL AND sra.starts_at <= ?
                         AND (sra.ends_at IS NULL OR sra.ends_at > ?)""",
                    (profile_id, branch_id, now, now),
                ).fetchone()
                self.assertIsNotNone(assignment)
                self.assertIsNone(
                    self.db.execute(
                        "SELECT 1 FROM staff_role_assignment WHERE staff_profile_id = ? AND branch_id = ?",
                        (profile_id, other_branch_id),
                    ).fetchone()
                )
                actual_sensitive = {grant for grant in self.grants(role_code) if grant[0] in sensitive}
                self.assertEqual(actual_sensitive, expected[role_code], f"{role_code} actual sensitive grants: {sorted(actual_sensitive)}")

    def test_worker_authorization_sql_allows_team_management_only_for_admin_pastor(self):
        now = "2026-11-21T12:00:00.000Z"
        church_id = "authz-cmi-church"
        branch_id = "authz-cmi-branch"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Authorization Test Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,created_at,updated_at) VALUES(?,?,?,?,?)",
            (branch_id, church_id, "Authorization Test Branch", now, now),
        )

        role_codes = (
            "admin_pastor",
            "coordinator",
            "team_leader",
            "field_worker",
            "follow_up_volunteer",
            "prayer_intercessor",
        )
        profiles = {}
        for index, role_code in enumerate(role_codes, start=1):
            auth_id = f"authz-cmi-user-{index}"
            profile_id = f"authz-cmi-staff-{index}"
            role_id = self.db.execute(
                "SELECT id FROM role WHERE code = ?", (role_code,)
            ).fetchone()[0]
            self.db.execute(
                """INSERT INTO "user"
                   (id,name,email,emailVerified,createdAt,updatedAt)
                   VALUES(?,?,?,?,?,?)""",
                (auth_id, role_code, f"{role_code}@example.test", 1, 1, 1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,account_status,created_at,updated_at,
                    must_change_password)
                   VALUES(?,?,?,'active',?,?,0)""",
                (profile_id, auth_id, role_code, now, now),
            )
            self.db.execute(
                """INSERT INTO staff_role_assignment
                   (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (
                    f"authz-cmi-assignment-{index}",
                    profile_id,
                    role_id,
                    branch_id,
                    profile_id,
                    now,
                    now,
                ),
            )
            profiles[role_code] = profile_id

        source = (Path(__file__).resolve().parents[1] / "src" / "authorization.ts").read_text(encoding="utf-8")
        match = re.search(r"const AUTHORIZATION_SQL = `([\s\S]*?)`;", source)
        self.assertIsNotNone(match, "Worker authorization query must remain statically testable")
        query = match.group(1)

        def authorize(profile_id, capability, selected_branch=branch_id):
            values = (
                selected_branch, profile_id, capability, now, now,
                "", "", now, now,
                "", "", "", now, now,
                "", "", "", now, now,
                now, now, now, now,
                "", "", "", "", now, now,
                "", "", profile_id,
            )
            self.assertEqual(query.count("?"), len(values))
            return self.db.execute(query, values).fetchone()

        for capability in ("team.manage",):
            self.assertIsNotNone(authorize(profiles["admin_pastor"], capability))
            for role_code in role_codes[1:]:
                with self.subTest(role=role_code, capability=capability):
                    self.assertIsNone(authorize(profiles[role_code], capability))
            self.assertIsNone(
                authorize(
                    profiles["admin_pastor"],
                    capability,
                    "authz-cmi-unassigned-branch",
                )
            )

    def test_team_directory_read_grants_are_role_and_scope_limited(self):
        self.assertIn(("team.read", "branch"), self.grants("admin_pastor"))
        self.assertIn(("team.read", "branch"), self.grants("coordinator"))
        self.assertIn(("team.read", "team"), self.grants("team_leader"))
        for role_code in ("field_worker", "follow_up_volunteer", "prayer_intercessor"):
            self.assertFalse(
                {grant for grant in self.grants(role_code) if grant[0] == "team.read"},
                f"{role_code} must not receive a team directory grant",
            )

    def test_directory_read_migration_is_idempotent(self):
        migration = (MIGRATIONS / "0039_team_area_directory_read_grants.sql").read_text(encoding="utf-8")
        before = self.db.execute(
            """
            SELECT r.code, c.code, rc.scope_mode
            FROM role_capability rc
            JOIN role r ON r.id = rc.role_id
            JOIN capability c ON c.id = rc.capability_id
            ORDER BY r.code, c.code, rc.scope_mode
            """
        ).fetchall()
        self.db.executescript(migration)
        after = self.db.execute(
            """
            SELECT r.code, c.code, rc.scope_mode
            FROM role_capability rc
            JOIN role r ON r.id = rc.role_id
            JOIN capability c ON c.id = rc.capability_id
            ORDER BY r.code, c.code, rc.scope_mode
            """
        ).fetchall()
        self.assertEqual(after, before)
        self.assertEqual(
            self.db.execute("SELECT schema_version FROM app_meta WHERE id = 1").fetchone()[0],
            64,
        )

    def test_worker_authorization_query_enforces_team_leader_membership_for_directory_read(self):
        now = "2026-11-21T12:00:00.000Z"
        church_id = "team-read-church"
        branch_id = "team-read-branch"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            (church_id, "Team Read Test Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,created_at,updated_at) VALUES(?,?,?,?,?)",
            (branch_id, church_id, "Team Read Test Branch", now, now),
        )
        team_id = "team-read-own-team"
        other_team_id = "team-read-other-team"
        self.db.execute(
            """INSERT INTO team(id,branch_id,name,description,is_active,created_at,updated_at)
               VALUES(?,?,?,NULL,1,?,?),(?,?,?,NULL,1,?,?)""",
            (team_id, branch_id, "Own Team", now, now, other_team_id, branch_id, "Other Team", now, now),
        )

        role_codes = ("admin_pastor", "coordinator", "team_leader")
        profiles = {}
        for index, role_code in enumerate(role_codes, start=1):
            auth_id = f"team-read-user-{index}"
            profile_id = f"team-read-staff-{index}"
            role_id = self.db.execute(
                "SELECT id FROM role WHERE code = ?", (role_code,)
            ).fetchone()[0]
            self.db.execute(
                """INSERT INTO "user"
                   (id,name,email,emailVerified,createdAt,updatedAt)
                   VALUES(?,?,?,?,?,?)""",
                (auth_id, role_code, f"{role_code}@example.test", 1, 1, 1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,account_status,created_at,updated_at,must_change_password)
                   VALUES(?,?,?,'active',?,?,0)""",
                (profile_id, auth_id, role_code, now, now),
            )
            self.db.execute(
                """INSERT INTO staff_role_assignment
                   (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (f"team-read-assignment-{index}", profile_id, role_id, branch_id, profile_id, now, now),
            )
            profiles[role_code] = profile_id

        self.db.execute(
            """INSERT INTO staff_team_membership
               (id,staff_profile_id,team_id,branch_id,membership_role,starts_at,created_by,created_at)
               VALUES(?,?,?,?,'leader',?,?,?)""",
            ("team-read-membership", profiles["team_leader"], team_id, branch_id, now, profiles["admin_pastor"], now),
        )

        source = (Path(__file__).resolve().parents[1] / "src" / "authorization.ts").read_text(encoding="utf-8")
        match = re.search(r"const AUTHORIZATION_SQL = \x60([\s\S]*?)\x60;", source)
        self.assertIsNotNone(match)
        query = match.group(1)

        def authorize(profile_id, capability, resource_team_id=""):
            values = (
                branch_id, profile_id, capability, now, now,
                resource_team_id, resource_team_id, now, now,
                "", "", "", now, now,
                "", "", "", now, now,
                now, now, now, now,
                "", "", "", "", now, now,
                "", "", profile_id,
            )
            self.assertEqual(query.count("?"), len(values))
            return self.db.execute(query, values).fetchone()

        self.assertIsNotNone(authorize(profiles["admin_pastor"], "team.read"))
        self.assertIsNotNone(authorize(profiles["coordinator"], "team.read"))
        self.assertIsNotNone(authorize(profiles["team_leader"], "team.read", team_id))
        self.assertIsNone(authorize(profiles["team_leader"], "team.read", other_team_id))
        self.assertIsNone(authorize(profiles["admin_pastor"], "area.read"))
        self.assertIsNone(authorize(profiles["coordinator"], "area.read"))
        self.assertIsNone(authorize(profiles["team_leader"], "area.read", team_id))

    def test_role_grant_migration_is_idempotent(self):
        before = self.db.execute(
            """
            SELECT r.code, c.code, rc.scope_mode
            FROM role_capability rc
            JOIN role r ON r.id = rc.role_id
            JOIN capability c ON c.id = rc.capability_id
            ORDER BY r.code, c.code, rc.scope_mode
            """
        ).fetchall()
        self.db.executescript(
            (MIGRATIONS / "0038_admin_pastor_team_area_management_grants.sql").read_text(encoding="utf-8")
        )
        after = self.db.execute(
            """
            SELECT r.code, c.code, rc.scope_mode
            FROM role_capability rc
            JOIN role r ON r.id = rc.role_id
            JOIN capability c ON c.id = rc.capability_id
            ORDER BY r.code, c.code, rc.scope_mode
            """
        ).fetchall()
        self.assertEqual(after, before)
        self.assertEqual(
            self.db.execute("SELECT schema_version FROM app_meta WHERE id = 1").fetchone()[0],
            64,
        )

    
    def test_historical_admin_assignment_import_does_not_consume_bootstrap_or_add_audit(self):
        now = "2026-11-22T00:00:00.000Z"
        self.db.execute(
            "INSERT INTO church(id,name,created_at,updated_at) VALUES(?,?,?,?)",
            ("import-guard-church", "Import Guard Church", now, now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,created_at,updated_at) VALUES(?,?,?,?,?)",
            ("import-guard-branch", "import-guard-church", "Import Guard Branch", now, now),
        )
        for profile_id in ("import-guard-actor", "import-guard-target"):
            auth_id = f"auth-{profile_id}"
            self.db.execute(
                """INSERT INTO "user"
                   (id,name,email,emailVerified,createdAt,updatedAt,auth_provider)
                   VALUES(?,?,?,?,?,?,?)""",
                (auth_id, profile_id, f"{profile_id}@example.test", 1, 1795305600000, 1795305600000, "supabase"),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,account_status,created_at,updated_at)
                   VALUES(?,?,?,?,?,?)""",
                (profile_id, auth_id, profile_id, "active", now, now),
            )
        admin_role_id = self.db.execute(
            "SELECT id FROM role WHERE code = 'admin_pastor'"
        ).fetchone()[0]

        self.db.execute(
            "UPDATE data_migration_control SET is_active = 1 WHERE import_key = 'supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES(?,?,?,?,?,?,?)""",
            ("import-guard-assignment", "import-guard-target", admin_role_id,
             "import-guard-branch", "import-guard-actor", now, now),
        )
        self.assertEqual(
            self.db.execute("SELECT remaining_slots FROM staff_admin_bootstrap_state WHERE id = 1").fetchone()[0],
            2,
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM staff_access_audit").fetchone()[0],
            0,
        )

        self.db.execute(
            "UPDATE data_migration_control SET is_active = 0 WHERE import_key = 'supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
               VALUES(?,?,?,?,?,?,?)""",
            ("import-guard-live-assignment", "import-guard-actor", admin_role_id,
             "import-guard-branch", "import-guard-target", now, now),
        )
        self.assertEqual(
            self.db.execute("SELECT remaining_slots FROM staff_admin_bootstrap_state WHERE id = 1").fetchone()[0],
            1,
        )
        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM staff_access_audit").fetchone()[0],
            1,
        )

    def test_environment_marker_allows_production_but_rejects_other_values(self):
        self.db.execute("UPDATE app_meta SET environment = 'production' WHERE id = 1")
        self.assertEqual(
            self.db.execute("SELECT environment FROM app_meta WHERE id = 1").fetchone()[0],
            "production",
        )
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute("UPDATE app_meta SET environment = 'staging' WHERE id = 1")

    def test_environment_marker_migration_aborts_before_dropping_wrong_schema(self):
        isolated = sqlite3.connect(":memory:")
        isolated.execute("PRAGMA foreign_keys = ON")
        try:
            for migration_file in sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql")):
                if migration_file.name in {"0040_production_environment_marker.sql", "0041_align_live_authorization_catalogue.sql", "0042_worker_route_capability_compatibility.sql", "0043_supabase_identity_import_controls.sql", "0044_restore_better_auth_identity.sql", "0045_promote_production_environment.sql", "0046_restore_report_and_event_capabilities.sql", "0047_allow_deactivation_of_branch_linked_orphan_staff.sql", "0048_allow_early_contact_assignment_handoff.sql", "0049_allow_early_handoff_audit_action.sql", "0050_arkesel_sandbox_sms_test.sql", "0051_arkesel_signed_delivery_callbacks.sql", "0052_retire_removed_module_capabilities.sql", "0054_contact_followup_reports.sql", "0056_permanent_contact_assignment_deletion.sql", "0057_contact_activity_idempotency.sql", "0058_restrict_manual_followup_task_creation.sql", "0059_align_contact_details_and_note_permissions.sql", "0060_pcg_chat_foundation.sql", "0061_guided_team_placement_onboarding.sql", "0062_guard_team_deactivation_from_unhanded_work.sql", "0063_team_soft_delete.sql", "0064_scoped_contact_identity_capture.sql"}:
                    continue
                isolated.executescript(migration_file.read_text(encoding="utf-8"))
            isolated.execute("UPDATE app_meta SET schema_version = 38 WHERE id = 1")
            with self.assertRaises(sqlite3.IntegrityError):
                isolated.executescript(
                    (MIGRATIONS / "0040_production_environment_marker.sql").read_text(encoding="utf-8")
                )
            self.assertEqual(
                isolated.execute("SELECT schema_version, environment FROM app_meta WHERE id = 1").fetchone(),
                (38, "non-production"),
            )
        finally:
            isolated.close()



    def test_followup_reports_require_current_direct_or_team_assignment_and_are_immutable(self):
        now = "2026-12-07T12:00:00.000Z"
        started = "2026-12-07T11:00:00.000Z"
        self.db.execute(
            """INSERT INTO church (id,name,created_at,updated_at)
               VALUES ('report-church','Report Test Church',?,?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO branch (id,church_id,name,timezone,created_at,updated_at)
               VALUES ('branch-1','report-church','Main Branch','Africa/Accra',?,?)""",
            (started, started),
        )
        self.db.execute(
            'INSERT INTO "user" (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)',
            ("user-1", "Assigned Staff", "assigned-report@example.test", 1, None, 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,account_status,created_at,updated_at)
               VALUES ('staff-1','user-1','Assigned Staff','active',?,?)""",
            (started, started),
        )
        # The assignment insert trigger requires an active, authorized actor.
        # Use an Admin/Pastor test identity to create the explicit assignment;
        # the report author remains the assigned staff identity.
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,reason,created_at)
               VALUES ('report-staff-role','staff-1',
                       (SELECT id FROM role WHERE code='admin_pastor'),
                       'branch-1','staff-1',?,'Report test administrator role',?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO team (id,branch_id,name,created_at,updated_at)
               VALUES ('team-1','branch-1','Follow-up Team',?,?)""",
            (started, started),
        )
        self.db.execute(
            'INSERT INTO "user" (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)',
            ("user-team-leader", "Team Leader", "team-leader-report@example.test", 1, None, 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,account_status,created_at,updated_at)
               VALUES ('staff-team-leader','user-team-leader','Team Leader','active',?,?)""",
            (started, started),
        )
        team_leader_role_id = self.db.execute(
            "SELECT id FROM role WHERE code='team_leader'"
        ).fetchone()[0]
        self.db.execute(
            "UPDATE data_migration_control SET is_active=1 WHERE import_key='supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,ends_at,revoked_at,reason,created_at)
               VALUES ('report-team-leader-role','staff-team-leader',?,'branch-1','staff-1',?,NULL,NULL,
                       'Controlled team-leader migration test',?)""",
            (team_leader_role_id, started, started),
        )
        self.db.execute(
            "UPDATE data_migration_control SET is_active=0 WHERE import_key='supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO contact
               (id, branch_id, first_name, created_at, updated_at)
               VALUES ('report-direct-contact','branch-1','Direct Contact',?,?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO contact_assignment
               (id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,
                starts_at,ends_at,reason,created_at)
               VALUES ('report-direct-assignment','report-direct-contact','branch-1',
                       'user-1',NULL,'user-1',?,NULL,'Assigned by ministry leader',?)""",
            (started, started),
        )
        direct_report = (
            "report-direct-1", "report-direct-contact", "branch-1", "report-direct-assignment", "user-1",
            "call", "connected",
            "Spoke with the contact and agreed on a follow-up visit.",
            "Arrange a visit", "2026-12-09T10:00:00.000Z", "report-direct-idempotency-1", now,
        )
        self.db.execute(
            """INSERT INTO contact_followup_report
               (id,contact_id,branch_id,assignment_id,author_user_id,interaction_type,outcome_code,
                report_body,next_action,next_action_at,idempotency_key,created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            direct_report,
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_IMMUTABLE"):
            self.db.execute(
                "UPDATE contact_followup_report SET report_body='Tampered report content' WHERE id='report-direct-1'"
            )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_IMMUTABLE"):
            self.db.execute("DELETE FROM contact_followup_report WHERE id='report-direct-1'")

        # The same author may report on a contact assigned to a team they
        # currently belong to, not only contacts assigned to them individually.
        self.db.execute(
            """INSERT INTO contact
               (id, branch_id, first_name, created_at, updated_at)
               VALUES ('report-team-contact','branch-1','Team Contact',?,?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO staff_team_membership
               (id,staff_profile_id,team_id,branch_id,membership_role,starts_at,
                ends_at,revoked_at,created_by,created_at)
               VALUES ('report-team-membership','staff-team-leader','team-1','branch-1',
                       'leader',?,NULL,NULL,'staff-1',?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO contact_assignment
               (id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,
                starts_at,ends_at,reason,created_at)
               VALUES ('report-team-assignment','report-team-contact','branch-1',
                       NULL,'team-1','user-1',?,NULL,'Assigned to follow-up team',?)""",
            (started, started),
        )
        self.db.execute(
            """INSERT INTO contact_followup_report
               (id,contact_id,branch_id,assignment_id,author_user_id,interaction_type,outcome_code,
                report_body,next_action,next_action_at,idempotency_key,created_at)
               VALUES ('report-team-1','report-team-contact','branch-1','report-team-assignment','user-team-leader',
                       'visit','visit_completed',
                       'Visited with the assigned team and recorded the result.',
                       NULL,NULL,'report-team-idempotency-1',?)""",
            (now,),
        )

        # An ordinary team member is not automatically the responsible
        # report author for a team-owned contact; the Team Leader is.
        self.db.execute(
            'INSERT INTO "user" (id,name,email,emailVerified,image,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?)',
            ("user-team-member", "Team Member", "team-member@example.test", 1, None, 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,account_status,created_at,updated_at)
               VALUES ('staff-team-member','user-team-member','Team Member','active',?,?)""",
            (started, started),
        )
        field_worker_role_id = self.db.execute(
            "SELECT id FROM role WHERE code='field_worker'"
        ).fetchone()[0]
        self.db.execute(
            "UPDATE data_migration_control SET is_active=1 WHERE import_key='supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO staff_role_assignment
               (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,ends_at,revoked_at,reason,created_at)
               VALUES ('report-team-member-role','staff-team-member',?,'branch-1','staff-1',?,NULL,NULL,
                       'Controlled Field Worker migration test',?)""",
            (field_worker_role_id, started, started),
        )
        self.db.execute(
            "UPDATE data_migration_control SET is_active=0 WHERE import_key='supabase_core_identity'"
        )
        self.db.execute(
            """INSERT INTO staff_team_membership
               (id,staff_profile_id,team_id,branch_id,membership_role,starts_at,
                ends_at,revoked_at,created_by,created_at)
               VALUES ('report-team-member-membership','staff-team-member','team-1','branch-1',
                       'member',?,NULL,NULL,'staff-1',?)""",
            (started, started),
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_NOT_AUTHORIZED"):
            self.db.execute(
                """INSERT INTO contact_followup_report
                   (id,contact_id,branch_id,assignment_id,author_user_id,interaction_type,outcome_code,
                    report_body,idempotency_key,created_at)
                   VALUES ('report-team-member-denied','report-team-contact','branch-1','report-team-assignment','user-team-member',
                           'visit','visit_completed','A non-leader team member cannot submit this report.',
                           'report-team-member-idempotency',?)""",
                (now,),
            )

        # A valid staff profile with no current contact/team assignment cannot
        # write a report, even if it knows the contact and report identifiers.
        self.db.execute(
            'INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)',
            ("user-outsider", "Unassigned Staff", "unassigned@example.test", 1, 1),
        )
        self.db.execute(
            """INSERT INTO staff_profile
               (id,auth_user_id,full_name,account_status,created_at,updated_at)
               VALUES ('staff-outsider','user-outsider','Unassigned Staff','active',?,?)""",
            (started, started),
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_NOT_AUTHORIZED"):
            self.db.execute(
                """INSERT INTO contact_followup_report
                   (id,contact_id,branch_id,assignment_id,author_user_id,interaction_type,outcome_code,
                    report_body,idempotency_key,created_at)
                   VALUES ('report-denied-1','report-direct-contact','branch-1','report-direct-assignment','user-outsider',
                           'call','connected','This unassigned user must not write a report.',
                           'report-outsider-idempotency',?)""",
                (now,),
            )

        # The new notification category and typed report target are supported
        # without widening the notification payload to include report content.
        self.db.execute(
            """INSERT INTO staff_notification
               (id,branch_id,recipient_user_id,category,title,body,target_type,target_id,idempotency_key,created_at)
               VALUES ('report-notification','branch-1','user-1','contact_report_submitted',
                       'New follow-up report','A report is available for your authorised workspace.',
                       'contact','report-direct-contact','report-notification-idem',?)""",
            (now,),
        )
        self.assertEqual(
            self.db.execute(
                "SELECT category,target_type,target_id FROM staff_notification WHERE id='report-notification'"
            ).fetchone(),
            ("contact_report_submitted", "contact", "report-direct-contact"),
        )

        # Reusing an idempotency key for a second persisted report is rejected
        # by the unique index even when the caller supplies a fresh report ID.
        with self.assertRaisesRegex(sqlite3.IntegrityError, "UNIQUE constraint failed"):
            self.db.execute(
                """INSERT INTO contact_followup_report
                   (id,contact_id,branch_id,assignment_id,author_user_id,interaction_type,outcome_code,
                    report_body,idempotency_key,created_at)
                   VALUES ('report-duplicate-idem','report-direct-contact','branch-1',
                           'report-direct-assignment','user-1','call','connected',
                           'A duplicate idempotency key must be rejected.','report-direct-idempotency-1',?)""",
                (now,),
            )

        self.assertEqual(
            self.db.execute("SELECT COUNT(*) FROM contact_followup_report").fetchone()[0],
            2,
        )
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


    def test_live_sms_capabilities_are_not_granted_in_non_production(self):
        grants = self.db.execute(
            """SELECT c.code, r.code FROM role_capability rc
               JOIN capability c ON c.id=rc.capability_id
               JOIN role r ON r.id=rc.role_id
               WHERE c.code IN ('sms.live.send','sms.consent.manage')"""
        ).fetchall()
        self.assertEqual(grants, [])


    def test_chat_capabilities_follow_the_six_role_least_privilege_matrix(self):
        expected_roles = {
            "admin_pastor", "coordinator", "team_leader",
            "field_worker", "follow_up_volunteer", "prayer_intercessor",
        }
        for role in expected_roles:
            self.assertIn(("chat.use", "branch"), self.grants(role), role)

        for role in ("admin_pastor", "coordinator"):
            grants = self.grants(role)
            self.assertIn(("chat.group.create", "branch"), grants)
            self.assertIn(("chat.group.manage", "branch"), grants)

        leader_grants = self.grants("team_leader")
        self.assertIn(("chat.group.create", "team"), leader_grants)
        self.assertIn(("chat.group.manage", "team"), leader_grants)

        for role in ("field_worker", "follow_up_volunteer", "prayer_intercessor"):
            grants = self.grants(role)
            self.assertFalse(any(code in {"chat.group.create", "chat.group.manage"} for code, _ in grants), role)

        self.assertFalse(any(code == "chat.moderate" for role in expected_roles for code, _ in self.grants(role)))

    def test_chat_records_are_not_created_in_d1(self):
        tables = {
            row[0] for row in self.db.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        self.assertFalse({
            "chat_conversation", "chat_member", "chat_message",
            "chat_message_receipt", "chat_audit", "chat_rate_limit",
        } & tables)

        migration = (MIGRATIONS / "0060_pcg_chat_foundation.sql").read_text(encoding="utf-8")
        self.assertIn("'chat.use'", migration)
        self.assertIn("'chat.group.create'", migration)
        self.assertIn("'chat.group.manage'", migration)
        self.assertNotIn("CREATE TABLE chat_", migration)
        self.assertNotIn("CREATE TABLE chat_conversation", migration)


if __name__ == "__main__":
    unittest.main()
