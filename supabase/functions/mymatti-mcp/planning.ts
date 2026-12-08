// Ugeplan, madpakker, priser og match mellem opskrifter og lageret.
import * as L from "./logic.ts";
import type { Any, Profile, State } from "./logic.ts";

// ------------------------------------------------------------ navnematch
// Ord, der beskriver varen, men ikke gør den til en anden vare: "Marinerede nakkekotelet-strimler" er nakkekoteletter,
// og "Jasminris, kogte" er jasminris. Tekst i parentes ignoreres helt.
const STOP = new Set([
  "øko", "økologisk", "økologiske", "frisk", "friske", "fersk", "ferske", "dansk", "danske", "store", "små", "stor", "lille",
  "stk", "med", "uden", "til", "eller", "evt", "fx", "pakke", "pose", "åbnet", "ekstra", "fine", "hel", "hele",
  "kogt", "kogte", "marineret", "marinerede", "blancheret", "blancherede",
  "frost", "frossen", "frosne", "frosset", "frysevarer", "hjemmelavet", "hjemmelavede", "hjemmebagt", "hjemmebagte",
  "hjemmefrosne", "strimler", "strimmel", "tern", "skiver", "stykker", "bidder",
]);
// Ord, der gør varen til en anden vare: "Kartofler på glas" er ikke friske kartofler. Begge navne skal have de samme.
const FORMS = new Map([
  ["glas", "glas"], ["dåse", "dåse"], ["dåser", "dåse"], ["konserves", "dåse"], ["syltet", "syltet"], ["syltede", "syltet"],
  ["tørret", "tørret"], ["tørrede", "tørret"], ["pulver", "pulver"],
  ["stegt", "stegt"], ["stegte", "stegt"], ["ristet", "stegt"], ["ristede", "stegt"],
]);

