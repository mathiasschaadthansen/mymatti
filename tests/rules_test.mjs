// Kør: node tests/rules_test.mjs – husstandens undgå-liste (fx E250) og at allergitjekket er uændret.
import assert from "node:assert/strict";
import { avoidHits, checkText, familyProfile, normalizeAvoidList, normalizeForAvoid, normalizeState } from "../supabase/functions/mymatti-mcp/logic.ts";
import { handleRpc } from "../supabase/functions/mymatti-mcp/mcp.ts";
import { act, ApiError, view } from "../supabase/functions/mymatti-mcp/api.ts";
import { buildRecipePrompt, finalizeRecipe } from "../supabase/functions/mymatti-mcp/ai.ts";

const E250 = { name: "E250", aliases: ["natriumnitrit", "nitrit", "nitritsalt", "kaliumnitrit"] };
const rules = normalizeAvoidList([E250]);

// ---- matching: store/små bogstaver, mellemrum og bindestreg i E-numre, aliaser
for (const text of ["E250", "e250", "E 250", "e 250", "E-250", "E.250", "Konserveringsmiddel (E 250)", "salt, E250, sukker"]) {
  assert.deepEqual(avoidHits(text, rules), ["E250"], `«${text}» burde ramme E250`);
}
for (const text of ["Natriumnitrit", "NITRIT", "Nitritsalt", "nitritsaltet", "Kaliumnitrit", "Spegepølse med natriumnitrit"]) {
  assert.deepEqual(avoidHits(text, rules), ["E250"], `aliaset i «${text}» burde ramme E250`);
}
for (const text of ["E2500", "E25", "E252", "Kaliumnitrat (E252)", "Basmatiris", "Hakkede tomater", "Spidskommen 250 g", ""]) {
  assert.deepEqual(avoidHits(text, rules), [], `«${text}» burde ikke ramme`);
}
assert.equal(normalizeForAvoid("E 250 og e-251"), "e250 og e251");

// ---- benægtelser: "uden", "fri for", "ingen", "ikke tilsat" foran, eller "-fri" bagefter, giver ingen advarsel
for (const text of [
  "Baconterninger (øko, uden E250)", "nitritfri bacon", "Nitrit-fri pølser", "E250-fri", "E 250 fri", "Nitritfrie pølser",
  "Bacon uden tilsat nitrit", "Ikke tilsat natriumnitrit", "IKKE TILSAT E250", "Fri for nitrit", "Ingen E 250", "uden kaliumnitrit",
]) {
  assert.deepEqual(avoidHits(text, rules), [], `«${text}» er en benægtelse og burde ikke give advarsel`);
}
// ... men et ikke-benægtet træf i samme tekst giver stadig advarsel
for (const text of [
  "bacon med nitrit", "Bacon med nitrit", "Bacon med E250", "uden løg, med nitrit", "Uden E250, men med nitritsalt",
  "Uden skind med nitrit", "Spegepølse med natriumnitrit", "Uden røg – tilsat nitrit",
]) {
  assert.deepEqual(avoidHits(text, rules), ["E250"], `«${text}» burde stadig give advarsel`);
}
// "fri" midt i et ord er ikke en benægtelse.
assert.deepEqual(avoidHits("Palmefrikadeller", normalizeAvoidList([{ name: "Palme", aliases: [] }])), ["Palme"]);
// Et alias skrevet som "E 250" matcher også.
assert.deepEqual(avoidHits("e250", normalizeAvoidList([{ name: "Nitrit", aliases: ["E 250"] }])), ["Nitrit"]);
// Korte ord skal stå alene: "is" må ikke ramme "ris".
assert.deepEqual(avoidHits("Ris", normalizeAvoidList([{ name: "Is", aliases: [] }])), []);
// Aliaser som kommasepareret tekst, dubletter og tomme navne ryddes op.
assert.deepEqual(normalizeAvoidList([{ name: " Palmeolie ", aliases: "palmefedt, , Palmeolie,palmefedt" }, { name: "palmeolie" }, { name: "" }]),
  [{ name: "Palmeolie", aliases: ["palmefedt"] }]);

