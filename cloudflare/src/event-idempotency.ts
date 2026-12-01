/**
 * Compare a stored D1 BLOB digest with the digest computed by the Worker.
 *
 * D1 may return binary columns as an ArrayBuffer or a typed-array/DataView
 * representation depending on the driver/runtime boundary. Normalize those
 * representations before comparing; treating only Uint8Array as valid makes
 * every otherwise-identical replay look like a payload conflict.
 */
export function digestBytesEqual(stored: unknown, expected: Uint8Array): boolean {
  // Read BLOB digests through SQLite hex() in the Worker. This avoids relying
  // on D1/workerd binary marshalling details across isolate boundaries.
  if (typeof stored === "string") {
    if (stored.length !== expected.byteLength * 2 || !/^[0-9a-f]+$/i.test(stored)) {
      return false;
    }
    let difference = 0;
    for (let index = 0; index < expected.byteLength; index += 1) {
      const actualByte = Number.parseInt(stored.slice(index * 2, index * 2 + 2), 16);
      difference |= actualByte ^ expected[index];
    }
    return difference === 0;
  }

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
  let difference = 0;
  for (let index = 0; index < expected.byteLength; index += 1) {
    difference |= actual[index] ^ expected[index];
  }
  return difference === 0;
}

/** Copy a digest into an exact-sized ArrayBuffer for the D1 BLOB binding API. */
export function digestArrayBuffer(digest: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(digest.byteLength);
  copy.set(digest);
  return copy.buffer;
}
