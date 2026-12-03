const STAFF_EMAIL_PATTERN =
  /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function isValidStaffLoginEmail(value: string): boolean {
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254) return false;
  const separator = email.lastIndexOf("@");
  if (separator < 1 || separator > 64 || separator === email.length - 1) return false;
  return STAFF_EMAIL_PATTERN.test(email);
}
