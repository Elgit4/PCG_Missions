/**
 * Interpret a datetime-local wall-clock value in the branch timezone, not
 * the device timezone. This keeps due reminders consistent for staff using
 * devices configured in a different timezone.
 *
 * Returns null for malformed or nonexistent local times (for example, a
 * daylight-saving clock gap).
 */
export function parseDateTimeLocalInTimeZone(value: string, timeZone: string): Date | null {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})$/.exec(value);
  if (!match) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const targetWallClock = Date.UTC(year, month - 1, day, hour, minute);
  const dateCheck = new Date(targetWallClock);
  if (
    dateCheck.getUTCFullYear() !== year ||
    dateCheck.getUTCMonth() !== month - 1 ||
    dateCheck.getUTCDate() !== day
  ) return null;

  let candidate = targetWallClock;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    return null;
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const parts = formatter.formatToParts(new Date(candidate));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const representedWallClock = Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute),
    );
    const correction = targetWallClock - representedWallClock;
    if (correction === 0) return new Date(candidate);
    candidate += correction;
  }
  return null;
}
