import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");

test("contact-note history uses its dedicated note-read scope for contact filtering", () => {
  const start = worker.indexOf("async function listContactNotes(");
  const end = worker.indexOf("\nasync function ", start + 1);
  assert.ok(start >= 0, "listContactNotes handler must exist");
  assert.ok(end > start, "listContactNotes handler must have a clear boundary");

  const handler = worker.slice(start, end);
  assert.match(handler, /const noteScope = noteAccess\.decision\.scopeMode as ContactScopeMode;/);
  assert.match(handler, /const noteContactPredicate = contactScopePredicate\(\s*noteScope,/);
  assert.match(handler, /\$\{noteContactPredicate\.sql\}/);
  assert.match(handler, /\.\.\.noteContactPredicate\.values/);
  assert.match(handler, /access\.staff\.userId, noteScope/);
  assert.doesNotMatch(
    handler,
    /contactScopePredicate\(\s*access\.decision\.scopeMode/,
    "a broader contacts.read scope must not widen note-history access",
  );
});
