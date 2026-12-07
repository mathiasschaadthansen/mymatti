// Supabase Edge Function for Mymatti. To indgange til de samme husstandsdata:
//   POST .../mymatti-mcp/api          – web-appen (husstandskoden sendes i headeren x-mymatti-code)
//   POST .../mymatti-mcp/<kode>       – Claude som MCP-server (koden er sidste del af adressen)
//   POST .../mymatti-mcp/cron         – push-notifikationer; kaldes hver time af pg_cron med headeren x-cron-token
// En husstand er én række i mymatti_state, hvis id er SHA-256 af husstandskoden. Koden selv gemmes ikke.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { handleRpc, type Store } from "./mcp.ts";
import { act, ApiError, type Deps, view } from "./api.ts";
import { normalizeState } from "./logic.ts";
import { generateVapidKeys, sendPush, type VapidKeys } from "./push.ts";
import { applyPushChanges, buildNotifications, hasChanges, pushChanges } from "./notify.ts";
import { fetchRecalls } from "./recalls.ts";

const REST = `${Deno.env.get("SUPABASE_URL")}/rest/v1/mymatti_state`;
const CONFIG = `${Deno.env.get("SUPABASE_URL")}/rest/v1/mymatti_config`;
const KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const HEADERS = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const DEPS: Deps = { geminiKey: Deno.env.get("GEMINI_API_KEY") ?? "", geminiModel: Deno.env.get("GEMINI_MODEL") ?? "" };
const MAX_HOUSEHOLDS = 200;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type, x-mymatti-code",
  "Access-Control-Max-Age": "86400",
};

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Find husstandens række ud fra koden. null hvis koden ikke findes. */
async function openHousehold(code: string): Promise<{ data: unknown; store: Store } | null> {
  if (code.length < 32 || code.length > 100) return null;
  const id = await sha256(code);
  const read = async () => {
    const resp = await fetch(`${REST}?id=eq.${id}&select=data`, { headers: HEADERS });
    if (!resp.ok) throw new Error(`load: ${resp.status}`);
    return (await resp.json())[0] ?? null;
  };
  const row = await read();
  if (!row) return null;
  const store: Store = {
    load: async () => (await read())?.data ?? null,
    save: async (state) => {
      const resp = await fetch(`${REST}?id=eq.${id}`, {
        method: "PATCH",
        headers: { ...HEADERS, Prefer: "return=minimal" },
        body: JSON.stringify({ data: state, updated_at: new Date().toISOString() }),
      });
      if (!resp.ok) throw new Error(`save: ${resp.status}`);
    },
  };
  return { data: row.data, store };
}

async function createHousehold(): Promise<string> {
  const count = await fetch(`${REST}?select=id&limit=${MAX_HOUSEHOLDS + 1}`, { headers: HEADERS });
  if (!count.ok) throw new Error(`count: ${count.status}`);
  if ((await count.json()).length > MAX_HOUSEHOLDS) throw new ApiError("Der kan ikke oprettes flere husstande lige nu.");
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const code = btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  const resp = await fetch(REST, {
    method: "POST",
    headers: { ...HEADERS, Prefer: "return=minimal" },
    body: JSON.stringify({ id: await sha256(code), data: normalizeState(null) }),
  });
  if (!resp.ok) throw new Error(`create: ${resp.status}`);
  return code;
}

// ------------------------------------------------------------- opsætning
// VAPID-nøglerne og cron-tokenet ligger i mymatti_config og forlader aldrig serveren (kun den offentlige nøgle).
type Config = { vapid: VapidKeys; cronToken: string };
let config: Config | null = null;
let configFailedAt = 0;

async function readConfig(): Promise<Record<string, unknown>> {
  const resp = await fetch(`${CONFIG}?select=key,value&key=in.(vapid,cron_token)`, { headers: HEADERS });
  if (!resp.ok) throw new Error(`config: ${resp.status}`);
  return Object.fromEntries((await resp.json()).map((r: { key: string; value: unknown }) => [r.key, r.value]));
}

