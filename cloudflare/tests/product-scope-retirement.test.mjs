import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(new URL("../migrations/0052_retire_removed_module_capabilities.sql", import.meta.url), "utf8");

test("standalone event registration capability is retired while attendance and public event capabilities remain", () => {
  assert.match(migration, /COUNT\(\*\) FROM capability WHERE code IN \([\s\S]*'event\.registration\.manage\.scoped'[\s\S]*\) = 19/);
  assert.match(migration, /UPDATE capability\s+SET is_active = 0\s+WHERE code IN \([\s\S]*'event\.registration\.manage\.scoped'/);
  const retired = migration.slice(migration.indexOf("UPDATE capability"), migration.indexOf("UPDATE app_meta"));
  for (const retained of [
    "event.checkin.scoped",
    "event.closeout.review",
    "event.closeout.submit",
    "event.manage.scoped",
    "event.read.scoped",
  ]) assert.doesNotMatch(retired, new RegExp("'" + retained.replaceAll(".", "\\.") + "'"));
});

test("capability retirement preserves catalogue rows and historical grants", () => {
  assert.doesNotMatch(migration, /DELETE\s+FROM\s+(?:capability|role_capability)/i);
  assert.match(migration, /SET is_active = 0/);
});
