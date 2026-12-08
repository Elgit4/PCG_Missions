import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserAcceptanceD1 } from "../scripts/browser_acceptance_d1.mjs";

function fakeExecutor(calls) {
  return (_command, args, options) => {
    calls.push({ args, options });
    return JSON.stringify([{ success: true, results: [{ ok: 1 }] }]);
  };
}

test("browser acceptance keeps routine CI queries on isolated local D1", async () => {
  const calls = [];
  const d1 = createBrowserAcceptanceD1({
    mode: "local",
    databaseName: "pcg-missions-local-acceptance",
    persistTo: ".wrangler/acceptance-state",
    wranglerConfig: "wrangler.test.toml",
    execute: fakeExecutor(calls),
  });

  assert.deepEqual(await d1("SELECT * FROM session WHERE userId=?", ["qa'user"]), [{ ok: 1 }]);
  assert.deepEqual(calls[0].args, [
    "wrangler", "d1", "execute", "pcg-missions-local-acceptance",
    "--local", "--json", "--yes",
    "--persist-to", ".wrangler/acceptance-state",
    "--config", "wrangler.test.toml",
    "--command", "SELECT * FROM session WHERE userId='qa''user'",
  ]);
  assert.equal(calls[0].options.encoding, "utf8");
});

test("production-data release rehearsal queries its isolated remote D1 database", async () => {
  const calls = [];
  const d1 = createBrowserAcceptanceD1({
    mode: "remote",
    databaseName: "pcg-missions-restore-rehearsal-123-1",
    wranglerConfig: "wrangler.restore-rehearsal.toml",
    execute: fakeExecutor(calls),
  });

  assert.deepEqual(await d1("UPDATE session SET expiresAt=? WHERE id=?", [123456789, "session-1"]), [{ ok: 1 }]);
  assert.deepEqual(calls[0].args, [
    "wrangler", "d1", "execute", "pcg-missions-restore-rehearsal-123-1",
    "--remote", "--json", "--yes",
    "--config", "wrangler.restore-rehearsal.toml",
    "--command", "UPDATE session SET expiresAt=123456789 WHERE id='session-1'",
  ]);
  assert.equal(calls[0].args.includes("--persist-to"), false);
});

test("browser acceptance rejects unsupported D1 modes and unsafe parameter counts", async () => {
  assert.throws(() => createBrowserAcceptanceD1({
    mode: "production",
    databaseName: "pcg-missions-production",
  }), /PCG_D1_MODE must be "local" or "remote"/);

  const d1 = createBrowserAcceptanceD1({
    mode: "local",
    databaseName: "pcg-missions-local-acceptance",
    execute: fakeExecutor([]),
  });
  await assert.rejects(() => d1("SELECT ?", []), /D1 parameter count mismatch/);
  await assert.rejects(() => d1("SELECT 1", [1]), /D1 parameter count mismatch/);
});