/** Gem en værdi, hvis nøglen ikke findes. Findes den allerede (fx fra en anden samtidig instans), vinder den. */
async function insertConfig(key: string, value: unknown): Promise<void> {
  const resp = await fetch(`${CONFIG}?on_conflict=key`, {
    method: "POST",
    headers: { ...HEADERS, Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ key, value }),
  });
  if (!resp.ok) throw new Error(`config insert: ${resp.status}`);
}

const validVapid = (v: unknown): v is VapidKeys =>
  !!v && typeof (v as VapidKeys).publicKey === "string" && typeof (v as VapidKeys).privateKeyJwk?.d === "string";
const validToken = (v: unknown): v is string => typeof v === "string" && v.length >= 32;

/** Hent opsætningen (én gang pr. instans). Mangler nøglerne, laves de første gang. null = push er ikke tilgængeligt. */
async function getConfig(): Promise<Config | null> {
  if (config) return config;
  if (Date.now() - configFailedAt < 60_000) return null;
  try {
    let rows = await readConfig();
    let created = false;
    if (!validVapid(rows.vapid)) {
      await insertConfig("vapid", await generateVapidKeys());
      created = true;
    }
    if (!validToken(rows.cron_token)) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      await insertConfig("cron_token", [...bytes].map((b) => b.toString(16).padStart(2, "0")).join(""));
      created = true;
    }
    if (created) rows = await readConfig();
    if (!validVapid(rows.vapid) || !validToken(rows.cron_token)) throw new Error("config: ugyldige værdier");
    config = { vapid: rows.vapid, cronToken: rows.cron_token };
    return config;
  } catch (err) {
    configFailedAt = Date.now();
    console.error("config failed", err);
    return null;
  }
}

/** Afhængigheder til api.ts for denne forespørgsel – med push, hvis opsætningen kunne hentes. */
async function apiDeps(): Promise<Deps> {
  const cfg = await getConfig();
  if (!cfg) return DEPS;
  return {
    ...DEPS,
    vapidPublic: cfg.vapid.publicKey,
    sendPush: async (sub, message) => (await sendPush(sub, message, cfg.vapid)).ok,
  };
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...extra } });

async function handleApi(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "Brug POST." }, 405, CORS);
  let body: { action?: string; payload?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Ugyldig forespørgsel." }, 400, CORS);
  }
  try {
    if (body.action === "create_household") return json({ code: await createHousehold() }, 200, CORS);
    const [household, deps] = await Promise.all([openHousehold(req.headers.get("x-mymatti-code") ?? ""), apiDeps()]);
    if (!household) return json({ error: "Husstandskoden er ikke gyldig." }, 401, CORS);
    const state = normalizeState(household.data);
    const out = await act(state, String(body.action ?? ""), body.payload, deps);
    if (out.save) await household.store.save(state);
    return json({ view: view(state, deps), ...(out.extra ?? {}) }, 200, CORS);
  } catch (err) {
    if (err instanceof ApiError) return json({ error: err.message }, 400, CORS);
    console.error("api failed", body.action, err);
    return json({ error: "Der opstod en fejl. Prøv igen." }, 500, CORS);
  }
}

async function handleMcp(req: Request, code: string): Promise<Response> {
  let household;
  try {
    household = await openHousehold(code);
  } catch (err) {
    console.error("auth failed", err);
    return json({ error: "unavailable" }, 503);
  }
  if (!household) return json({ error: "unauthorized" }, 401);
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const messages = Array.isArray(body) ? body : [body];
  const replies = [];
  for (const msg of messages) {
    const reply = await handleRpc(msg, household.store);
    if (reply) replies.push(reply);
  }
  if (!replies.length) return new Response(null, { status: 202 });
  return json(Array.isArray(body) ? replies : replies[0]);
}

// ------------------------------------------------------------------- cron
/** Sammenlign hemmeligheder i konstant tid (via SHA-256, så længden heller ikke afsløres). */
async function sameSecret(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  const ua = new Uint8Array(x), ub = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
  return diff === 0 && a.length > 0;
}

type Row = { id: string; data: unknown; updated_at: string };

