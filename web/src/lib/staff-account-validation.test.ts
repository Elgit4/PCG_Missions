import { describe, expect, it } from "vitest";
import type { StaffAccountCreateInput } from "./cmi-api";
import { validateStaffAccountCreateInput } from "./staff-account-validation";

function input(overrides: Partial<StaffAccountCreateInput> = {}): StaffAccountCreateInput {
  return {
    branch_id: "branch-1",
    full_name: "Nanasei Boateng",
    email: "nanaseiboateng15@gmail.com",
    role_code: "field_worker",
    reason: "Appointed as a field worker for visitor follow-up.",
    ...overrides,
  };
}

describe("validateStaffAccountCreateInput", () => {
  it("rejects names that become too short after trimming", () => {
    expect(validateStaffAccountCreateInput(input({ full_name: "   " }))?.field).toBe("full_name");
    expect(validateStaffAccountCreateInput(input({ full_name: " A " }))?.field).toBe("full_name");
  });

  it("validates a trimmed login email address", () => {
    expect(validateStaffAccountCreateInput(input({ email: "   " }))?.field).toBe("email");
    expect(validateStaffAccountCreateInput(input({ email: "nanasei@@gmail.com" }))?.field).toBe("email");
    expect(validateStaffAccountCreateInput(input({ email: "a".repeat(245) + "@gmail.com" }))?.field).toBe("email");
  });

  it("accepts the reported Gmail address with a trailing newline and rejects a trailing backslash", () => {
    expect(validateStaffAccountCreateInput(input({
      email: "nanaseiboateng15@gmail.com",
    }))).toBeNull();
    expect(validateStaffAccountCreateInput(input({
      email: "nanaseiboateng15@gmail.com\\n",
    }))).toBeNull();
    expect(validateStaffAccountCreateInput(input({
      email: "nanaseiboateng15@gmail.com\\",
    }))?.field).toBe("email");
  });

  it("requires a standard role and routes Admin/Pastor through dual control", () => {
    const result = validateStaffAccountCreateInput(
      input({ role_code: "admin_pastor" as StaffAccountCreateInput["role_code"] }),
    );
    expect(result?.field).toBe("role_code");
    expect(result?.message).toContain("two-person approval");
  });

  it("rejects a reason that is too short after trimming", () => {
    const result = validateStaffAccountCreateInput(input({ reason: "         x         " }));
    expect(result?.field).toBe("reason");
    expect(result?.message).toContain("10–500 characters");
  });

  it("accepts normalized values within the Worker limits", () => {
    expect(validateStaffAccountCreateInput(input({
      full_name: "  Nanasei Boateng  ",
      email: "  NANASEIBOATENG15@GMAIL.COM ",
      reason: "  Appointment approved by the church leadership.  ",
    }))).toBeNull();
  });

  it("rejects reasons longer than 500 characters after trimming", () => {
    expect(validateStaffAccountCreateInput(input({ reason: "x".repeat(501) }))?.field).toBe("reason");
  });
});
