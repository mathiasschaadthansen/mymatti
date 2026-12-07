// Kør: node tests/push_test.mjs – afprøver Web Push (VAPID og aes128gcm-kryptering) og push-beskederne.
// Krypteringen kontrolleres ved at dekryptere til et nyt modtager-nøglepar med en uafhængig implementering
// skrevet med node:crypto (RFC 8291/8188). Sæt evt. HTTP_ECE_PATH til en installeret http_ece-pakke for også at
// krydstjekke mod den (npm install --no-save http_ece i en mappe uden for repoet).
import assert from "node:assert/strict";
import * as nc from "node:crypto";
import { createRequire } from "node:module";
import {
  b64url, encryptPayload, fromB64url, generateVapidKeys, sendPush, VAPID_SUBJECT, vapidJwt,
} from "../supabase/functions/mymatti-mcp/push.ts";
import {
  applyPushChanges, buildNotifications, copenhagen, hasChanges, pushChanges, recipesUsing,
} from "../supabase/functions/mymatti-mcp/notify.ts";
import { normalizeState } from "../supabase/functions/mymatti-mcp/logic.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

// ------------------------------------------------- uafhængig dekryptering
function hkdf(salt, ikm, info, len) {
  return Buffer.from(nc.hkdfSync("sha256", ikm, salt, info, len));
}

/** Modtagerens side af RFC 8291 + RFC 8188 med node:crypto (ECDH-objekt, hkdfSync og AES-GCM-decipher). */
function decrypt(body, uaEcdh, authSecret) {
  const buf = Buffer.from(body);
  const salt = buf.subarray(0, 16);
  const rs = buf.readUInt32BE(16);
  const idlen = buf[20];
  const asPublic = buf.subarray(21, 21 + idlen);
  const record = buf.subarray(21 + idlen);
  assert.equal(rs, 4096);
  assert.equal(idlen, 65);
  assert.ok(record.length <= rs, "kun én record");
  const uaPublic = uaEcdh.getPublicKey();
  const secret = uaEcdh.computeSecret(asPublic);
  const ikm = hkdf(authSecret, secret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  const cek = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const d = nc.createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const plain = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  let end = plain.length - 1;
  while (end >= 0 && plain[end] === 0) end--; // fyld
  assert.equal(plain[end], 2, "sidste record skal ende med afgrænseren 0x02");
  return plain.subarray(0, end);
}

function newSubscriber() {
  const ecdh = nc.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = nc.randomBytes(16);
  return { ecdh, auth, sub: { endpoint: "https://push.example.net/wpush/v2/abc?x=1", keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } } };
}

// Runde-tur med et nyt nøglepar for modtageren.
const s1 = newSubscriber();
const message = { title: "Brug snart: Kyllingebryst", body: "Æg, mælk og ½ kg løg – «test» 🎉", tag: "t", url: "/" };
const body1 = await encryptPayload(s1.sub, enc.encode(JSON.stringify(message)));
assert.deepEqual(JSON.parse(dec.decode(decrypt(body1, s1.ecdh, s1.auth))), message);
// Hver besked får ny salt og ny servernøgle.
const body2 = await encryptPayload(s1.sub, enc.encode(JSON.stringify(message)));
assert.notDeepEqual(Buffer.from(body1.subarray(0, 86)), Buffer.from(body2.subarray(0, 86)));
// Forkert auth-hemmelighed kan ikke dekryptere.
assert.throws(() => decrypt(body1, s1.ecdh, nc.randomBytes(16)));

// Valgfrit: dekryptér også med http_ece (den gængse Node-implementering).
if (process.env.HTTP_ECE_PATH) {
  const ece = createRequire(import.meta.url)(process.env.HTTP_ECE_PATH);
  const plain = ece.decrypt(Buffer.from(body1), { version: "aes128gcm", privateKey: s1.ecdh, authSecret: s1.auth });
  assert.deepEqual(JSON.parse(plain.toString("utf8")), message);
  // Samme servernøgle og salt skal give præcis de samme bytes som http_ece.encrypt.
  const server = nc.createECDH("prime256v1");
  server.generateKeys();
  const pubRaw = server.getPublicKey();
  const serverKeys = {
    privateKey: await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: b64url(pubRaw.subarray(1, 33)), y: b64url(pubRaw.subarray(33)), d: b64url(server.getPrivateKey()) }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]),
    publicKey: await crypto.subtle.importKey("raw", pubRaw, { name: "ECDH", namedCurve: "P-256" }, true, []),
  };
  const salt = nc.randomBytes(16);
  const text = Buffer.from(JSON.stringify(message));
  const mine = await encryptPayload(s1.sub, text, { salt, serverKeys });
  const theirs = ece.encrypt(text, { version: "aes128gcm", privateKey: server, dh: s1.sub.keys.p256dh, authSecret: s1.sub.keys.auth, salt, rs: 4096 });
  assert.equal(b64url(mine), b64url(theirs));
  console.log("  (også krydstjekket mod http_ece: dekryptering og identiske bytes)");
}

