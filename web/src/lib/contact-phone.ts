/**
 * Normalize a phone number for a Ghana-based contact record.
 * Local Ghana numbers (024 123 4567 / 0241234567), 233-prefixed values,
 * and valid international E.164 numbers are accepted.
 */
export function normalizeContactPhoneNumber(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, "");
  if (/^0\d{9}$/.test(compact)) return "+233" + compact.slice(1);
  if (/^233\d{9}$/.test(compact)) return "+" + compact;
  if (/^00[1-9]\d{7,14}$/.test(compact)) return "+" + compact.slice(2);
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  return null;
}