/** Små bogstaver uden parenteser og tegn: "Flåede tomater (øko)" → "flåede tomater". */
export function normName(s: unknown): string {
  return String(s ?? "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}

/** Ental og flertal bliver ens: "nakkekoteletter" og "nakkekotelet" → "nakekotelet", "kartofler" og "kartoffel" → "kartofl". */
export function stem(w: string): string {
  let s = w;
  const m = /(erne|ene|er|el|e|r)$/.exec(s);
  if (m && s.length - m[0].length >= 3) s = s.slice(0, m.index) + (m[0] === "el" ? "l" : "");
  return s.replace(/(\p{L})\1+/gu, "$1");
}
const raw = (s: string) => normName(s).split(" ").filter(Boolean);
const words = (s: string) => raw(s).filter((w) => w.length >= 3 && !STOP.has(w) && !FORMS.has(w)).map(stem);
const forms = (s: string) => [...new Set(raw(s).map((w) => FORMS.get(w)).filter(Boolean))].sort().join(",");
const CUTS = [...STOP].filter((w) => w.length >= 4).map(stem);

/** Er ordet et sammensat ord med kerneordet: "cherrytomat" ~ "tomat", "nakkekoteletstriml" ~ "nakekotelet". */
function compound(word: string, core: string): boolean {
  if (core.length < 5 || word.length <= core.length) return false;
  return word.endsWith(core) || (word.startsWith(core) && CUTS.includes(word.slice(core.length)));
}

/** Passer navnet a (fx en ingrediens) på navnet b (fx en lagervare)? Hellere for strengt end for løst. */
export function sameThing(a: string, b: string): boolean {
  const na = normName(a), nb = normName(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (forms(a) !== forms(b)) return false;
  const wa = words(a), wb = words(b);
  if (!wa.length || !wb.length) return false;
  const has = (list: string[], w: string) => list.includes(w);
  // "Flåede tomater" passer på "Flåede tomater, hakkede", og "Nakkekoteletter" på "Marinerede nakkekotelet-strimler".
  if (wa.every((w) => has(wb, w)) || wb.every((w) => has(wa, w))) return true;
  // Sammensatte ord: "tomater" i "cherrytomater". Kun lange ord, så "løg" ikke rammer "hvidløg".
  return (wa.length === 1 && wb.some((w) => compound(w, wa[0]))) || (wb.length === 1 && wa.some((w) => compound(w, wb[0])));
}

/** Lagervaren (med noget tilbage), der passer på navnet. Den, der udløber først, vælges. */
export function findStock(name: string, inventory: Any[]): Any | null {
  return matchItem(name, inventory.filter((i) => i.qty > 0));
}

/**
 * Lagervaren, der passer på navnet – også en fast vare på 0. Samme navn vinder, så en vare med noget tilbage,
 * og ellers den, der udløber først. Bruges, når Claude retter eller trækker fra lageret med et navn.
 */
export function matchItem(name: string, inventory: Any[]): Any | null {
  const hits = inventory.filter((i) => sameThing(name, i.name));
  const exact = normName(name);
  hits.sort((a, b) => Number(normName(b.name) === exact) - Number(normName(a.name) === exact) ||
    Number(b.qty > 0) - Number(a.qty > 0) || (L.daysLeft(a) ?? 9999) - (L.daysLeft(b) ?? 9999));
  return hits[0] ?? null;
}

/** Ting, en opskrift må antage er i huset (som i AI-prompten). */
const ASSUMED = /^(salt|peber|salt og peber|vand|koldt vand|varmt vand|kogende vand)$/;

/** Ingredienserne, der ikke er på lager (salt, peber og vand antages at være i huset). */
export function missingFor(recipe: Any, inventory: Any[]): string[] {
  return relinkRecipe(recipe, inventory).ingredients
    .filter((i: Any) => !i.in_stock && !ASSUMED.test(normName(i.name))).map((i: Any) => String(i.name));
}

/** Kan opskriften laves med det, der er på lager nu? */
export function canMakeNow(recipe: Any, inventory: Any[]): boolean {
  return (recipe.ingredients ?? []).length > 0 && missingFor(recipe, inventory).length === 0;
}

/** Hvor meget af lagervaren en mængde som "400 g" svarer til – i varens egen enhed. */
function useOf(amount: string, item: Any): number | null {
  if (!/\d/.test(String(amount ?? ""))) return null;
  const { qty, unit } = L.parseAmount(amount);
  const q = L.convert(qty, unit, item.unit);
  return q === null ? null : Math.round(Math.min(q, item.qty) * 1000) / 1000;
}

/**
 * Kobl opskriftens ingredienser til det lager, der er nu. Gemte opskrifter peger ellers på varer,
 * der for længst er brugt op, og nye varer med samme navn bliver ikke fundet.
 */
export function relinkRecipe(recipe: Any, inventory: Any[]): Any {
  const byId = new Map(inventory.map((i) => [i.id, i]));
  return {
    ...recipe,
    ingredients: (recipe.ingredients ?? []).map((ing: Any) => {
      const own = byId.get(ing.inventory_id ?? "");
      if (own && own.qty > 0) return { ...ing, in_stock: true, stock_name: own.name };
      const match = findStock(ing.name, inventory);
      if (!match) return { ...ing, inventory_id: null, use_qty: null, in_stock: false };
      return { ...ing, inventory_id: match.id, use_qty: useOf(ing.amount, match) ?? (own ? ing.use_qty : null), in_stock: true, stock_name: match.name };
    }),
  };
}

// ---------------------------------------------------------------- ugeplan
export const MEALS = ["Aftensmad", "Frokost", "Morgenmad"];

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
}

export function weekDays(from = L.today(), n = 7): string[] {
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}

/** Fjern gamle dage, så planen ikke vokser for evigt. */
export function prunePlan(state: State): void {
  const cutoff = addDays(L.today(), -7);
  state.plan = state.plan.filter((p: Any) => p.date >= cutoff).slice(-120);
}

/** Sæt en ret på en dag. En ret fra forslagene gemmes, så planen ikke mister den, når der laves nye forslag. */
export function planSet(state: State, p: Any): Any {
  const date = String(p.date ?? "");
  // Date.parse godtager "2026-02-31" (bliver til 3. marts), så datoen skal give sig selv tilbage.
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || addDays(date, 0) !== date) throw new Error("Vælg en dato.");
  if (date < addDays(L.today(), -7)) throw new Error("Datoen ligger for langt tilbage.");
  const meal = MEALS.includes(p.meal) ? p.meal : "Aftensmad";
  let recipe = null;
  if (p.recipe_id) {
    recipe = state.saved_recipes.find((r: Any) => r.id === p.recipe_id) ?? null;
    if (!recipe) {
      const sug = state.suggestions.find((r: Any) => r.id === p.recipe_id);
      if (!sug) throw new Error("Opskriften findes ikke længere.");
      if (sug.allergy_hits?.length) throw new Error("Opskriften rammer familiens allergier og kan ikke planlægges.");
      recipe = state.saved_recipes.find((r: Any) => r.title === sug.title);
      if (!recipe) {
        recipe = { ...sug, id: L.newId(), favorite: false };
        state.saved_recipes.push(recipe);
      }
    }
  }
  const title = String(recipe?.title ?? p.title ?? "").trim().slice(0, 100);
  if (!title) throw new Error("Vælg en ret, eller skriv hvad I skal have.");
  state.plan = state.plan.filter((x: Any) => !(x.date === date && x.meal === meal));
  const entry = { id: L.newId(), date, meal, recipe_id: recipe?.id ?? null, title };
  state.plan.push(entry);
  state.plan.sort((a: Any, b: Any) => a.date.localeCompare(b.date) || MEALS.indexOf(a.meal) - MEALS.indexOf(b.meal));
  prunePlan(state);
  return entry;
}

/** Læg det, der mangler til de planlagte retter, på indkøbslisten. Returnerer antal varer. */
export function planShop(state: State, from = L.today(), days = 7): number {
  const until = addDays(from, days - 1);
  // Tæl nye linjer på listen: samme vare i to retter (eller allerede på listen) giver kun én linje.
  const before = state.shopping.length;
  for (const entry of state.plan) {
    if (entry.date < from || entry.date > until || !entry.recipe_id) continue;
    const recipe = state.saved_recipes.find((r: Any) => r.id === entry.recipe_id);
    if (!recipe) continue;
    for (const ing of relinkRecipe(recipe, state.inventory).ingredients) {
      if (ing.in_stock) continue;
      L.addShopping(state, ing.name, ing.amount ?? "", recipe.title, ing.category, "recipe");
    }
  }
  return state.shopping.length - before;
}

// --------------------------------------------------------------- madpakker
export const LUNCH_GROUPS: [string, string, RegExp][] = [
  ["brod", "Brød", /knækbrød|rugbrød|brød|boller?\b|bolle|wraps?|tortilla|pita|bagel|riskage|majskage|toast/],
  ["paalaeg", "Pålæg", /pålæg|skinke|kalkun|leverpostej|postej|hummus|(?:^|\s)ost(?:\s|$)|skiveost|spegepølse|rullepølse|frikadelle|(?:^|\s)(?:kogte )?æg(?:\s|$)|makrel|(?:^|\s)tun(?:\s|$)|falafel|tofu|pesto|(?:^|\s)rester/],
  ["frugt", "Frugt & grønt", /æble|pære|banan|appelsin|mandarin|klementin|vindruer|druer|melon|jordbær|blåbær|hindbær|agurk|gulerod|gulerødder|cherrytomat|snacktomat|peberfrugt|sukkerærter|radise|kiwi|blomme|nektarin|ananas|mango/],
  ["snack", "Snack", /rosin|tørrede?|nødder|mandler|kiks|riskiks|müslibar|bar\b|frugtstang|popcorn|yoghurt|skyr|smoothie|chokolade|kage/],
];
const NOT_LUNCH = /dåse|flåede|frost|frossen|frosne|mel\b|gryn|pasta|ris\b|bouillon|krydderi|tørret gær|gær\b/;

/** Hverdagene i den uge, madpakkerne skal smøres til: resten af denne uge, eller næste uge i weekenden. */
export function lunchDays(from = L.today()): string[] {
  const dow = (d: string) => new Date(Date.parse(d)).getUTCDay(); // 0 = søndag
  let start = from;
  while (dow(start) === 0 || dow(start) === 6) start = addDays(start, 1);
  const out = [];
  for (let d = start; dow(d) !== 6 && dow(d) !== 0; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Forslag til madpakker ud fra lageret – uden AI. Varer med allergener for dem, der får madpakke, udelades. */
export function lunchPlan(state: State, avoid: L.AvoidRule[]): Any {
  const ids: string[] = state.settings.madpakke_for ?? [];
  const members = state.family.filter((m: Any) => ids.includes(m.id));
  const profile: Profile = L.familyProfile(state, members.length ? members.map((m: Any) => m.name) : null);
  // Hele nødder og mandler er en fejlsynkningsfare for børn under 5 år.
  const young = members.some((m: Any) => (L.ageOf(m) ?? 99) < 5);
  const usable = state.inventory
    .filter((i: Any) => i.qty > 0 && (L.daysLeft(i) ?? 1) >= 0)
    .filter((i: Any) => !L.checkText(i.name, profile).length && !L.avoidHits(i.name, avoid).length)
    .sort((a: Any, b: Any) => (L.daysLeft(a) ?? 9999) - (L.daysLeft(b) ?? 9999));
  // Hver vare hører kun til én gruppe, så den ikke foreslås to gange samme dag.
  // Rækkefølgen afgør: "Riskage" er brød, "Yoghurt med jordbær" er snack – ikke frugt.
  const PRIORITY = ["brod", "paalaeg", "snack", "frugt"];
  const groupOf = (n: string) => PRIORITY.find((k) => LUNCH_GROUPS.find(([key]) => key === k)![2].test(n));
  const groups = LUNCH_GROUPS.map(([key, label]) => {
    const options = usable.filter((i: Any) => {
      const n = i.name.toLowerCase();
      if (groupOf(n) !== key) return false;
      if (NOT_LUNCH.test(n)) return false;
      if (young && /nødder|mandler|(?:^|\s)nød(?:\s|$)/.test(n)) return false;
      // Frosset brød er fint i en madpakke; frossen frugt og råt kød fra fryseren er ikke.
      return key === "brod" || i.location !== "Fryser";
    });
    return { key, label, options: options.map((i: Any) => ({ id: i.id, name: i.name, days_left: L.daysLeft(i) })) };
  });
  const days = lunchDays().map((date, n) => ({
    date,
    items: groups.map((g) => {
      if (!g.options.length) return { group: g.label, name: null };
      // Frugt og grønt: to forskellige pr. dag, hvis der er nok.
      const pick = (k: number) => g.options[(n * (g.key === "frugt" ? 2 : 1) + k) % g.options.length].name;
      const names = g.key === "frugt" && g.options.length > 1 ? [pick(0), pick(1)] : [pick(0)];
      return { group: g.label, name: names.join(" + ") };
    }),
  }));
  const notes = [];
  if (young) notes.push("Til børn under 5 år: hele nødder er sorteret fra, og vindruer og cherrytomater skal skæres i mindre stykker.");
  return {
    for: members.map((m: Any) => ({ id: m.id, name: m.name, age: L.ageOf(m) })),
    notes,
    checked_for: profile.names,
    groups: groups.map((g) => ({ key: g.key, label: g.label, count: g.options.length, options: g.options.slice(0, 12) })),
    days,
    missing: groups.filter((g) => !g.options.length).map((g) => g.label),
  };
}

// ------------------------------------------------------------------ priser
const MAX_PRICES = 500;

/** Gem hvad en vare kostede, fx 25 kr. for "1 kg". Mængden bruges til at regne opskrifternes pris ud. */
export function setPrice(state: State, name: unknown, price: unknown, amount: unknown = ""): Any | null {
  const n = String(name ?? "").trim().slice(0, 80);
  const kr = Number(String(price ?? "").replace(",", "."));
  if (!n || !Number.isFinite(kr) || kr <= 0 || kr > 10000) return null;
  const entry = { name: n, price: Math.round(kr * 100) / 100, amount: String(amount ?? "").trim().slice(0, 40), date: L.today() };
  state.prices[normName(n)] = entry;
  const keys = Object.keys(state.prices);
  if (keys.length > MAX_PRICES) {
    keys.sort((a, b) => String(state.prices[a].date).localeCompare(String(state.prices[b].date)));
    for (const k of keys.slice(0, keys.length - MAX_PRICES)) delete state.prices[k];
  }
  return entry;
}

export function priceFor(name: string, prices: Record<string, Any>): Any | null {
  const exact = prices[normName(name)];
  if (exact) return exact;
  return Object.values(prices).find((p: Any) => sameThing(name, p.name)) ?? null;
}

/** Pris for en ingrediens ud fra sidste kendte pris. null, hvis prisen eller enheden ikke kendes. */
export function ingredientCost(ing: Any, prices: Record<string, Any>): number | null {
  const p = priceFor(ing.name, prices);
  if (!p) return null;
  const hasNum = (s: string) => /\d/.test(String(s ?? ""));
  if (!hasNum(p.amount)) return hasNum(ing.amount) ? null : p.price;
  if (!hasNum(ing.amount)) return null;
  const want = L.parseAmount(ing.amount), pack = L.parseAmount(p.amount);
  const q = L.convert(want.qty, want.unit, pack.unit);
  if (q === null || !pack.qty) return null;
  return Math.round((p.price * q / pack.qty) * 100) / 100;
}

export function recipeCost(recipe: Any, prices: Record<string, Any>): Any {
  const costs = (recipe.ingredients ?? []).map((i: Any) => ingredientCost(i, prices));
  const known = costs.filter((c: number | null) => c !== null) as number[];
  return { total: Math.round(known.reduce((a, b) => a + b, 0)), known: known.length, count: costs.length };
}

/** Anslået pris for indkøbslisten: sidste kendte pris pr. vare (hele pakker). */
export function shoppingEstimate(state: State): Any {
  const found = state.shopping.map((e: Any) => priceFor(e.name, state.prices)).filter(Boolean);
  return { total: Math.round(found.reduce((a: number, p: Any) => a + p.price, 0)), known: found.length, count: state.shopping.length };
}
