// Web Push uden tredjepart: VAPID (RFC 8292) og kryptering af beskeden (RFC 8291 + RFC 8188, aes128gcm).
// Kun WebCrypto, så filen virker både i Deno (Edge Function) og i Node 22 (tests).

/** En telefons tilmelding, som browseren giver den i PushSubscription.toJSON(). */
export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };
export type VapidKeys = { publicKey: string; privateKeyJwk: JsonWebKey };
export type PushResult = { ok: boolean; gone: boolean; status: number };
type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Kontakt i VAPID-tokenet. Bevidst en generisk adresse og ingen personlig e-mail. */
export const VAPID_SUBJECT = "https://mymatti.netlify.app";
/** Push-tjenesterne tager højst 4096 byte; der skal være plads til header (86 byte) og GCM-tag (16 byte). */
const MAX_PAYLOAD = 3800;
const RECORD_SIZE = 4096;

const enc = new TextEncoder();
const bytes = (b: Uint8Array) => b as unknown as BufferSource;

export function b64url(data: Uint8Array | ArrayBuffer): string {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromB64url(text: string): Uint8Array {
  const s = String(text ?? "").replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, "");
  const bin = atob(s + "=".repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ------------------------------------------------------------------- VAPID
/** Nyt VAPID-nøglepar. Den offentlige nøgle er det ukomprimerede punkt (65 byte), som browseren skal have. */
export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const publicKey = b64url(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey) as JsonWebKey;
  return { publicKey, privateKeyJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } };
}

const signKeys = new Map<string, Promise<CryptoKey>>();
function signingKey(jwk: JsonWebKey): Promise<CryptoKey> {
  const id = String(jwk.d);
  let key = signKeys.get(id);
  if (!key) {
    key = crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    signKeys.set(id, key);
  }
  return key;
}

/** ES256-JWT til push-tjenesten. aud er tjenestens origin, og tokenet gælder højst 12 timer. */
export async function vapidJwt(audience: string, vapid: VapidKeys, now = Date.now(), hours = 12): Promise<string> {
  const head = b64url(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const exp = Math.floor(now / 1000) + Math.min(hours, 12) * 3600;
  const body = b64url(enc.encode(JSON.stringify({ aud: audience, exp, sub: VAPID_SUBJECT })));
  const input = enc.encode(`${head}.${body}`);
  // WebCrypto giver signaturen som r||s (64 byte), præcis som JWS kræver.
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await signingKey(vapid.privateKeyJwk), bytes(input));
  return `${head}.${body}.${b64url(sig)}`;
}

export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()): Promise<string> {
  const jwt = await vapidJwt(new URL(endpoint).origin, vapid, now);
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

// --------------------------------------------------------------- kryptering
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", bytes(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: bytes(salt), info: bytes(info) }, key, length * 8);
  return new Uint8Array(bits);
}

/**
 * Kryptér en besked til én tilmelding (RFC 8291) som én aes128gcm-record (RFC 8188).
 * salt og serverKeys kan gives i tests; ellers laves de tilfældigt for hver besked.
 */
export async function encryptPayload(
  sub: PushSub, plaintext: Uint8Array, opts: { salt?: Uint8Array; serverKeys?: CryptoKeyPair } = {},
): Promise<Uint8Array> {
  const uaPublic = fromB64url(sub.keys.p256dh);
  const authSecret = fromB64url(sub.keys.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("p256dh er ikke en gyldig P-256-nøgle");
  if (authSecret.length < 16) throw new Error("auth er for kort");
  if (plaintext.length > MAX_PAYLOAD) throw new Error("beskeden er for lang");

  const server = opts.serverKeys ??
    await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", server.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", bytes(uaPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, server.privateKey, 256));

  // RFC 8291 §3.4: IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
  const keyInfo = concat(enc.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);

  // Én record: indhold efterfulgt af afgrænseren 0x02 (sidste record), ingen fyld.
  const aes = await crypto.subtle.importKey("raw", bytes(cek), "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: bytes(nonce) }, aes, bytes(concat(plaintext, new Uint8Array([2])))));

  // Header (RFC 8188 §2.1): salt(16) || rs(4, big-endian) || idlen(1) || keyid (= serverens offentlige nøgle)
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = asPublic.length;
  return concat(header, asPublic, cipher);
}

// ------------------------------------------------------------------ afsend
/**
 * Send én besked (et JSON-objekt) til én tilmelding.
 * gone = tilmeldingen findes ikke længere (404/410) og skal fjernes.
 */
export async function sendPush(
  sub: PushSub, payload: unknown, vapid: VapidKeys, fetchImpl: FetchLike = fetch, opts: { ttl?: number; now?: number } = {},
): Promise<PushResult> {
  let body: Uint8Array, authorization: string;
  try {
    body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
    authorization = await vapidAuthorization(sub.endpoint, vapid, opts.now ?? Date.now());
  } catch (err) {
    // En ødelagt tilmelding (forkerte nøgler eller adresse) kan aldrig virke – den fjernes.
    console.error("push: ugyldig tilmelding", err instanceof Error ? err.message : err);
    return { ok: false, gone: true, status: 0 };
  }
  try {
    const resp = await fetchImpl(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts.ttl ?? 86400),
        Urgency: "normal",
      },
      body: bytes(body) as BodyInit,
    });
    await resp.body?.cancel().catch(() => {});
    return { ok: resp.ok, gone: resp.status === 404 || resp.status === 410, status: resp.status };
  } catch (err) {
    console.error("push: kunne ikke sende", err instanceof Error ? err.message : err);
    return { ok: false, gone: false, status: 0 };
  }
}
