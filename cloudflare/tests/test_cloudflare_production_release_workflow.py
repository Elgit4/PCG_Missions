from pathlib import Path
import tomllib
import unittest


ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"


class CloudflareProductionReleaseWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.production = (WORKFLOWS / "cloudflare-production-worker-deploy.yml").read_text(encoding="utf-8")
        cls.preview = (WORKFLOWS / "cloudflare-preview-deploy.yml").read_text(encoding="utf-8")
        cls.preview_runtime_smoke = (WORKFLOWS / "cloudflare-preview-runtime-smoke.yml").read_text(encoding="utf-8")
        cls.restore = (WORKFLOWS / "cloudflare-d1-restore-rehearsal.yml").read_text(encoding="utf-8")
        cls.restore_trigger = (WORKFLOWS / "cloudflare-d1-restore-rehearsal-trigger.yml").read_text(encoding="utf-8")
        cls.production_data_restore = (WORKFLOWS / "cloudflare-production-data-restore-rehearsal.yml").read_text(encoding="utf-8")
        cls.staff_acceptance = (WORKFLOWS / "staff-credential-acceptance.yml").read_text(encoding="utf-8")

    def test_production_requires_full_restore_and_authenticated_acceptance(self):
        self.assertIn("uses: ./.github/workflows/cloudflare-d1-restore-rehearsal.yml", self.production)
        self.assertIn("needs: [production-roster-preflight, restore-rehearsal]", self.production)
        self.assertIn("needs.restore-rehearsal.result == 'success'", self.production)
        self.assertIn("inputs.confirm_production == 'DEPLOY-PRODUCTION'", self.production)

    def test_read_only_staff_preflight_runs_before_expensive_restore_rehearsal(self):
        self.assertIn("production-roster-preflight:", self.production)
        self.assertIn("restore-rehearsal:\n    needs: production-roster-preflight", self.production)
        self.assertIn("production-data-restore-rehearsal:\n    needs: [production-roster-preflight, restore-rehearsal]", self.production)
        self.assertIn("production-worker:\n    needs: [production-roster-preflight, restore-rehearsal, production-data-restore-rehearsal]", self.production)
        self.assertIn("needs.production-roster-preflight.result == 'success'", self.production)
        self.assertIn("needs.production-data-restore-rehearsal.result == 'success'", self.production)
        self.assertIn("Require active Admin/Pastor owner and verify preserved staff identity state before restore rehearsal", self.production)

    def test_expensive_remote_restore_rehearsal_is_manual_only_unless_called_by_guarded_release(self):
        self.assertIn("workflow_dispatch:", self.restore_trigger)
        self.assertNotIn("\n  push:", self.restore_trigger)
        self.assertNotIn("\n  pull_request:", self.restore_trigger)
        self.assertIn("workflow_call:", self.restore)
        self.assertIn("workflow_dispatch:", self.restore)
        self.assertNotIn("\n  push:", self.restore)
        self.assertNotIn("\n  pull_request:", self.restore)
        self.assertIn("uses: ./.github/workflows/cloudflare-d1-restore-rehearsal.yml", self.production)
        self.assertIn("needs: [production-roster-preflight, restore-rehearsal]", self.production)

    def test_preview_and_production_health_gates_require_schema_64(self):
        self.assertIn("schema_version!==64", self.preview)
        self.assertIn("schema_version!==64", self.production)
        self.assertIn("Number(row.schema_version) !== 64", self.production)
        self.assertIn("Number(row.migration_count) !== 64", self.production)

    def test_restore_rehearsal_verifies_schema_64_bookmark_and_migration_ledger(self):
        self.assertIn('if [ "$SCHEMA" = "64" ]', self.restore)
        self.assertIn('[ "$MIGRATIONS" = "$EXPECTED_MIGRATIONS" ]', self.restore)
        self.assertIn("schema_version=64", self.restore)


    def test_production_data_clone_rehearses_all_migrations_and_staff_deletion_before_restore(self):
        workflow = self.production_data_restore
        self.assertIn("d1 migrations apply", workflow)
        self.assertIn("Number(row.schema_version)!==64", workflow)
        self.assertIn("Number(r.schema_version)!==64", workflow)
        self.assertIn("Number(r.migration_count)!==64", workflow)
        self.assertIn("Number(row.migration_id_sum)!==2080", workflow)
        self.assertIn("Preflight owner-directed deletion on the migrated production-data clone", workflow)
        self.assertIn("Rehearse the exact owner-directed permanent-deletion SQL on the clone", workflow)
        self.assertIn("--file scripts/reconcile_owner_directed_staff_cleanup.sql", workflow)
        self.assertIn("staff_account_deletion_audit", workflow)
        self.assertIn("DELETE FROM verification", (ROOT / "cloudflare" / "scripts" / "reconcile_owner_directed_staff_cleanup.sql").read_text(encoding="utf-8"))
        self.assertNotIn("verifications_remaining", workflow)
        self.assertNotIn("owner_directed_verifications_remaining", self.production)
        self.assertIn("credentials_remaining:0", workflow)
        self.assertIn("profile_pii_remaining:0", workflow)
        self.assertIn("auth_pii_remaining:0", workflow)
        self.assertIn("invitation_pii_remaining:0", workflow)
        self.assertIn("PRAGMA foreign_key_check", workflow)
        self.assertLess(workflow.index("d1 migrations apply"), workflow.index("Rehearse the exact owner-directed permanent-deletion SQL on the clone"))
        self.assertLess(workflow.index("Rehearse the exact owner-directed permanent-deletion SQL on the clone"), workflow.index("Capture clone bookmark, write a controlled probe, restore and recheck"))

    def test_production_preflight_accepts_schema_63_as_the_latest_release_candidate(self):
        self.assertIn("[45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64]", self.production)

    def test_live_sms_stays_disabled_and_production_secrets_are_conditionally_required(self):
        config = tomllib.loads((ROOT / "cloudflare" / "wrangler.toml").read_text(encoding="utf-8"))
        self.assertEqual(config["env"]["production"]["vars"]["SMS_LIVE_ENABLED"], "false")
        self.assertEqual(config["env"]["preview"]["vars"]["SMS_LIVE_ENABLED"], "false")
        self.assertIn("if (liveEnabled)", self.production)
        for secret in ("ARKESEL_API_KEY", "ARKESEL_WEBHOOK_SECRET", "ARKESEL_SENDER_ID"):
            self.assertIn(secret, self.production)

    def test_owner_directed_staff_preservation_is_read_only_and_precedes_worker_deploy(self):
        self.assertIn("owner_directed_orphan_profiles", self.production)
        self.assertIn("owner_directed_stale_assignments", self.production)
        self.assertIn("Verify owner-directed staff identity preservation without deletion", self.production)
        self.assertIn("deletion_audits", self.production)
        self.assertIn("role_revocation_audits", self.production)
        self.assertIn("credentials_remaining", self.production)
        self.assertIn("sessions_remaining", self.production)
        self.assertIn("Read-only staff preservation gate passed", self.production)
        self.assertNotIn("scripts/reconcile_owner_directed_staff_cleanup.sql", self.production)
        self.assertNotIn("Permanently delete owner-directed staff credentials and anonymize identities", self.production)
        self.assertLess(
            self.production.index("Verify production schema and migration ledger after migration"),
            self.production.index("Verify owner-directed staff identity preservation without deletion"),
        )
        self.assertLess(
            self.production.index("Verify owner-directed staff identity preservation without deletion"),
            self.production.index("Deploy reviewed Worker code to production"),
        )

    def test_staff_cleanup_sql_is_rehearsed_only_on_isolated_production_clone(self):
        cleanup = (ROOT / "cloudflare" / "scripts" / "reconcile_owner_directed_staff_cleanup.sql").read_text(encoding="utf-8")
        for statement in (
            "UPDATE staff_profile",
            "deleted_at",
            "deleted_by_profile_id",
            "deletion_branch_id",
            "DELETE FROM staff_notification",
            "DELETE FROM staff_push_subscription",
            "DELETE FROM verification",
            "DELETE FROM session",
            "DELETE FROM account",
            'UPDATE "user"',
            "UPDATE staff_invitation",
            "UPDATE staff_password_reset_request",
            "INSERT OR IGNORE INTO staff_account_deletion_audit",
            "'account_deleted'",
            "'owner_directed_account_deletion_reconciled'",
        ):
            self.assertIn(statement, cleanup)
        self.assertIn("--file scripts/reconcile_owner_directed_staff_cleanup.sql", self.production_data_restore)
        self.assertNotIn("--file scripts/reconcile_owner_directed_staff_cleanup.sql", self.production)
        self.assertNotIn("DELETE FROM account", self.production)
        self.assertIn("Read-only staff preservation gate passed", self.production)
        self.assertIn("summary.owner_directed_non_team_leader_roles === 0", self.production)
        self.assertIn("summary.owner_directed_active_responsibilities === 0", self.production)
        self.assertIn("summary.owner_directed_sessions === 0", self.production)

    def test_owner_deletion_preflight_is_compatible_with_schema_45(self):
        preflight = self.production.split("restore-rehearsal:", 1)[0]
        self.assertIn("staff_account_audit deletion_audit", preflight)
        self.assertIn("owner_directed_deleted_profiles", preflight)
        self.assertNotIn("s.deleted_at", preflight)

    def test_production_marker_check_uses_repository_root_from_cloudflare_working_directory(self):
        self.assertIn('      - ".github/production/DEPLOY-PRODUCTION-2026-12-03"', self.production)
        self.assertIn('marker_file="$GITHUB_WORKSPACE/.github/production/DEPLOY-PRODUCTION-2026-12-03"', self.production)
        self.assertIn('test -f "$marker_file"', self.production)
        self.assertIn('test "$(cat "$marker_file")" = "DEPLOY-PRODUCTION"', self.production)
        self.assertIn('test "$changed_files" = ".github/production/DEPLOY-PRODUCTION-2026-12-03"', self.production)
        self.assertNotIn('      - ".github/production/DEPLOY-PRODUCTION"', self.production)
        self.assertNotIn("test -f .github/production/DEPLOY-PRODUCTION-2026-12-03", self.production)

    def test_current_source_gates_accept_successful_main_migration_or_release_candidate_branch_runs(self):
        self.assertIn("for source_branch in main migration/cloudflare-auth-consolidation feat/unified-dark-mode-system; do", self.production)
        self.assertIn('branch="$source_branch"', self.production)
        self.assertIn("sort -u", self.production)

    def test_production_data_clone_accepts_pending_or_already_reconciled_team_leader_cleanup(self):
        workflow = self.production_data_restore
        self.assertIn("const teamLeaderRoles = Number(row?.team_leader_roles)", workflow)
        self.assertIn("![0,1].includes(teamLeaderRoles)", workflow)
        self.assertIn("deletionAudits+teamLeaderRoles!==2", workflow)
        self.assertIn("roleRevocationAudits+teamLeaderRoles!==1", workflow)
        self.assertNotIn("Number(row.team_leader_roles)!==1", workflow)
        self.assertIn("idempotent owner-directed deletion reconciliation", workflow)

    def test_final_production_staff_gate_preserves_identities_without_mutation(self):
        workflow = self.production
        step = workflow.split(
            "- name: Verify owner-directed staff identity preservation without deletion",
            1,
        )[1].split("- name: Verify production D1 write budget for Better Auth session storage", 1)[0]
        self.assertIn("owner_directed_targets: 2", step)
        self.assertIn("deleted_profiles: 2", step)
        self.assertIn("deletion_audits: 2", step)
        self.assertIn("credentials_remaining: 0", step)
        self.assertIn("sessions_remaining: 0", step)
        self.assertIn("role_revocation_audits: 1", step)
        self.assertIn("Read-only staff preservation gate passed", step)
        self.assertNotIn("DELETE FROM", step)
        self.assertNotIn("reconcile_owner_directed_staff_cleanup.sql", step)

    def test_production_cron_verification_reads_cloudflare_schedules_envelope(self):
        self.assertIn("const schedules = response?.result?.schedules", self.production)
        self.assertIn("!Array.isArray(schedules)", self.production)
        self.assertIn('actual[0] !== "*/15 * * * *"', self.production)
        self.assertNotIn("const schedules = response?.result ?? []", self.production)

    def test_production_accepts_null_for_anonymous_better_auth_session(self):
        self.assertIn(
            'if(p!==null && (typeof p!=="object" || Array.isArray(p) || p.error)) process.exit(1)',
            self.production,
        )
        self.assertNotIn("if(p===null || (typeof p!==\"object\"))", self.production)

    def test_production_cutover_requires_owner_but_allows_onboarded_staff(self):
        required_roles = (
            "admin_pastor",
            "coordinator",
            "team_leader",
            "field_worker",
            "follow_up_volunteer",
            "prayer_intercessor",
        )
        for role in required_roles:
            self.assertIn("'" + role + "'", self.production)

        self.assertIn("summary.configured_role_catalogue !== 6", self.production)
        self.assertNotIn("summary.auth_users === 1", self.production)
        self.assertNotIn("summary.password_users === 1", self.production)
        self.assertIn("summary.active_staff_profiles >= 1", self.production)
        self.assertNotIn("summary.active_staff_profiles === 1", self.production)
        self.assertNotIn("summary.assigned_role_codes === 1", self.production)
        self.assertIn("summary.active_profiles_without_role === summary.owner_directed_orphan_profiles", self.production)
        self.assertIn("summary.assignments_on_inactive_profiles === summary.owner_directed_stale_assignments", self.production)
        self.assertIn("summary.invalid_first_login_setups === summary.owner_directed_orphan_profiles", self.production)
        self.assertIn("summary.owner_directed_orphan_profiles <= 1", self.production)
        self.assertIn("summary.owner_directed_stale_assignments <= 1", self.production)
        self.assertIn("summary.active_staff_without_credential === 0", self.production)
        self.assertIn("if (!rosterReady)", self.production)
        self.assertIn("Production cutover blocked:", self.production)
        self.assertIn("needs: [production-roster-preflight, restore-rehearsal]", self.production)
        self.assertIn("needs: [production-roster-preflight, restore-rehearsal, production-data-restore-rehearsal]", self.production)
        self.assertIn("needs.production-roster-preflight.result == 'success'", self.production)
        self.assertIn("Additional staff accounts may be added through staff account creation and first-login onboarding", self.production)
        self.assertNotIn("Production will enter Admin/Pastor bootstrap mode.", self.production)

    def test_routine_preview_does_not_import_from_legacy_postgres_or_probe_rate_limit_writes(self):
        self.assertNotIn("SUPABASE_SOURCE_DB_URL", self.preview)
        self.assertNotIn("scripts/import_supabase_auth_credentials.py", self.preview)
        self.assertNotIn("postgresql-client", self.preview)
        self.assertNotIn("INSERT INTO rateLimit", self.preview)
        self.assertNotIn("DELETE FROM rateLimit", self.preview)

    def test_routine_preview_does_not_run_the_full_restore_rehearsal(self):
        self.assertNotIn("restore-rehearsal:", self.preview)
        self.assertNotIn("needs: restore-rehearsal", self.preview)

    def test_new_preview_release_uses_a_fresh_concurrency_group(self):
        self.assertIn("pcg-missions-preview-release-v3", self.preview)

    def test_legacy_destructive_test_login_reset_is_retired(self):
        self.assertFalse((ROOT / ".github" / "workflows" / "pcg-test-account-reset.yml").exists())
        self.assertFalse((ROOT / "cloudflare" / "scripts" / "preflight_test_staff_login_cleanup.sql").exists())
        self.assertFalse((ROOT / "cloudflare" / "scripts" / "remove_test_staff_logins.sql").exists())
        self.assertNotIn("scripts/reconcile_owner_directed_staff_cleanup.sql", self.production)
        self.assertIn("scripts/reconcile_owner_directed_staff_cleanup.sql", self.production_data_restore)
        self.assertNotIn("remove_test_staff_logins.sql", self.production)
        self.assertNotIn("preflight_test_staff_login_cleanup.sql", self.production)

    def test_followup_cron_is_production_only(self):
        config = tomllib.loads((ROOT / "cloudflare" / "wrangler.toml").read_text(encoding="utf-8"))
        self.assertEqual(
            config["env"]["production"]["triggers"]["crons"],
            ["*/15 * * * *"],
        )
        self.assertNotIn("triggers", config)
        self.assertNotIn("triggers", config["env"].get("preview", {}))
        self.assertIn("/workers/scripts/pcg-missions-api-production/schedules", self.production)
        self.assertIn('actual[0] !== "*/15 * * * *"', self.production)
        self.assertIn("Production follow-up reminder Cron is active", self.production)

    def test_preview_runtime_smoke_waits_for_successful_preview_release(self):
        workflow = self.preview_runtime_smoke
        self.assertIn("workflow_run:", workflow)
        self.assertIn("PCG Missions Cloudflare Auth Preview Release", workflow)
        self.assertIn("types:", workflow)
        self.assertIn("- completed", workflow)
        self.assertIn("branches:", workflow)
        self.assertIn("- main", workflow)
        self.assertIn("github.event.workflow_run.conclusion == 'success'", workflow)
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("  push:", workflow)


    def test_preview_runtime_smoke_tracks_schema_64_on_worker_and_pages(self):
        workflow = self.preview_runtime_smoke
        self.assertEqual(workflow.count("p.schema_version!==64"), 2)
        self.assertIn("Apply forward-only schema 64 to the isolated EU preview D1", self.preview)
        self.assertIn("schema_version!==64", self.preview)
        self.assertIn("cloudflare-preview-runtime-smoke.yml", self.preview)
        self.assertIn("schema 64 health", workflow)
        self.assertNotIn("schema_version!==54", workflow)
        self.assertNotIn("schema 54 health", workflow)


    def test_staff_acceptance_runs_on_pr_manual_and_guarded_production_marker_push(self):
        workflow = self.staff_acceptance
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("pull_request:", workflow)
        self.assertIn("branches:", workflow)
        self.assertIn("- main", workflow)
        push_start = workflow.index("\n  push:")
        permissions_start = workflow.index("\npermissions:", push_start)
        push = workflow[push_start:permissions_start]
        self.assertIn(".github/production/DEPLOY-PRODUCTION-2026-12-03", push)
        self.assertIn("local-authenticated-acceptance:", workflow)
        self.assertIn("Run authenticated API and browser acceptance", workflow)
        self.assertIn("AUTHENTICATED_API_AND_BROWSER_ACCEPTANCE_PASSED", workflow)
        self.assertIn("node scripts/run_browser_acceptance.mjs", workflow)


if __name__ == "__main__":
    unittest.main()
