import assert from "node:assert/strict";
import test from "node:test";
import { digestBytesEqual } from "../src/event-idempotency.ts";

const expected = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);

test("matches a D1 digest returned as Uint8Array", () => {
  assert.equal(digestBytesEqual(new Uint8Array(expected), expected), true);
});

test("matches a D1 digest returned as ArrayBuffer", () => {
  assert.equal(digestBytesEqual(expected.buffer.slice(0), expected), true);
});

test("matches a D1 digest returned as a typed-array view with a non-zero offset", () => {
  const backing = new Uint8Array([99, 98, ...expected, 97]);
  assert.equal(digestBytesEqual(backing.subarray(2, 2 + expected.length), expected), true);
});

test("matches a D1 digest returned as DataView", () => {
  const backing = new Uint8Array([99, ...expected, 98]);
  const view = new DataView(backing.buffer, 1, expected.length);
  assert.equal(digestBytesEqual(view, expected), true);
});

test("rejects changed digest bytes and mismatched lengths", () => {
  const changed = new Uint8Array(expected);
  changed[3] ^= 1;
  assert.equal(digestBytesEqual(changed, expected), false);
  assert.equal(digestBytesEqual(expected.subarray(1), expected), false);
});

test("fails closed for non-binary stored values", () => {
  assert.equal(digestBytesEqual("000102", expected), false);
  assert.equal(digestBytesEqual(null, expected), false);
  assert.equal(digestBytesEqual({}, expected), false);
});