// ---- normalizeState giver tomme regler til gamle husstande og bevarer eksisterende
assert.deepEqual(normalizeState({}).settings.undgaa, []);
assert.equal(normalizeState({}).settings.oevrige_regler, "");
assert.deepEqual(normalizeState({ settings: { undgaa: [E250] } }).settings.undgaa, rules);

// ---- MCP: regler, update_rules og separate undgaa_advarsel
const family = [
  { id: "a", name: "A", allergies: ["maelk", "aeg", "fisk", "noedder"], other_allergies: "oksekød", tolerates: "mandler" },
  { id: "b", name: "B", allergies: [] },
];
let db = { family, settings: {} };
const store = { load: async () => structuredClone(db), save: async (s) => { db = structuredClone(s); } };
let id = 0;
const call = async (name, args) => {
  const r = (await handleRpc({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } }, store)).result;
  let out = r.content[0].text;
  try { out = JSON.parse(out); } catch { /* fejlbesked i ren tekst */ }
  return { out, isError: r.isError };
};
const ALLERGY_TEXTS = ["Piskefløde", "Laks", "Marcipan", "Hasselnødder", "Hakkebøf", "Ris", "Æg", "Spegepølse med nitrit"];

const before = (await call("check_allergens", { texts: ALLERGY_TEXTS })).out;
assert.deepEqual(before.undgaa_advarsel, []);

let r = await call("update_rules", { add: [E250, { name: "Palmeolie", aliases: ["palmefedt"] }], oevrige_regler: "Helst ikke mere end 2 gange kød om ugen." });
assert.deepEqual(r.out.tilfoejet, ["E250", "Palmeolie"]);
r = await call("update_rules", { remove: ["palmeolie", "Findes ikke"] });
assert.deepEqual([r.out.fjernet, r.out.ikke_fundet], [["palmeolie"], ["Findes ikke"]]);
assert.equal((await call("update_rules", { add: [{ name: " " }] })).isError, true);

const h = (await call("get_household", {})).out;
assert.deepEqual(h.regler.undgaa, rules);
assert.equal(h.regler.oevrige_regler, "Helst ikke mere end 2 gange kød om ugen.");
assert.ok("spor_af" in h.regler && "varevalg" in h.regler && "personer" in h.regler);

// Allergitjekket er uændret af undgå-listen: samme advarsler og samme "ok".
const after = (await call("check_allergens", { texts: ALLERGY_TEXTS })).out;
assert.deepEqual(after.advarsler, before.advarsler);
assert.equal(after.ok, before.ok);
assert.deepEqual(after.undgaa_advarsel, [{ tekst: "Spegepølse med nitrit", rammer: ["E250"] }]);
// En tekst, der kun rammer undgå-listen, giver ingen allergiadvarsel og ok=true.
const negatedCheck = (await call("check_allergens", { texts: ["nitritfri bacon", "Baconterninger (øko, uden E250)", "bacon med nitrit"] })).out;
assert.deepEqual(negatedCheck.undgaa_advarsel, [{ tekst: "bacon med nitrit", rammer: ["E250"] }]);
const onlyAvoid = (await call("check_allergens", { texts: ["Natriumnitrit", "E 250"] })).out;
assert.deepEqual([onlyAvoid.advarsler, onlyAvoid.ok, onlyAvoid.undgaa_advarsel.length], [[], true, 2]);
for (const t of ALLERGY_TEXTS) assert.deepEqual(checkText(t, familyProfile(db)), checkText(t, familyProfile({ ...db, settings: { undgaa: [] } })));

r = await call("add_to_inventory", { items: [{ name: "Spegepølse (E250)", qty: 1, unit: "pk" }, { name: "Ris", qty: 1, unit: "kg" }] });
assert.deepEqual(r.out.undgaa_advarsel, [{ vare: "Spegepølse (E250)", rammer: ["E250"] }]);
r = await call("add_to_shopping_list", { items: [{ name: "Bacon med nitritsalt" }, { name: "Gulerødder" }, { name: "Nitritfri bacon" }, { name: "Baconterninger (øko, uden E250)" }] });
assert.deepEqual(r.out.undgaa_advarsel, [{ vare: "Bacon med nitritsalt", rammer: ["E250"] }]);
assert.deepEqual(r.out.allergi_advarsler, []);
const hh = (await call("get_household", {})).out;
assert.deepEqual(hh.lager.find((i) => i.vare === "Spegepølse (E250)").undgaa_advarsel, ["E250"]);
assert.deepEqual(hh.lager.find((i) => i.vare === "Spegepølse (E250)").allergi_advarsel, []);

