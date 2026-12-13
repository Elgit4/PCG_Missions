import { describe, expect, it } from "vitest";
import { AuthClientError } from "./auth";
import { CmiApiError } from "./cmi-api";
import { formatApplicationError } from "./error-messages";

describe("formatApplicationError", () => {
  it("does not expose raw network diagnostics", () => {
    const error = new CmiApiError(0, "NETWORK_ERROR", "Fetch failed: internal proxy detail", null);
    expect(formatApplicationError(error)).toBe("We couldn't reach the PCG Missions service. Check your internet connection and try again.");
  });

  it("explains permission failures without exposing backend details", () => {
    const error = new CmiApiError(403, "FORBIDDEN", "database policy name", "req-123");
    expect(formatApplicationError(error)).toContain("You don't have permission");
    expect(formatApplicationError(error)).toContain("req-123");
    expect(formatApplicationError(error)).not.toContain("database policy");
  });

  it("explains validation and upload failures", () => {
    expect(formatApplicationError(new CmiApiError(422, "INVALID_INPUT", "raw validation", null))).toContain("Some information is missing or invalid");
    expect(formatApplicationError(new CmiApiError(413, "PAYLOAD_TOO_LARGE", "raw body", null))).toContain("too large");
    expect(formatApplicationError(new CmiApiError(415, "UNSUPPORTED_MEDIA", "raw mime", null))).toContain("file type isn't supported");
  });

  it("explains staff account validation failures without hiding the request reference", () => {
    const error = new CmiApiError(400, "INVALID_STAFF_ACCOUNT_DETAILS", "raw worker details", "staff-ref-123");
    const message = formatApplicationError(error);
    expect(message).toContain("full name");
    expect(message).toContain("login email");
    expect(message).toContain("10–500 characters");
    expect(message).toContain("staff-ref-123");
    expect(message).not.toContain("raw worker details");
  });

  it("routes Admin/Pastor staff creation through dual control", () => {
    const error = new CmiApiError(400, "ADMIN_PASTOR_REQUIRES_DUAL_CONTROL", "raw worker details", null);
    expect(formatApplicationError(error)).toContain("two-person Admin/Pastor access request");
  });

  it("explains duplicate staff login emails and directs administrators to password recovery", () => {
    const error = new CmiApiError(409, "STAFF_EMAIL_ALREADY_IN_USE", "raw database constraint", "duplicate-staff-ref");
    const message = formatApplicationError(error);
    expect(message).toContain("A login account already uses this email");
    expect(message).toContain("no second account was created");
    expect(message).toContain("Admin/Pastor-approved password reset");
    expect(message).toContain("duplicate-staff-ref");
    expect(message).not.toContain("raw database constraint");
  });

  it("explains unavailable role and secure provisioning failures", () => {
    expect(formatApplicationError(new CmiApiError(400, "ROLE_NOT_AVAILABLE", "raw", null))).toContain("standard roles currently shown");
    expect(formatApplicationError(new CmiApiError(503, "STAFF_AUTH_ADMIN_UNAVAILABLE", "raw", null))).toContain("Secure sign-in setup did not complete");
    expect(formatApplicationError(new CmiApiError(503, "STAFF_ACCOUNT_PROVISIONING_FAILED", "raw", null))).toContain("do not create a duplicate account");
  });

  it("avoids blind refresh instructions for conflicts and uncertain staff provisioning", () => {
    const conflict = formatApplicationError(new CmiApiError(409, "CONFLICT", "raw conflict", "conflict-ref"));
    expect(conflict).toContain("Review the latest record");
    expect(conflict).not.toMatch(/refresh/i);

    const provisioning = formatApplicationError(new CmiApiError(503, "STAFF_ACCOUNT_PROVISIONING_FAILED", "raw provisioning", "provision-ref"));
    expect(provisioning).toContain("Check the Staff list for an existing account");
    expect(provisioning).not.toMatch(/refresh/i);
  });

  it("uses a generic credential message to avoid account enumeration", () => {
    const error = new AuthClientError(400, "invalid_credentials", "raw auth response");
    expect(formatApplicationError(error)).toContain("The email address or password isn't correct");
    expect(formatApplicationError(error)).toContain("Forgot password?");
    expect(formatApplicationError(error)).toContain("administrator-approved replacement");
  });

  it("routes expired temporary passwords to the administrator-approved replacement flow", () => {
    const error = new CmiApiError(403, "PASSWORD_SETUP_EXPIRED", "raw expiry detail", "expired-temp-ref");
    const message = formatApplicationError(error);
    expect(message).toContain("temporary password has expired");
    expect(message).toContain("Sign-in has been ended");
    expect(message).toContain("authorised Admin/Pastor");
    expect(message).toContain("expired-temp-ref");
    expect(message).not.toContain("raw expiry detail");
  });

  it("explains team-placement eligibility conflicts with actionable next steps", () => {
    const firstLogin = new CmiApiError(
      409, "STAFF_FIRST_LOGIN_REQUIRED_FOR_TEAM_PLACEMENT", "raw worker detail", "team-first-login-ref",
    );
    const duplicate = new CmiApiError(
      409, "TEAM_MEMBER_ALREADY_ACTIVE", "raw constraint detail", "team-duplicate-ref",
    );
    const branchScope = new CmiApiError(
      422, "STAFF_NOT_ACTIVE_IN_BRANCH", "raw scope detail", null,
    );

    expect(formatApplicationError(firstLogin)).toContain("complete the first-login password change");
    expect(formatApplicationError(firstLogin)).toContain("team-first-login-ref");
    expect(formatApplicationError(duplicate)).toContain("already on the selected team");
    expect(formatApplicationError(duplicate)).toContain("team-duplicate-ref");
    expect(formatApplicationError(branchScope)).toContain("active assignment in the selected branch");
    expect(formatApplicationError(firstLogin)).not.toContain("raw worker detail");
    expect(formatApplicationError(duplicate)).not.toContain("raw constraint detail");
  });

  it("does not tell staff to refresh and retry when a server failure leaves the save result uncertain", () => {
    for (const status of [500, 503]) {
      const message = formatApplicationError(new CmiApiError(status, "INTERNAL_ERROR", "stack trace", "trace-456"));
      expect(message).toContain("couldn't confirm whether the change was saved");
      expect(message).toMatch(/check whether the change appears/i);
      expect(message).toContain("Reference: trace-456");
      expect(message).not.toMatch(/refresh before retrying/i);
      expect(message).not.toContain("stack trace");
    }
  });
});
