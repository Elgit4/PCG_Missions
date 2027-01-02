import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class ReleaseSchemaVersionTest(unittest.TestCase):
    def test_release_workflows_expect_latest_migration(self):
        latest = max(int(p.name[:4]) for p in (ROOT / "cloudflare/migrations").glob("*.sql"))
        names = ["preview-deploy", "preview-runtime-smoke", "production-worker-deploy",
                 "production-data-restore-rehearsal", "d1-restore-rehearsal"]
        pattern = re.compile(r"schema_version(?:\))?\s*(?:!==|=)\s*(\d+)")
        for name in names:
            text = (ROOT / f".github/workflows/cloudflare-{name}.yml").read_text()
            found = {int(v) for v in pattern.findall(text)}
            self.assertEqual(found, {latest}, name)


if __name__ == "__main__":
    unittest.main()
