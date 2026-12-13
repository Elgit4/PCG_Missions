import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./TeamAdministrationWorkspace.tsx", import.meta.url), "utf8");

describe("team membership mutation concurrency", () => {
  it("uses a synchronous lock at the shared mutation boundary", () => {
    expect(source).toContain("const mutationInFlight = useRef(false)");
    expect(source).toContain("if (mutationInFlight.current) return false;");
    expect(source).toContain("mutationInFlight.current = true;");
    expect(source).toContain("mutationInFlight.current = false;");
  });

  it("keeps all team and membership changes behind the shared mutation boundary", () => {
    expect(source.match(/await completeMutation\(/g)?.length).toBeGreaterThanOrEqual(6);
  });
});
