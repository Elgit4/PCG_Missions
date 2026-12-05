import assert from "node:assert/strict";
import test from "node:test";
import {
  createVapidKeyPair,
  createVapidJwt,
  decodeBase64Url,
  encodeBase64Url,
  encryptWebPushPayload,
  isAllowedPushEndpoint,
  isValidPushKeyMaterial,
} from "../src/web-push.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function hmac(keyBytes, value) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, value));
}

async function hkdfExpand(prk, info, length) {
  let previous = new Uint8Array(0);
  const blocks = [];
  let counter = 1;
  let size = 0;
  while (size < length) {
    const input = new Uint8Array(previous.length + info.length + 1);
    input.set(previous);
    input.set(info, previous.length);
    input[input.length - 1] = counter++;
    previous = await hmac(prk, input);
    blocks.push(previous);
    size += previous.length;
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const block of blocks) {
    const count = Math.min(block.length, length - offset);
    output.set(block.subarray(0, count), offset);
    offset += count;
    if (offset === length) break;
  }
  return output;
}

test("push endpoint validation rejects insecure or untrusted destinations", () => {
  assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"), true);
  assert.equal(isAllowedPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"), true);
  assert.equal(isAllowedPushEndpoint("https://web.push.apple.com/abc"), true);
  assert.equal(isAllowedPushEndpoint("https://example.com/fcm/send/abc"), false);
  assert.equal(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"), false);
  assert.equal(isAllowedPushEndpoint("https://fcm.googleapis.com.evil.example/abc"), false);
  assert.equal(isAllowedPushEndpoint("https://user@fcm.googleapis.com/abc"), false);
});

test("subscription key material must contain a P-256 public key and 16-byte auth secret", async () => {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  assert.equal(isValidPushKeyMaterial(encodeBase64Url(raw), encodeBase64Url(auth)), true);
  assert.equal(isValidPushKeyMaterial("invalid", encodeBase64Url(auth)), false);
});

test("aes128gcm payload framing encrypts and decrypts an RFC8291 Web Push record", async () => {
  const receiver = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  );
  const receiverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", receiver.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const subscription = {
    p256dh: encodeBase64Url(receiverPublic),
    auth_secret: encodeBase64Url(authSecret),
  };
  const payload = { title: "New contact added", body: "A private, generic update.", url: "/" };
  const framed = await encryptWebPushPayload(subscription, payload);

  assert.equal(framed[20], 65);
  assert.equal(new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(16), 4096);
  const salt = framed.subarray(0, 16);
  const serverPublicBytes = framed.subarray(21, 86);
  const ciphertext = framed.subarray(86);
  const serverPublic = await crypto.subtle.importKey(
    "raw", serverPublicBytes, { name: "ECDH", namedCurve: "P-256" }, false, [],
  );
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: serverPublic }, receiver.privateKey, 256,
  ));
  const authPrk = await hmac(authSecret, sharedSecret);
  const keyInfoPrefix = encoder.encode("WebPush: info\0");
  const keyInfo = new Uint8Array(keyInfoPrefix.length + receiverPublic.length + serverPublicBytes.length);
  keyInfo.set(keyInfoPrefix, 0);
  keyInfo.set(receiverPublic, keyInfoPrefix.length);
  keyInfo.set(serverPublicBytes, keyInfoPrefix.length + receiverPublic.length);
  const inputKeyMaterial = await hkdfExpand(authPrk, keyInfo, 32);
  const contentPrk = await hmac(salt, inputKeyMaterial);
  const contentKey = await hkdfExpand(contentPrk, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(contentPrk, encoder.encode("Content-Encoding: nonce\0"), 12);
  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["decrypt"]);
  const clear = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, ciphertext,
  ));
  assert.equal(clear.at(-1), 2);
  assert.deepEqual(JSON.parse(decoder.decode(clear.subarray(0, -1))), payload);
});

test("VAPID JWT uses the endpoint origin and verifies with the published P-256 public key", async () => {
  const vapid = await createVapidKeyPair();
  const endpoint = "https://fcm.googleapis.com/fcm/send/example";
  const token = await createVapidJwt(endpoint, vapid);
  const [headerPart, claimsPart, signaturePart] = token.split(".");
  const header = JSON.parse(decoder.decode(decodeBase64Url(headerPart)));
  const claims = JSON.parse(decoder.decode(decodeBase64Url(claimsPart)));
  assert.equal(header.alg, "ES256");
  assert.equal(claims.aud, "https://fcm.googleapis.com");
  assert.ok(claims.exp > Math.floor(Date.now() / 1000));
  const publicKey = await crypto.subtle.importKey(
    "raw", decodeBase64Url(vapid.publicKey), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
  );
  assert.equal(await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    decodeBase64Url(signaturePart),
    encoder.encode(headerPart + "." + claimsPart),
  ), true);
});
