import type { PublicEvent } from "./public-content";

const DEFAULT_TIME_ZONE = "Africa/Accra";
const DAY_MS = 86_400_000;

function safeDate(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateKey(value: number, timeZone: string): string | null {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    }).format(new Date(value));
  } catch {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        timeZone: DEFAULT_TIME_ZONE,
      }).format(new Date(value));
    } catch {
      return null;
    }
  }
}

function formatInZone(value: number, options: Intl.DateTimeFormatOptions, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat("en-GH", {
      ...options,
      timeZone: timeZone || DEFAULT_TIME_ZONE,
    }).format(new Date(value));
  } catch {
    return new Intl.DateTimeFormat("en-GH", options).format(new Date(value));
  }
}

export function formatEventWhen(
  event: Pick<PublicEvent, "starts_at" | "ends_at" | "timezone">,
): { date: string; time: string } {
  const start = safeDate(event.starts_at);
  if (start === null) return { date: "Date to be confirmed", time: "" };

  const end = event.ends_at ? safeDate(event.ends_at) : null;
  const date = formatInZone(start, {
    weekday: "long",
    day: "numeric",
    month: "long",
  }, event.timezone);

  const startTime = formatInZone(start, { hour: "numeric", minute: "2-digit" }, event.timezone);
  const sameDay = end !== null && end > start &&
    dateKey(start, event.timezone || DEFAULT_TIME_ZONE) ===
      dateKey(end, event.timezone || DEFAULT_TIME_ZONE);

  return {
    date,
    time: sameDay
      ? startTime + " – " + formatInZone(end, { hour: "numeric", minute: "2-digit" }, event.timezone)
      : startTime,
  };
}

export interface EventStatus {
  label: string;
  tone: "live" | "soon" | "later";
}

export function eventStatus(
  event: Pick<PublicEvent, "starts_at" | "ends_at" | "timezone">,
  now = Date.now(),
): EventStatus | null {
  const start = safeDate(event.starts_at);
  const end = event.ends_at ? safeDate(event.ends_at) : null;
  if (start === null) return null;
  if (end !== null && now >= start && now <= end) {
    return { label: "Happening now", tone: "live" };
  }
  if (now > start) return null;

  const zone = event.timezone || DEFAULT_TIME_ZONE;
  const startDay = dateKey(start, zone);
  const today = dateKey(now, zone);
  if (!startDay || !today) return null;

  const difference = Math.round(
    (Date.parse(startDay + "T00:00:00Z") - Date.parse(today + "T00:00:00Z")) / DAY_MS,
  );
  if (difference <= 0) return { label: "Today", tone: "soon" };
  if (difference === 1) return { label: "Tomorrow", tone: "soon" };
  if (difference <= 14) return { label: "In " + difference + " days", tone: "later" };
  return null;
}

function escapeCalendarText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
}

function calendarUtc(value: number): string {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function foldCalendarLine(value: string): string {
  const chunks: string[] = [];
  let remainder = value;
  while (remainder.length > 72) {
    chunks.push(remainder.slice(0, 72));
    remainder = " " + remainder.slice(72);
  }
  chunks.push(remainder);
  return chunks.join("\r\n");
}

export function buildEventIcs(
  event: Pick<PublicEvent, "id" | "title" | "description" | "starts_at" | "ends_at" | "location">,
  churchName: string,
  now = Date.now(),
): string | null {
  const start = safeDate(event.starts_at);
  if (start === null) return null;
  const parsedEnd = event.ends_at ? safeDate(event.ends_at) : null;
  const end = parsedEnd !== null && parsedEnd > start ? parsedEnd : start + 60 * 60 * 1000;

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//" + escapeCalendarText(churchName) + "//PCG Missions//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    "UID:" + event.id + "@pcg-missions",
    "DTSTAMP:" + calendarUtc(now),
    "DTSTART:" + calendarUtc(start),
    "DTEND:" + calendarUtc(end),
    "SUMMARY:" + escapeCalendarText(event.title),
  ];
  if (event.description?.trim()) {
    lines.push("DESCRIPTION:" + escapeCalendarText(event.description.trim()));
  }
  if (event.location?.trim()) {
    lines.push("LOCATION:" + escapeCalendarText(event.location.trim()));
  }
  lines.push("END:VEVENT", "END:VCALENDAR");
  return lines.map(foldCalendarLine).join("\r\n") + "\r\n";
}

export function directionsUrl(place: string | null | undefined): string | null {
  const query = place?.trim();
  if (!query) return null;
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(query);
}

export function readingMinutes(value: string | null | undefined): number {
  const words = (value || "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.ceil(words / 200));
}
