import { describe, expect, it } from "vitest";
import type { PublicEvent } from "./public-content";
import {
  buildEventIcs,
  directionsUrl,
  eventStatus,
  formatEventWhen,
  readingMinutes,
} from "./public-site-utils";

const event = (overrides: Partial<PublicEvent> = {}): PublicEvent => ({
  id: "event-1",
  title: "Sunday Worship",
  description: "Worship, word and fellowship",
  starts_at: "2026-12-06T09:00:00.000Z",
  ends_at: "2026-12-06T11:00:00.000Z",
  timezone: "Africa/Accra",
  location: "Main Auditorium, Accra",
  ...overrides,
});

describe("public event presentation", () => {
  it("formats a date and same-day time range in the event time zone", () => {
    const result = formatEventWhen(event());
    expect(result.date).toContain("6 December");
    expect(result.time).toMatch(/9:00/);
    expect(result.time).toMatch(/11:00/);
  });

  it("falls back safely for invalid dates and time zones", () => {
    expect(formatEventWhen(event({ starts_at: "not-a-date" }))).toEqual({
      date: "Date to be confirmed",
      time: "",
    });
    expect(formatEventWhen(event({ timezone: "Not/AZone" })).date).toContain("6 December");
  });

  it("labels live, today, tomorrow and near-future events", () => {
    const start = Date.parse("2026-12-06T09:00:00.000Z");
    expect(eventStatus(event(), start + 30 * 60_000)?.label).toBe("Happening now");
    expect(eventStatus(event(), start - 3 * 3_600_000)?.label).toBe("Today");
    expect(eventStatus(event(), start - 26 * 3_600_000)?.label).toBe("Tomorrow");
    expect(eventStatus(event(), start - 5 * 86_400_000)?.label).toBe("In 5 days");
    expect(eventStatus(event(), start - 40 * 86_400_000)).toBeNull();
    expect(eventStatus(event(), start + 4 * 3_600_000)).toBeNull();
  });

  it("builds an RFC 5545 calendar file with escaped values and CRLF line endings", () => {
    const ics = buildEventIcs(
      event({ title: "Praise, Prayer; Fellowship", description: "First line\nSecond line" }),
      "PCG Missions",
      Date.parse("2026-11-24T00:00:00.000Z"),
    );
    expect(ics).not.toBeNull();
    expect(ics).toContain("BEGIN:VCALENDAR\r\n");
    expect(ics).toContain("DTSTART:20261206T090000Z\r\n");
    expect(ics).toContain("DTEND:20261206T110000Z\r\n");
    expect(ics).toContain("SUMMARY:Praise\\, Prayer\\; Fellowship\r\n");
    expect(ics).toContain("DESCRIPTION:First line\\nSecond line\r\n");
    expect(ics).toContain("LOCATION:Main Auditorium\\, Accra\r\n");
    expect(ics?.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("uses a one-hour default duration and rejects invalid starts", () => {
    const ics = buildEventIcs(event({ ends_at: "2026-12-06T08:00:00.000Z" }), "PCG Missions");
    expect(ics).toContain("DTEND:20261206T100000Z");
    expect(buildEventIcs(event({ starts_at: "invalid" }), "PCG Missions")).toBeNull();
  });

  it("creates encoded map links and estimates readable article length", () => {
    expect(directionsUrl("Main Auditorium, Accra")).toBe(
      "https://www.google.com/maps/search/?api=1&query=Main%20Auditorium%2C%20Accra",
    );
    expect(directionsUrl("  ")).toBeNull();
    expect(readingMinutes("")).toBe(1);
    expect(readingMinutes("word ".repeat(401))).toBe(3);
  });
});
