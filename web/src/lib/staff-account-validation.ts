import type { StaffAccountCreateInput } from "./cmi-api";

const STAFF_EMAIL_PATTERN =
  /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

const STANDARD_STAFF_ROLES = new Set<StaffAccountCreateInput["role_code"]>([
  "coordinator",
  "team_leader",
  "field_worker",
  "follow_up_volunteer",
  "prayer_intercessor",
]);

export interface StaffAccountValidationError {
  field: "full_name" | "email" | "role_code" | "reason";
  message: string;
}

/**
 * Validate the normalized values sent to the Worker, not the raw DOM values.
 * The Worker trims these fields and applies the same bounds before provisioning.
 */
export function validateStaffAccountCreateInput(
  input: StaffAccountCreateInput,
): StaffAccountValidationError | null {
  const fullName = input.full_name.trim();
  const email = input.email.trim().toLowerCase();
  const reason = input.reason.trim();

  if (fullName.length < 2 || fullName.length > 180) {
    return {
      field: "full_name",
      message: "Enter a staff member's full name using 2–180 characters.",
    };
  }

  const emailSeparator = email.lastIndexOf("@");
  if (
    email.length > 254 ||
    emailSeparator < 1 ||
    emailSeparator > 64 ||
    emailSeparator === email.length - 1 ||
    !STAFF_EMAIL_PATTERN.test(email)
  ) {
    return {
      field: "email",
      message: "Enter a valid login email address (maximum 254 characters).",
    };
  }

  if (!STANDARD_STAFF_ROLES.has(input.role_code)) {
    return {
      field: "role_code",
      message: "Choose an available standard staff role. Admin/Pastor access must use the two-person approval process.",
    };
  }

  if (reason.length < 10 || reason.length > 500) {
    return {
      field: "reason",
      message: "Enter an account-creation reason using 10–500 characters after trimming spaces.",
    };
  }

  return null;
}
