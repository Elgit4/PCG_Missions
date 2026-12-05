const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export interface PushSubscriptionRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth_secret: string;
}

export interface VapidKeyPair {
  publicKey: string;
  privateJwk: JsonWebKey;
}

interface VapidKeyRow {
  public_key: string;
  private_key_ciphertext: string;
  iv: string;
}

interface PushDatabase {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<{ success: boolean; meta?: { changes?: number } }>;
    };
  };
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("INVALID_BASE64URL");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function isAllowedPushEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const host = url.hostname.toLowerCase();
    return host === "fcm.googleapis.com" ||
      host === "push.services.mozilla.com" ||
      host.endsWith(".push.services.mozilla.com") ||
      host === "web.push.apple.com" ||
      host.endsWith(".push.apple.com") ||
      host === "notify.windows.com" ||
      host.endsWith(".notify.windows.com");
  } catch {
    return false;
  }
}

export function isValidPushKeyMaterial(p256dh: string, authSecret: string): boolean {
  try {
    const publicKey = decodeBase64Url(p256dh);
    const auth = decodeBase64Url(authSecret);
    return publicKey.length === 65 && publicKey[0] === 4 && auth.length === 16;
  } catch {
    return false;
  }
}

async function encryptionKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("WEB_PUSH_KEY_ENCRYPTION_UNAVAILABLE");
  const material = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode("PCG Missions Web Push VAPID key encryption v1"),
      info: encoder.encode("private-jwk-at-rest"),
    },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function encryptPrivateJwk(privateJwk: JsonWebKey, secret: string): Promise<{ ciphertext: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const clear = encoder.encode(JSON.stringify(privateJwk));
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv), tagLength: 128 },
    await encryptionKey(secret),
    toArrayBuffer(clear),
  );
  return { ciphertext: encodeBase64Url(new Uint8Array(ciphertext)), iv: encodeBase64Url(iv) };
}

async function decryptPrivateJwk(row: VapidKeyRow, secret: string): Promise<JsonWebKey> {
  const clear = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(decodeBase64Url(row.iv)), tagLength: 128 },
    await encryptionKey(secret),
    toArrayBuffer(decodeBase64Url(row.private_key_ciphertext)),
  );
  const parsed: unknown = JSON.parse(decoder.decode(clear));
  if (!parsed || typeof parsed !== "object" || !("d" in parsed) || typeof parsed.d !== "string") {
    throw new Error("WEB_PUSH_VAPID_KEY_INVALID");
  }
  return parsed as JsonWebKey;
}

export async function createVapidKeyPair(): Promise<VapidKeyPair> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: encodeBase64Url(publicBytes), privateJwk };
}

export async function ensureWebPushVapidKeys(
  db: PushDatabase,
  secret: string,
): Promise<VapidKeyPair> {
  const read = () => db.prepare(
    "SELECT public_key, private_key_ciphertext, iv FROM web_push_vapid_key WHERE id = 1 LIMIT 1",
  ).bind().first<VapidKeyRow>();

  let row = await read();
  if (!row) {
    const generated = await createVapidKeyPair();
    const encrypted = await encryptPrivateJwk(generated.privateJwk, secret);
    await db.prepare(`
      INSERT INTO web_push_vapid_key (id, public_key, private_key_ciphertext, iv, created_at)
      VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING
    `).bind(
      generated.publicKey,
      encrypted.ciphertext,
      encrypted.iv,
      new Date().toISOString(),
    ).run();
    row = await read();
  }
  if (!row) throw new Error("WEB_PUSH_VAPID_KEY_UNAVAILABLE");
  return {
    publicKey: row.public_key,
    privateJwk: await decryptPrivateJwk(row, secret),
  };
}

async function hmac(keyBytes: Uint8Array, value: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, toArrayBuffer(value)));
}

async function hkdfExtract(salt: Uint8Array, inputKeyMaterial: Uint8Array): Promise<Uint8Array> {
  return hmac(salt.length ? salt : new Uint8Array(32), inputKeyMaterial);
}

