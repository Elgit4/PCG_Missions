import { execFileSync } from "node:child_process";

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Non-finite D1 parameter.");
    return String(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  return "'" + String(value).replace(/'/g, "''") + "'";
}

export function createBrowserAcceptanceD1({
  mode,
  databaseName,
  persistTo = ".wrangler/acceptance-state",
  wranglerConfig = "wrangler.restore-rehearsal.toml",
  execute = execFileSync,
}) {
  if (mode !== "local" && mode !== "remote") {
    throw new Error('PCG_D1_MODE must be "local" or "remote".');
  }
  if (!databaseName?.trim()) {
    throw new Error("A D1 database name is required for browser acceptance.");
  }

  return async function d1(sql, params = []) {
    let index = 0;
    const statement = sql.replace(/\?/g, () => {
      if (index >= params.length) throw new Error("D1 parameter count mismatch.");
      return sqlLiteral(params[index++]);
    });
    if (index !== params.length) throw new Error("D1 parameter count mismatch.");

    const args = [
      "wrangler", "d1", "execute", databaseName,
      mode === "local" ? "--local" : "--remote",
      "--json", "--yes",
    ];
    if (mode === "local") args.push("--persist-to", persistTo);
    args.push("--config", wranglerConfig, "--command", statement);

    const output = execute("npx", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    });
    const payload = JSON.parse(output);
    if (!Array.isArray(payload) || payload[0]?.success !== true) {
      const target = mode === "local" ? "local" : "remote isolated";
      throw new Error(`Temporary ${target} D1 browser-acceptance query failed: ` + output.slice(0, 1000));
    }
    return payload[0].results ?? [];
  };
}
