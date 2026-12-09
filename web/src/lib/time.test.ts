import { describe, expect, it } from "vitest";
import { parseDateTimeLocalInTimeZone } from "./time";

describe("parseDateTimeLocalInTimeZone", () => {
  it("stores Ghana branch wall-clock times as the matching UTC instant", () => {
    expect(parseDateTimeLocalInTimeZone("2026-12-10T09:00", "Africa/Accra")?.toISOString())
      .toBe("2026-12-10T09:00:00.000Z");
  });

  it("does not reinterpret branch times using the browser timezone", () => {
    expect(parseDateTimeLocalInTimeZone("2026-12-10T09:00", "America/New_York")?.toISOString())
      .toBe("2026-12-10T14:00:00.000Z");
  });

  it("rejects nonexistent daylight-saving local times", () => {
    expect(parseDateTimeLocalInTimeZone("2026-03-08T02:30", "America/New_York"))
      .toBeNull();
  });

  it("rejects malformed and impossible calendar values", () => {
    expect(parseDateTimeLocalInTimeZone("2026-02-30T09:00", "Africa/Accra")).toBeNull();
    expect(parseDateTimeLocalInTimeZone("not-a-date", "Africa/Accra")).toBeNull();
  });
});
