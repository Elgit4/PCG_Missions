import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  new URL("./OperationsWorkspace.tsx", import.meta.url),
  "utf8",
).replace(/\r\n/g, "\n");

describe("operations mutation concurrency", () => {
  it("synchronously serializes retained event draft, flyer and attendance transitions", () => {
    expect(source).toContain("const mutationInFlight = useRef(false)");
    expect(source.match(/mutationInFlight\.current = true;/g)).toHaveLength(4);
    expect(source.match(/mutationInFlight\.current = false;/g)).toHaveLength(4);
    expect(source).toContain("mutationInFlight.current || !canManage || saving");
    expect(source).toContain("if (mutationInFlight.current) return;");
    expect(source).toContain("api.removeEventFlyer(branchId, editingEvent.id)");
    expect(source).toContain("api.cancelEventDraft(branchId, id)");
    expect(source).toContain("api.publishEvent(branchId, item.id)");
    expect(source).not.toContain("archiveAnnouncementDraft");
  });

  it("releases every operations lock in finally", () => {
    expect(source.match(/mutationInFlight\.current = false;/g)).toHaveLength(4);
    expect(source.match(/finally \{\n\s+mutationInFlight\.current = false;\n(?:\s+setDeletingId\(null\);\n)?\s+setSaving\(false\);\n\s+\}/g)).toHaveLength(4);
  });
});

describe("event removal and retained history", () => {
  it("allows authorised managers to remove private drafts and cancel published events", () => {
    expect(source).toContain('item.status === "draft" || item.status === "published"');
    expect(source).toContain('deleteRecord(item.id, item.title, item.status)');
    expect(source).toContain('status === "draft" ? "Delete draft" : "Cancel event"');
    expect(source).toContain("api.cancelEventDraft(branchId, id)");
    expect(source).toContain("registrations, attendance and audit history remain retained");
  });

  it("keeps cancelled records separate from active events and never deletes completed events", () => {
    expect(source).toContain('item.status === "cancelled"');
    expect(source).toContain("setShowCancelled(true)");
    expect(source).toContain('item.status === "draft" || item.status === "published"');
  });
});
