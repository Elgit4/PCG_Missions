/**
 * Compare a stored D1 BLOB digest with the digest computed by the Worker.
 *
 * D1 may return binary columns as an ArrayBuffer or a typed-array/DataView
 * representation depending on the driver/runtime boundary. Normalize those
 * representations before comparing; treating only Uint8Array as valid makes
 * every otherwise-identical replay look like a payload conflict.
 */
export function digestBytesEqual(stored: unknown, expected: Uint8Array): boolean {
  let actual: Uint8Array;

  if (stored instanceof Uint8Array) {
    actual = stored;
  } else if (stored instanceof ArrayBuffer) {
    actual = new Uint8Array(stored);
  } else if (ArrayBuffer.isView(stored)) {
    const view = stored as ArrayBufferView;
    actual = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  } else {
    return false;
  }

  if (actual.byteLength !== expected.byteLength) return false;
  return actual.every((value, index) => value === expected[index]);
}