await assert.rejects(() => encryptPayload({ endpoint: "https://x", keys: { p256dh: "AAAA", auth: b64url(nc.randomBytes(16)) } }, enc.encode("x")), /p256dh/);
await assert.rejects(() => encryptPayload(s1.sub, new Uint8Array(5000)), /for lang/);

// ------------------------------------------------------------------ VAPID
const vapid = await generateVapidKeys();
const pub = fromB64url(vapid.publicKey);
assert.equal(pub.length, 65);
assert.equal(pub[0], 4);
assert.deepEqual(Object.keys(vapid.privateKeyJwk).sort(), ["crv", "d", "kty", "x", "y"]);
const verifyKey = await crypto.subtle.importKey("raw", pub, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);

async function checkJwt(jwt, aud, now) {
  const [h, p, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(dec.decode(fromB64url(h))), { typ: "JWT", alg: "ES256" });
  const claims = JSON.parse(dec.decode(fromB64url(p)));
  assert.equal(claims.aud, aud);
  assert.equal(claims.sub, VAPID_SUBJECT);
  assert.ok(!/@/.test(claims.sub), "ingen e-mail i sub");
  assert.ok(claims.exp > now / 1000 && claims.exp <= now / 1000 + 12 * 3600, "exp højst 12 timer frem");
  const sig = fromB64url(s);
  assert.equal(sig.length, 64, "ES256-signatur er r||s");
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, sig, enc.encode(`${h}.${p}`)), "signaturen skal kunne verificeres");
  // En ændret claim gør signaturen ugyldig.
  const forged = b64url(enc.encode(JSON.stringify({ ...claims, aud: "https://evil.example" })));
  assert.equal(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, verifyKey, sig, enc.encode(`${h}.${forged}`)), false);
}
const t0 = Date.UTC(2026, 11, 7, 14, 0);
await checkJwt(await vapidJwt("https://fcm.googleapis.com", vapid, t0, 24), "https://fcm.googleapis.com", t0);

// --------------------------------------------------- sendPush med falsk fetch
const calls = [];
const fakeFetch = (status) => async (url, init) => {
  calls.push({ url, init });
  return new Response(status === 201 ? "" : "nej", { status });
};
let res = await sendPush(s1.sub, message, vapid, fakeFetch(201), { now: t0 });
assert.deepEqual(res, { ok: true, gone: false, status: 201 });
const call = calls.at(-1);
assert.equal(call.url, s1.sub.endpoint);
assert.equal(call.init.method, "POST");
const h = call.init.headers;
assert.equal(h["Content-Encoding"], "aes128gcm");
assert.equal(h["Content-Type"], "application/octet-stream");
assert.equal(h.TTL, "86400");
assert.equal(h.Urgency, "normal");
const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(h.Authorization);
assert.ok(m, `Authorization-format: ${h.Authorization}`);
assert.equal(m[2], vapid.publicKey);
await checkJwt(m[1], "https://push.example.net", t0);
assert.deepEqual(JSON.parse(dec.decode(decrypt(call.init.body, s1.ecdh, s1.auth))), message);

for (const [status, want] of [[410, { ok: false, gone: true, status: 410 }], [404, { ok: false, gone: true, status: 404 }], [429, { ok: false, gone: false, status: 429 }], [500, { ok: false, gone: false, status: 500 }]]) {
  assert.deepEqual(await sendPush(s1.sub, message, vapid, fakeFetch(status)), want);
}
res = await sendPush(s1.sub, message, vapid, async () => { throw new Error("netværk"); });
assert.deepEqual(res, { ok: false, gone: false, status: 0 });
const before = calls.length;
res = await sendPush({ endpoint: "https://x.example", keys: { p256dh: "ødelagt", auth: "" } }, message, vapid, fakeFetch(201));
assert.equal(res.gone, true, "en ødelagt tilmelding skal fjernes");
assert.equal(calls.length, before, "og der sendes intet");

// ---------------------------------------------------------- push-beskeder
const at = (iso) => new Date(iso);
assert.deepEqual(copenhagen(at("2026-12-07T13:59:00Z")), { date: "2026-12-07", hour: 14 }); // vintertid UTC+1
assert.deepEqual(copenhagen(at("2026-07-01T13:00:00Z")), { date: "2026-07-01", hour: 15 }); // sommertid UTC+2
assert.deepEqual(copenhagen(at("2026-12-07T23:30:00Z")), { date: "2026-12-08", hour: 0 });

