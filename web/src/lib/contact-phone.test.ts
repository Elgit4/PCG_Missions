import { describe, expect, it } from "vitest";
import { normalizeContactPhoneNumber } from "./contact-phone";

describe("normalizeContactPhoneNumber", () => {
  it.each([
    ["0241234567", "+233241234567"],
    ["024 123 4567", "+233241234567"],
    ["(024) 123-4567", "+233241234567"],
    ["233241234567", "+233241234567"],
    ["+233 24 123 4567", "+233241234567"],
    ["+14155552671", "+14155552671"],
    ["00442079460000", "+442079460000"],
  ])("normalizes %s", (input, expected) => {
    expect(normalizeContactPhoneNumber(input)).toBe(expected);
  });

  it.each(["", "024123456", "02412345678", "123456789", "024-ABC-4567", "+0123456789"])(
    "rejects invalid input %s",
    (input) => expect(normalizeContactPhoneNumber(input)).toBeNull(),
  );
});