/** Gem kun, hvis rækken ikke er ændret siden den blev læst. false = nogen har gemt imens. */
async function saveIfUnchanged(row: Row, data: unknown): Promise<boolean> {
  const resp = await fetch(`${REST}?id=eq.${row.id}&updated_at=eq.${encodeURIComponent(row.updated_at)}&select=id`, {
    method: "PATCH",
    headers: { ...HEADERS, Prefer: "return=representation" },
    body: JSON.stringify({ data, updated_at: new Date().toISOString() }),
  });
  if (!resp.ok) throw new Error(`cron save: ${resp.status}`);
  return (await resp.json()).length > 0;
}

/** Gem push-ændringerne. Har brugeren gemt imens, lægges ændringerne oven på de nye data. */
async function savePushChanges(row: Row, state: unknown, changes: ReturnType<typeof pushChanges>): Promise<boolean> {
  if (await saveIfUnchanged(row, state)) return true;
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(`${REST}?id=eq.${row.id}&select=id,data,updated_at`, { headers: HEADERS });
    if (!resp.ok) throw new Error(`cron reload: ${resp.status}`);
    const fresh: Row | undefined = (await resp.json())[0];
    if (!fresh) return false;
    if (await saveIfUnchanged(fresh, applyPushChanges(normalizeState(fresh.data), changes))) return true;
  }
  return false;
}

async function handleCron(req: Request): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const cfg = await getConfig();
  if (!cfg) return json({ error: "unavailable" }, 503);
  if (!(await sameSecret(req.headers.get("x-cron-token") ?? "", cfg.cronToken))) return json({ error: "unauthorized" }, 401);

  const summary = { households: 0, messages: 0, sent: 0, failed: 0, removed: 0, saved: 0, errors: 0, recalls_feed: true };
  let feed: unknown[] = [];
  try {
    feed = await fetchRecalls();
  } catch (err) {
    summary.recalls_feed = false;
    console.error("cron: tilbagekaldelser kunne ikke hentes", err);
  }
  const resp = await fetch(`${REST}?select=id,data,updated_at&limit=1000`, { headers: HEADERS });
  if (!resp.ok) return json({ error: `load: ${resp.status}` }, 500);
  const rows: Row[] = await resp.json();
  const now = new Date();

  for (const row of rows) {
    try {
      const state = normalizeState(row.data);
      if (!state.push.subs.length) continue;
      summary.households++;
      const before = structuredClone(state.push);
      const messages = buildNotifications(state, feed, now);
      const gone = new Set<string>();
      let delivered = 0;
      for (const message of messages) {
        summary.messages++;
        const results = await Promise.all(state.push.subs.map(async (sub: { endpoint: string }) => {
          if (gone.has(sub.endpoint)) return null;
          const res = await sendPush(sub as never, message, cfg.vapid);
          if (res.gone) gone.add(sub.endpoint);
          return res;
        }));
        delivered += results.filter((r) => r?.ok).length;
        summary.failed += results.filter((r) => r && !r.ok).length;
      }
      summary.sent += delivered;
      summary.removed += gone.size;
      // Nåede intet frem (fx en midlertidig fejl hos push-tjenesten), prøves beskederne igen næste time:
      // så gemmes kun, at døde tilmeldinger er fjernet, og markørerne sættes tilbage.
      const changes = delivered ? pushChanges(before, state.push, [...gone]) : { seen: [], gone: [...gone] };
      if (!hasChanges(changes)) continue;
      if (!delivered) state.push = applyPushChanges({ push: before }, changes).push;
      else applyPushChanges(state, changes);
      if (await savePushChanges(row, state, changes)) summary.saved++;
    } catch (err) {
      summary.errors++;
      console.error("cron: husstand fejlede", err);
    }
  }
  return json(summary);
}

Deno.serve((req: Request) => {
  const last = new URL(req.url).pathname.split("/").filter(Boolean).pop() ?? "";
  // "cron" og "api" skal kendes før alt andet: ellers ville de blive opfattet som en MCP-husstandskode.
  if (last === "cron") return handleCron(req);
  return last === "api" ? handleApi(req) : handleMcp(req, last);
});