function household() {
  const s = normalizeState(null);
  s.family = [{ id: "f1", name: "Ida", allergies: ["noedder"] }];
  s.inventory = [
    { id: "k", name: "Kyllingebryst", qty: 2, unit: "stk", expires: "2026-12-07" },
    { id: "s", name: "Spinat", qty: 1, unit: "pose", expires: "2026-12-08" },
    { id: "f", name: "Fløde", qty: 1, unit: "dl", expires: "2026-12-09" },
    { id: "m", name: "Mælk", qty: 1, unit: "l", expires: "2026-12-10" },
    { id: "o", name: "Gammel ost", qty: 1, unit: "stk", expires: "2026-12-06" },
    { id: "t", name: "Tom yoghurt", qty: 0, unit: "stk", expires: "2026-12-07" },
    { id: "r", name: "Ris", qty: 1, unit: "kg", expires: null },
  ];
  s.saved_recipes = [
    { id: "r1", title: "Kylling i fad", favorite: false, ingredients: [{ name: "Kyllingebryst", amount: "400 g" }, { name: "Spinat", amount: "1 pose" }, { name: "Fløde", amount: "2 dl" }] },
    { id: "r2", title: "Spinatsuppe", favorite: true, ingredients: [{ name: "Spinat", amount: "1 pose" }] },
    { id: "r3", title: "Pesto-kylling", favorite: true, ingredients: [{ name: "Kyllingebryst", amount: "400 g" }, { name: "Hasselnødder", amount: "50 g" }] },
    { id: "r4", title: "Risengrød", favorite: true, ingredients: [{ name: "Ris", amount: "2 dl" }, { name: "Mælk", amount: "1 l" }] },
    { id: "r5", title: "Kyllingesalat", favorite: false, ingredients: [{ name: "Kyllingebryst", amount: "200 g", inventory_id: "k" }] },
  ];
  s.push.subs = [{ endpoint: "https://push.example.net/1", keys: {} }];
  return s;
}

// Opskrifter: favoritter først, så flest brugte varer; allergi (nødder) udelukkes; ingen brug → ikke med.
let st = household();
assert.deepEqual(recipesUsing(st, new Set(["k", "s", "f"])).map((r) => r.title), ["Spinatsuppe", "Kylling i fad"]);
assert.deepEqual(recipesUsing(st, new Set(["k", "s", "f"]), 5).map((r) => r.title), ["Spinatsuppe", "Kylling i fad", "Kyllingesalat"]);

// Før kl. 15 sendes intet.
assert.deepEqual(buildNotifications(st, [], at("2026-12-07T13:30:00Z")), []);
assert.equal(st.push.soon_sent, undefined);
// Kl. 15 dansk tid (14 UTC om vinteren).
let msgs = buildNotifications(st, [], at("2026-12-07T14:05:00Z"));
assert.equal(msgs.length, 1);
assert.deepEqual(msgs[0], {
  title: "Brug snart: Kyllingebryst, Spinat, Fløde",
  body: "Kyllingebryst udløber i dag. 2 varer mere inden for 2 dage. Forslag: «Spinatsuppe» og «Kylling i fad».",
  tag: "brug-snart", url: "/",
});
assert.equal(st.push.soon_sent, "2026-12-07");
// Kun én gang om dagen.
assert.deepEqual(buildNotifications(st, [], at("2026-12-07T18:00:00Z")), []);
// Næste dag igen (nu er kyllingen udløbet og tæller ikke med).
msgs = buildNotifications(st, [], at("2026-12-08T15:00:00Z"));
assert.equal(msgs[0].title, "Brug snart: Spinat, Fløde, Mælk");
assert.equal(st.push.soon_sent, "2026-12-08");

// Ingen varer → ingen besked og ingen markør.
st = household();
st.inventory = st.inventory.filter((i) => i.id === "r");
assert.deepEqual(buildNotifications(st, [], at("2026-12-07T16:00:00Z")), []);
assert.equal(st.push.soon_sent, undefined);

// Én vare uden opskrift.
st = household();
st.inventory = [{ id: "x", name: "Rødbeder", qty: 1, unit: "stk", expires: "2026-12-08" }];
assert.deepEqual(buildNotifications(st, [], at("2026-12-07T16:00:00Z")), [
  { title: "Brug snart: Rødbeder", body: "Rødbeder udløber i morgen. Find en ret, der bruger dem, i Mymatti.", tag: "brug-snart", url: "/" },
]);

