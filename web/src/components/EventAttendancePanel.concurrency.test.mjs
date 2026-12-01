import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("./EventAttendancePanel.tsx", import.meta.url), "utf8");

describe("direct event attendance mutation concurrency", () => {
  it("serializes attendance recording with a synchronous mutation lock", () => {
    expect(source).toContain("const mutationInFlight = useRef(false)");
    expect(source.match(/if \(mutationInFlight\.current\) return;/g)).toHaveLength(1);
    expect(source.match(/mutationInFlight\.current = true;/g)).toHaveLength(1);
    expect(source.match(/mutationInFlight\.current = false;/g)).toHaveLength(1);
  });

  it("prevents duplicate submissions while attendance is loading or saving", () => {
    expect(source).toContain("disabled={loading || saving}");
    expect(source).toContain("disabled={saving || loading || attendeeName.trim().length < 2}");
  });

  it("keeps the idempotency key stable after an ambiguous attendance failure", () => {
    const submitStart = source.indexOf("const submit");
    const submit = source.slice(submitStart, source.indexOf("  return (", submitStart));
    expect(submit).toContain("idempotency_key: requestKey");
    expect(submit).toContain("setRequestKey(createRequestKey())");
    expect(submit.indexOf("setRequestKey(createRequestKey())")).toBeLessThan(submit.indexOf("} catch (cause)"));
  });
});

it("records attendance without a registration, public intake, phone snapshot or CRM contact creation", () => {
  expect(source).toContain("api.recordEventAttendance(branchId, event.id");
  expect(source).not.toContain("registerEventAttendee");
  expect(source).not.toContain("attendee_phone");
  expect(source).not.toContain("createContact");
});
