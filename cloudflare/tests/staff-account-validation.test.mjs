import assert from "node:assert/strict";
import test from "node:test";
import { isValidStaffLoginEmail } from "../src/staff-account-validation.ts";

test("accepts standard staff login email addresses", () => {
  assert.equal(isValidStaffLoginEmail("nanaseiboateng15@gmail.com"), true);
  assert.equal(isValidStaffLoginEmail("  NANASEIBOATENG15@GMAIL.COM  "), true);
  assert.equal(isValidStaffLoginEmail("nanaseiboateng15@gmail.com\\n"), true);
  assert.equal(isValidStaffLoginEmail("field.worker+missions@example.org"), true);
});

test("rejects invalid staff login email addresses before account creation", () => {
  assert.equal(isValidStaffLoginEmail("nanaseiboateng15@gmail.com\\"), false);
  assert.equal(isValidStaffLoginEmail("nanasei@@gmail.com"), false);
  assert.equal(isValidStaffLoginEmail("nanasei@gmail"), false);
  assert.equal(isValidStaffLoginEmail("nanasei @gmail.com"), false);
  assert.equal(isValidStaffLoginEmail(".nanasei@gmail.com"), false);
  assert.equal(isValidStaffLoginEmail("nanasei..boateng@gmail.com"), false);
  assert.equal(isValidStaffLoginEmail("nanasei@gmail..com"), false);
  assert.equal(isValidStaffLoginEmail("nanasei@-gmail.com"), false);
  assert.equal(isValidStaffLoginEmail("a".repeat(245) + "@gmail.com"), false);
});