// Tilbagekaldelser: kun relevante, kun nye, kun mellem kl. 7 og 21.
const feed = [
  { title: "Tilbagekaldelse af spinat fra Grøntgården", link: "https://fvst.example/1", description: "Listeria fundet i frossen spinat.", published: "2026-12-06" },
  { title: "Kiks med udeklarerede hasselnødder", link: "https://fvst.example/2", description: "Hasselnødder fremgår ikke af mærkningen.", published: "2026-12-05" },
  { title: "Tilbagekaldelse af laks", link: "https://fvst.example/3", description: "Røget laks med listeria.", published: "2026-12-05" },
];
// Første kørsel: eksisterende tilbagekaldelser markeres som set uden notifikation (de kan ses i appen).
st = household();
st.push.soon_sent = "2026-12-07";
assert.deepEqual(buildNotifications(st, feed, at("2026-12-07T09:00:00Z")), [], "første kørsel sender ikke gamle tilbagekaldelser");
assert.deepEqual(st.push.recalls_seen, ["start", "https://fvst.example/1", "https://fvst.example/2"]);
assert.deepEqual(buildNotifications(st, feed, at("2026-12-07T10:00:00Z")), []);
// Uden relevante tilbagekaldelser huskes alligevel, at første kørsel er overstået.
st = household();
st.push.soon_sent = "2026-12-07";
buildNotifications(st, [feed[2]], at("2026-12-07T09:00:00Z"));
assert.deepEqual(st.push.recalls_seen, ["start"]);

st = household();
st.push.soon_sent = "2026-12-07";
st.push.recalls_seen = ["start"];
assert.deepEqual(buildNotifications(st, feed, at("2026-12-07T05:00:00Z")), [], "kl. 6 dansk tid sendes intet");
assert.deepEqual(st.push.recalls_seen, ["start"]);
msgs = buildNotifications(st, feed, at("2026-12-07T09:00:00Z"));
assert.deepEqual(msgs.map((x) => [x.title, x.url]), [
  ["Tilbagekaldt: Tilbagekaldelse af spinat fra Grøntgården", "https://fvst.example/1"],
  ["Tilbagekaldt: Kiks med udeklarerede hasselnødder", "https://fvst.example/2"],
]);
assert.equal(msgs[0].body, "Kan passe på jeres Spinat. Tjek emballagen.");
assert.match(msgs[1].body, /^Udeklareret allergen: .+\. Tjek emballagen\.$/);
assert.ok(msgs[0].tag.startsWith("tilbagekald-") && msgs[0].tag !== msgs[1].tag);
assert.deepEqual(st.push.recalls_seen, ["start", "https://fvst.example/1", "https://fvst.example/2"]);
assert.deepEqual(buildNotifications(st, feed, at("2026-12-07T10:00:00Z")), [], "samme tilbagekaldelse sendes kun én gang");

// Højst 3 enkeltbeskeder + én samlet; højst 200 huskede links.
st = household();
st.push.soon_sent = "2026-12-07";
st.push.recalls_seen = Array.from({ length: 199 }, (_, i) => `https://old.example/${i}`);
const many = Array.from({ length: 5 }, (_, i) => ({ title: `Kyllingebryst parti ${i}`, link: `https://fvst.example/k${i}`, description: "Salmonella", published: "2026-12-06" }));
msgs = buildNotifications(st, many, at("2026-12-07T09:00:00Z"));
assert.equal(msgs.length, 4);
assert.equal(msgs[3].title, "2 tilbagekaldelser mere");
assert.equal(st.push.recalls_seen.length, 200);
assert.equal(st.push.recalls_seen.at(-1), "https://fvst.example/k4");
assert.equal(st.push.recalls_seen[0], "https://old.example/4");

// Ændringer lægges oven på nyere data (fx hvis brugeren gemte imens cron kørte).
st = household();
st.push.recalls_seen = ["start"];
const snap = structuredClone(st.push);
buildNotifications(st, feed, at("2026-12-07T15:00:00Z"));
const changes = pushChanges(snap, st.push, ["https://push.example.net/1"]);
assert.ok(hasChanges(changes));
assert.deepEqual(changes, { soon_sent: "2026-12-07", seen: ["https://fvst.example/1", "https://fvst.example/2"], gone: ["https://push.example.net/1"] });
const fresh = household();
fresh.push.subs.push({ endpoint: "https://push.example.net/2", keys: {} });
fresh.push.recalls_seen = ["https://fvst.example/2"];
applyPushChanges(fresh, changes);
assert.deepEqual(fresh.push.subs.map((s) => s.endpoint), ["https://push.example.net/2"]);
assert.deepEqual(fresh.push.recalls_seen, ["https://fvst.example/2", "https://fvst.example/1"]);
assert.equal(fresh.push.soon_sent, "2026-12-07");
assert.equal(hasChanges(pushChanges(st.push, st.push, [])), false);

console.log("ok – push: aes128gcm-kryptering (uafhængig dekryptering af runde-tur), VAPID-JWT og afsendelse; push-beskeder: brug snart og tilbagekaldelser");
