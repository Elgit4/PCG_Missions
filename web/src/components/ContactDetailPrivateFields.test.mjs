import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./ContactDetailDialog.tsx", import.meta.url), "utf8");

describe("contact edit private fields", () => {
  it("only submits age range and language with the private-field capability", () => {
    expect(source).toMatch(/\.\.\.\(canUpdatePrivateFields \? \{\s+age_range:[\s\S]+?preferred_language:/);
  });
});
