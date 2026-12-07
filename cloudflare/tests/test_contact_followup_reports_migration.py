import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "migrations"


class ContactFollowupReportMigrationTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.db.execute("PRAGMA foreign_keys = ON")
        for migration in sorted(MIGRATIONS.glob("[0-9][0-9][0-9][0-9]_*.sql")):
            try:
                self.db.executescript(migration.read_text(encoding="utf-8"))
            except sqlite3.Error as error:
                raise AssertionError(f"Migration {migration.name} failed: {error}") from error
        self.now = "2026-12-07T12:00:00.000Z"
        self.db.execute(
            "INSERT INTO church(id,name,timezone,created_at,updated_at) VALUES('report-church','Report Test','Africa/Accra',?,?)",
            (self.now, self.now),
        )
        self.db.execute(
            "INSERT INTO branch(id,church_id,name,timezone,created_at,updated_at) VALUES('report-branch','report-church','Main','Africa/Accra',?,?)",
            (self.now, self.now),
        )
        self.profiles = {}
        for role_code in (
            "admin_pastor", "coordinator", "team_leader",
            "field_worker", "follow_up_volunteer", "prayer_intercessor",
        ):
            user_id = f"report-{role_code}-user"
            profile_id = f"report-{role_code}-profile"
            self.db.execute(
                'INSERT INTO "user"(id,name,email,emailVerified,image,createdAt,updatedAt) VALUES(?,?,?,?,?,?,?)',
                (user_id, role_code, f"{role_code}@report.example.test", 1, None, 1, 1),
            )
            self.db.execute(
                """INSERT INTO staff_profile
                   (id,auth_user_id,full_name,email,account_status,created_at,updated_at,must_change_password)
                   VALUES(?,?,?,?, 'active',?,?,0)""",
                (profile_id, user_id, role_code, f"{role_code}@report.example.test", self.now, self.now),
            )
            role_id = self.db.execute("SELECT id FROM role WHERE code=?", (role_code,)).fetchone()[0]
            self.db.execute(
                """INSERT INTO staff_role_assignment
                   (id,staff_profile_id,role_id,branch_id,assigned_by,starts_at,created_at)
                   VALUES(?,?,?,?,?,?,?)""",
                (f"report-{role_code}-assignment", profile_id, role_id, "report-branch", profile_id, self.now, self.now),
            )
            self.profiles[role_code] = (user_id, profile_id)

        self.db.execute(
            """INSERT INTO contact(id,branch_id,first_name,last_name,created_at,updated_at)
               VALUES('report-contact','report-branch','Synthetic','Visitor',?,?)""",
            (self.now, self.now),
        )
        self.db.execute(
            """INSERT INTO contact_assignment
               (id,contact_id,branch_id,assignee_user_id,team_id,assigned_by,starts_at,reason,created_at)
               VALUES('report-assignment','report-contact','report-branch',?,NULL,?,?,?,?)""",
            (
                self.profiles["field_worker"][0],
                self.profiles["admin_pastor"][0],
                self.now,
                "Explicit assignment for follow-up report acceptance",
                self.now,
            ),
        )

    def tearDown(self):
        self.db.close()

    def test_schema_54_grants_report_submission_only_to_contact_operational_roles(self):
        self.assertEqual(
            self.db.execute("SELECT schema_version FROM app_meta WHERE id=1").fetchone()[0],
            54,
        )
        expected = {
            ("admin_pastor", "branch"),
            ("coordinator", "branch"),
            ("team_leader", "team"),
            ("field_worker", "assigned"),
            ("follow_up_volunteer", "assigned"),
        }
        actual = set(self.db.execute(
            """SELECT r.code, rc.scope_mode
               FROM role_capability rc
               JOIN role r ON r.id=rc.role_id
               JOIN capability c ON c.id=rc.capability_id
               WHERE c.code='contacts.followup_report.create' AND c.is_active=1"""
        ))
        self.assertEqual(actual, expected)
        self.assertNotIn(
            ("prayer_intercessor", "assigned"),
            actual,
            "Prayer Intercessors must not receive ordinary visitor follow-up report access.",
        )

    def test_report_is_bound_to_current_explicit_assignment_and_append_only(self):
        author_user = self.profiles["field_worker"][0]
        self.db.execute(
            """INSERT INTO contact_followup_report
               (id,branch_id,contact_id,assignment_id,author_user_id,interaction_type,
                outcome_code,report_body,next_action_at,next_action_note,idempotency_key,created_at)
               VALUES('report-1','report-branch','report-contact','report-assignment',?,
                      'call','follow_up_required','Spoke with the visitor and agreed to call again next week.',
                      NULL,'Call again next week','report-idempotency-1',?)""",
            (author_user, self.now),
        )
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_APPEND_ONLY"):
            self.db.execute("UPDATE contact_followup_report SET report_body='Changed report' WHERE id='report-1'")
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_APPEND_ONLY"):
            self.db.execute("DELETE FROM contact_followup_report WHERE id='report-1'")

    def test_report_cannot_be_submitted_without_a_current_assignment(self):
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_ASSIGNMENT_INVALID"):
            self.db.execute(
                """INSERT INTO contact_followup_report
                   (id,branch_id,contact_id,assignment_id,author_user_id,interaction_type,
                    outcome_code,report_body,idempotency_key,created_at)
                   VALUES('report-unassigned','report-branch','report-contact','missing-assignment',?,
                          'call','other','This report must be rejected.','report-idempotency-2',?)""",
                (self.profiles["field_worker"][0], self.now),
            )

    def test_team_leader_can_report_on_active_work_assigned_to_a_member_of_their_team(self):
        now = self.now
        worker_user = self.profiles["field_worker"][0]
        worker_profile = self.profiles["field_worker"][1]
        leader_user = self.profiles["team_leader"][0]
        leader_profile = self.profiles["team_leader"][1]
        self.db.execute(
            """INSERT INTO team(id,branch_id,name,description,is_active,created_at,updated_at)
               VALUES('report-team','report-branch','Report Team',NULL,1,?,?)""",
            (now, now),
        )
        self.db.execute(
            """INSERT INTO staff_team_membership
               (id,staff_profile_id,team_id,branch_id,membership_role,starts_at,created_by,created_at)
               VALUES('report-team-leader-membership',?,'report-team','report-branch','leader',?,?,?)""",
            (leader_profile, now, self.profiles["admin_pastor"][1], now),
        )
        self.db.execute(
            """INSERT INTO staff_team_membership
               (id,staff_profile_id,team_id,branch_id,membership_role,starts_at,created_by,created_at)
               VALUES('report-team-worker-membership',?,'report-team','report-branch','member',?,?,?)""",
            (worker_profile, now, self.profiles["admin_pastor"][1], now),
        )
        self.db.execute(
            """INSERT INTO followup_task
               (id,list_id,contact_id,branch_id,assignee_user_id,team_id,priority,due_at,status,
                task_note,created_by,completed_at,created_at,updated_at)
               VALUES('report-team-task',NULL,'report-contact','report-branch',?,NULL,3,NULL,'open',
                      'Operational follow-up task',?,NULL,?,?)""",
            (worker_user, self.profiles["admin_pastor"][0], now, now),
        )
        self.db.execute(
            """INSERT INTO contact_followup_report
               (id,branch_id,contact_id,assignment_id,author_user_id,interaction_type,
                outcome_code,report_body,idempotency_key,created_at)
               VALUES('report-team-leader','report-branch','report-contact','report-assignment',?,
                      'visit','connected','The team member completed the first visit and recorded the agreed next step.',
                      'report-team-leader-key',?)""",
            (leader_user, now),
        )
        self.assertEqual(
            self.db.execute(
                "SELECT author_user_id FROM contact_followup_report WHERE id='report-team-leader'"
            ).fetchone()[0],
            leader_user,
        )

    def test_prayer_intercessor_cannot_submit_ordinary_contact_followup_reports(self):
        with self.assertRaisesRegex(sqlite3.IntegrityError, "CONTACT_FOLLOWUP_REPORT_AUTHOR_NOT_AUTHORIZED"):
            self.db.execute(
                """INSERT INTO contact_followup_report
                   (id,branch_id,contact_id,assignment_id,author_user_id,interaction_type,
                    outcome_code,report_body,idempotency_key,created_at)
                   VALUES('report-prayer','report-branch','report-contact','report-assignment',?,
                          'call','other','This role must not write ordinary visitor reports.','report-idempotency-3',?)""",
                (self.profiles["prayer_intercessor"][0], self.now),
            )

    def test_contact_report_notification_category_and_target_are_supported(self):
        recipient_user = self.profiles["admin_pastor"][0]
        self.db.execute(
            """INSERT INTO staff_notification
               (id,branch_id,recipient_user_id,category,title,body,target_type,target_id,idempotency_key,created_at)
               VALUES('report-notification','report-branch',?,'contact_report_submitted',
                      'New follow-up report','A follow-up report is ready for review.',
                      'contact_followup_report','report-1','report-notification-key',?)""",
            (recipient_user, self.now),
        )
        row = self.db.execute(
            "SELECT category,target_type,target_id FROM staff_notification WHERE id='report-notification'"
        ).fetchone()
        self.assertEqual(row, ("contact_report_submitted", "contact_followup_report", "report-1"))
        self.assertEqual(self.db.execute("PRAGMA foreign_key_check").fetchall(), [])


if __name__ == "__main__":
    unittest.main()