// save_recipe: undgå-listen giver advarsel men gemmer; allergier afviser stadig.
r = await call("save_recipe", { title: "Pastaret med bacon", ingredients: [{ name: "Bacon med nitrit", amount: "100 g" }], steps: ["Steg"] });
assert.equal(r.isError, false);
assert.equal(r.out.gemt, "Pastaret med bacon");
assert.deepEqual(r.out.undgaa_advarsel, [{ tekst: "Bacon med nitrit", rammer: ["E250"] }]);
r = await call("save_recipe", { title: "Flødesovs", ingredients: [{ name: "Piskefløde", amount: "2 dl" }, { name: "E250", amount: "1 knsp" }], steps: [] });
assert.equal(r.isError, true);
assert.ok(r.out.afvist && r.out.advarsler.length && r.out.undgaa_advarsel.length === 1);

// ---- web-API: tilføj/fjern undgå-poster, fritekst, og advarsler i visningen
const state = normalizeState(structuredClone(db));
const deps = { geminiKey: "", geminiModel: "" };
await act(state, "avoid_add", { name: "Palmeolie", aliases: "palmefedt, palmekerneolie" }, deps);
assert.deepEqual(state.settings.undgaa.map((x) => x.name), ["E250", "Palmeolie"]);
await act(state, "avoid_add", { name: "palmeolie", aliases: "palmefedt" }, deps);
assert.deepEqual(state.settings.undgaa[1], { name: "palmeolie", aliases: ["palmefedt"] });
await assert.rejects(() => act(state, "avoid_add", { name: "" }, deps), ApiError);
assert.equal((await act(state, "avoid_remove", { name: "PALMEOLIE" }, deps)).save, true);
assert.equal((await act(state, "avoid_remove", { name: "findes ikke" }, deps)).save, false);
await act(state, "settings_save", { oevrige_regler: "  Ingen sødestoffer  " }, deps);
assert.equal(state.settings.oevrige_regler, "Ingen sødestoffer");
const v = view(state, deps);
assert.deepEqual(v.inventory.find((i) => i.name === "Spegepølse (E250)").avoid, ["E250"]);
assert.deepEqual(v.inventory.find((i) => i.name === "Spegepølse (E250)").warnings, []);
assert.deepEqual(v.shopping.find((e) => e.name === "Bacon med nitritsalt").avoid, ["E250"]);
assert.equal(v.saved_recipes[0].avoid_hits.length, 1);
assert.deepEqual(v.saved_recipes[0].allergy_hits, []);

// ---- opskrifter: undgå-listen står i AI-prompten, og giver avoid_hits men ikke allergy_hits
const profile = familyProfile(state);
const prompt = buildRecipePrompt([], profile, { count: 1, meal: "Aftensmad", persons: 4, max_time: 20, max_missing: 0, traces: "", avoid: state.settings.undgaa, rules_text: state.settings.oevrige_regler });
assert.ok(prompt.includes("- E250 (også kaldet natriumnitrit, nitrit, nitritsalt, kaliumnitrit)"));
assert.ok(prompt.includes("ØVRIGE REGLER: Ingen sødestoffer"));
const rec = finalizeRecipe({ title: "Pølseret", ingredients: [{ name: "Pølser med nitrit", amount: "4 stk" }], steps: [], allergens: [] }, [], profile, state.settings.undgaa);
assert.deepEqual(rec.allergy_hits, []);
assert.deepEqual(rec.avoid_hits, ["E250 – fundet i «Pølser med nitrit»"]);

console.log("ok – undgå-liste, update_rules, separate advarsler og uændret allergitjek");
