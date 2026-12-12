from pathlib import Path
import unittest


ROOT = Path(__file__).resolve().parents[2]


class AuthenticatedAcceptanceRateLimitTests(unittest.TestCase):
    def test_acceptance_harness_respects_the_real_better_auth_sign_in_limit(self):
        auth_source = (ROOT / "cloudflare" / "src" / "auth.ts").read_text(encoding="utf-8")
        harness = (ROOT / "cloudflare" / "scripts" / "run_authenticated_acceptance.mjs").read_text(encoding="utf-8")

        self.assertIn('"/sign-in/email": { window: 60, max: 10 }', auth_source)
        self.assertIn("const remaining = 6_500 - (Date.now() - lastSignInAttemptAt);", harness)
        self.assertIn("10 /sign-in/email attempts per rolling 60 seconds", harness)
        self.assertIn("async function waitForSignInRateLimitSlot()", harness)
        self.assertIn("if (response.status === 429 && attempt < 2)", harness)
        self.assertIn("Math.max(65_000, retryAfter * 1000)", harness)
        self.assertIn("await signIn(firstLoginUser", harness)
        self.assertIn("await signIn(resetTarget", harness)

    def test_prayer_acceptance_uses_ephemeral_grants_without_weakening_production_policy(self):
        harness = (ROOT / "cloudflare" / "scripts" / "run_authenticated_acceptance.mjs").read_text(encoding="utf-8")

        self.assertIn("const prayerDefaultPolicy = await d1(", harness)
        self.assertIn("PRAYER_DEFAULT_POLICY_DENIAL_PASSED", harness)
        self.assertIn("INSERT OR IGNORE INTO role_capability", harness)
        self.assertIn("DELETE FROM role_capability", harness)
        self.assertIn("PRAYER_TEST_GRANTS_REMOVED", harness)


if __name__ == "__main__":
    unittest.main()