async function hkdfExpand(
  pseudoRandomKey: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array> {
  const blocks: Uint8Array[] = [];
  let previous = new Uint8Array(0);
  let generated = 0;
  let counter = 1;
  while (generated < length) {
    const input = new Uint8Array(previous.length + info.length + 1);
    input.set(previous, 0);
    input.set(info, previous.length);
    input[input.length - 1] = counter;
    previous = new Uint8Array(await hmac(pseudoRandomKey, input));
    blocks.push(previous);
    generated += previous.length;
    counter += 1;
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (const block of blocks) {
    const take = Math.min(block.length, length - offset);
    output.set(block.subarray(0, take), offset);
    offset += take;
    if (offset === length) break;
  }
  return output;
}

function concatBytes(...values: Uint8Array[]): Uint8Array {
  const output = new Uint8Array(values.reduce((total, value) => total + value.length, 0));
  let offset = 0;
  for (const value of values) {
    output.set(value, offset);
    offset += value.length;
  }
  return output;
}

export async function encryptWebPushPayload(
  subscription: Pick<PushSubscriptionRow, "p256dh" | "auth_secret">,
  payload: Record<string, unknown>,
): Promise<Uint8Array> {
  const userPublicBytes = decodeBase64Url(subscription.p256dh);
  const authSecret = decodeBase64Url(subscription.auth_secret);
  if (userPublicBytes.length !== 65 || userPublicBytes[0] !== 4 || authSecret.length !== 16) {
    throw new Error("WEB_PUSH_SUBSCRIPTION_INVALID");
  }

  const userPublicKey = await crypto.subtle.importKey(
    "raw",
    toArrayBuffer(userPublicBytes),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const serverPublicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: userPublicKey },
    ephemeral.privateKey,
    256,
  ));

  const authPrk = await hkdfExtract(authSecret, sharedSecret);
  const keyInfo = concatBytes(
    encoder.encode("WebPush: info\0"),
    userPublicBytes,
    serverPublicBytes,
  );
  const inputKeyMaterial = await hkdfExpand(authPrk, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const contentPrk = await hkdfExtract(salt, inputKeyMaterial);
  const contentKey = await hkdfExpand(contentPrk, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(contentPrk, encoder.encode("Content-Encoding: nonce\0"), 12);
  const clear = concatBytes(encoder.encode(JSON.stringify(payload)), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(contentKey), "AES-GCM", false, ["encrypt"]);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: 128 },
    aesKey,
    toArrayBuffer(clear),
  ));

  const header = new Uint8Array(21 + serverPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = serverPublicBytes.length;
  header.set(serverPublicBytes, 21);
  return concatBytes(header, encrypted);
}

export async function createVapidJwt(
  endpoint: string,
  vapid: VapidKeyPair,
  subject = "https://pcg-missions.pages.dev/",
): Promise<string> {
  const url = new URL(endpoint);
  const header = encodeBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = encodeBase64Url(encoder.encode(JSON.stringify({
    aud: url.origin,
    exp: Math.floor(Date.now() / 1000) + 3600,
    sub: subject,
  })));
  const signingInput = header + "." + claims;
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    vapid.privateJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoder.encode(signingInput),
  );
  return signingInput + "." + encodeBase64Url(new Uint8Array(signature));
}

export async function sendWebPushNotification(
  subscription: PushSubscriptionRow,
  payload: Record<string, unknown>,
  vapid: VapidKeyPair,
): Promise<number> {
  if (!isAllowedPushEndpoint(subscription.endpoint) ||
      !isValidPushKeyMaterial(subscription.p256dh, subscription.auth_secret)) {
    throw new Error("WEB_PUSH_SUBSCRIPTION_INVALID");
  }
  const body = await encryptWebPushPayload(subscription, payload);
  const token = await createVapidJwt(subscription.endpoint, vapid);
  const buffer = new ArrayBuffer(body.byteLength);
  new Uint8Array(buffer).set(body);
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      Authorization: "vapid t=" + token + ", k=" + vapid.publicKey,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: "300",
      Urgency: "high",
    },
    body: buffer,
    signal: AbortSignal.timeout(8000),
  });
  return response.status;
}
