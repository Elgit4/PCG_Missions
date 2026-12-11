import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const contactDetail = readFileSync(new URL("./ContactDetailDialog.tsx", import.meta.url), "utf8");
const productionStyles = readFileSync(new URL("../../production.css", import.meta.url), "utf8");
const apiClient = readFileSync(new URL("../lib/cmi-api.ts", import.meta.url), "utf8");
const workspace = readFileSync(new URL("./StaffWorkspace.tsx", import.meta.url), "utf8");

describe("native contact communication", () => {
  it("only exposes device actions to the staff member currently assigned to the contact or follow-up", () => {
    expect(contactDetail).toContain("contact.current_assignment?.assigned_to_me === true");
    expect(contactDetail).toContain("contact.current_followup_assignment?.assigned_to_me === true");
    expect(contactDetail).toContain("assignedToCurrentStaff && Boolean(nativePhoneNumber)");
    expect(contactDetail).toContain("identityVisible && typeof contact.phone_e164 === \"string\"");
    expect(contactDetail).toContain("/^\\+[1-9][0-9]{7,14}$/");
  });

  it("opens the device dialler and SMS composer instead of sending through an API", () => {
    expect(contactDetail).toContain('href={`tel:${nativePhoneNumber}`}');
    expect(contactDetail).toContain("function nativeSmsComposerHref(phone: string, message: string): string");
    expect(contactDetail).toContain('isAppleMobile ? "&" : "?"');
    expect(contactDetail).toContain("encodeURIComponent(message)");
    expect(contactDetail).toContain("href={nativeSmsComposerHref(nativePhoneNumber, smsMessage)}");
    expect(contactDetail).toContain('contact.sms_consent_status === "opted_in"');
    expect(contactDetail).not.toContain("api.sendSms");
    expect(contactDetail).not.toContain("api.sendSmsLive");
  });

  it("allows only consent managers to record an evidence-backed opt-in or opt-out", () => {
    expect(contactDetail).toContain("canManageSmsConsent && nativePhoneNumber");
    expect(contactDetail).toContain("api.recordSmsConsent(branchId, contact.id");
    expect(contactDetail).toContain("smsConsentDecision === \"opted_in\" && evidence.length < 4");
    expect(contactDetail).toContain("contact_request");
    expect(contactDetail).toContain("immutable consent history");
    expect(workspace).toContain("canManageSmsConsent={canManageSmsConsent}");
    expect(apiClient).toContain("/sms-consent");
  });

  it("lets staff review the draft and makes no delivery claim", () => {
    expect(contactDetail).toContain("Message draft");
    expect(contactDetail).toContain("this is ${staffName || \"a member of the PCG Missions team\"}");
    expect(contactDetail).toContain("setSmsDraft(event.target.value)");
    expect(contactDetail).toContain("PCG Missions does not send SMS");
    expect(contactDetail).toContain("record the outcome in Follow-up reports");
  });

  it("keeps communication controls responsive and touch-friendly", () => {
    expect(productionStyles).toContain(".cmi-contact-communication");
    expect(productionStyles).toContain("min-height:42px");
    expect(productionStyles).toContain("@media(max-width:600px)");
  });
});
