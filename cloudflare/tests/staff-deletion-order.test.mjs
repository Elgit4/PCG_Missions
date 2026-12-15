import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("staff deletion creates its profile tombstone before anonymizing accepted invitation PII", () => {
  const start = source.indexOf("const tombstoneEmail =");
  assert.notEqual(start, -1, "the staff deletion handler must define its tombstone identity");
  const deletion = source.slice(start, source.indexOf("async function listAdminRevocationRequests", start));
  const profileTombstone = deletion.indexOf("UPDATE staff_profile\n      SET account_status = 'inactive'");
  const invitationAnonymization = deletion.indexOf("UPDATE staff_invitation\n      SET email = ?");
  assert.notEqual(profileTombstone, -1, "the schema-53 profile tombstone update must be present");
  assert.notEqual(invitationAnonymization, -1, "accepted invitation PII must be anonymized");
  assert.ok(
    profileTombstone < invitationAnonymization,
    "migration 0053 only permits invitation PII changes after deleted_at is set",
  );
});
