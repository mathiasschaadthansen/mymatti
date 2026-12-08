// Kør: node tests/ai_test.mjs – AI-kaldet: kort tænkning, ældre modeller uden tænkning og tidsgrænse (uden netværk).
import assert from "node:assert/strict";
import { parseItemsText, AIError } from "../supabase/functions/mymatti-mcp/ai.ts";
const calls = [];
const ok = (obj) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "tanke", thought: true }, { text: JSON.stringify(obj) }] } }] }), { status: 200 });
const log = console.log;
console.log = console.error = () => {}; // ai: statuslinjer
globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); calls.push(b.generationConfig.thinkingConfig);
  if (calls.length === 1) return new Response('{"error":{"message":"Thinking level LOW is not supported"}}', { status: 400 });
  return ok([{ name: "Mælk", qty: 1, unit: "l", category: "Andet", location: "Køleskab" }]); };
let r = await parseItemsText("k", "gemini-flash-latest", "mælk");
assert.deepEqual(calls, [{ thinkingLevel: "low" }, undefined]); assert.equal(r[0].name, "Mælk");
calls.length = 0; globalThis.fetch = async (u, init) => { calls.push(JSON.parse(init.body).generationConfig.thinkingConfig); return ok([]); }; await parseItemsText("k", "gemini-flash-lite-latest", "x"); assert.deepEqual(calls, [undefined]);
globalThis.fetch = async (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason)));
const keep = setTimeout(() => {}, 5000); const orig = AbortSignal.timeout; AbortSignal.timeout = () => orig.call(AbortSignal, 50);
await assert.rejects(parseItemsText("k", "gemini-flash-latest", "x"), (e) => e instanceof AIError && /i tide/.test(e.message));
// Overbelastet hovedmodel (503) → lite-modellen svarer.
const urls = []; AbortSignal.timeout = orig;
globalThis.fetch = async (url) => { urls.push(url.split("/models/")[1].split(":")[0]);
  return urls.length === 1 ? new Response("{}", { status: 503 }) : ok([{ name: "Ris", qty: 1, unit: "kg", category: "Kolonial", location: "Kolonial" }]); };
r = await parseItemsText("k", "gemini-flash-latest", "ris");
assert.deepEqual(urls, ["gemini-flash-latest", "gemini-flash-lite-latest"]); assert.equal(r[0].name, "Ris");
// Hovedmodellen hænger → lite-modellen svarer i stedet for en fejl.
urls.length = 0; AbortSignal.timeout = () => orig.call(AbortSignal, 50);
globalThis.fetch = async (url, init) => { urls.push(url.split("/models/")[1].split(":")[0]);
  if (urls.length === 1) return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason)));
  return ok([]); };
await parseItemsText("k", "gemini-flash-latest", "x");
assert.deepEqual(urls, ["gemini-flash-latest", "gemini-flash-lite-latest"]);
AbortSignal.timeout = orig; clearTimeout(keep);
log("ok – AI-kaldet bruger kort tænkning, falder tilbage uden, skifter til lite-modellen ved overbelastning og giver en fejl i stedet for at hænge");
