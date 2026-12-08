// Kør: node tests/planning_test.mjs – afprøver ugeplan, madpakker, priser og match mellem opskrifter og lager (uden AI).
import assert from "node:assert/strict";
import * as P from "../supabase/functions/mymatti-mcp/planning.ts";
import * as L from "../supabase/functions/mymatti-mcp/logic.ts";
import { act, ApiError, view } from "../supabase/functions/mymatti-mcp/api.ts";
import { handleRpc } from "../supabase/functions/mymatti-mcp/mcp.ts";

// Datoer bygges ud fra appens eget ur (Europe/Copenhagen), så testen virker hele døgnet.
const T = L.today();
const day = (n) => P.addDays(T, n);
const item = (raw) => L.makeItem(raw);
const throwsMsg = (fn, part) => assert.throws(fn, (e) => e.message.includes(part), `burde fejle med «${part}»`);

// ------------------------------------------------------------ navnematch
assert.equal(P.normName("Flåede tomater (øko)"), "flåede tomater");
assert.equal(P.normName("  Kylling-bryst, i strimler! "), "kylling bryst i strimler");
assert.equal(P.normName(null), "");

const same = [
  ["Flåede tomater", "Flåede tomater (øko)"], ["tomater", "Cherrytomater"], ["Ost", "Revet ost"],
  ["Kyllingebryst", "Kyllingebryst i strimler"], ["Flåede tomater", "Flåede tomater, hakkede"], ["LØG", "løg"],
  ["Gulerødder", "Økologiske gulerødder"],
];
for (const [a, b] of same) assert.ok(P.sameThing(a, b), `«${a}» burde passe på «${b}»`);
const differ = [
  ["Løg", "Hvidløg"], ["Hvidløg", "Løg"], ["Løg", "Rødløg"], ["Mælk", "Havremælk"], ["Smør", "Smørbar"], ["Æg", "Æggenudler"],
  ["Ris", "Riskage"], ["Pasta", "Pastasauce"], ["", "Løg"], ["Øko", "Løg"], ["Tomater", "Tomatpuré"],
];
for (const [a, b] of differ) assert.ok(!P.sameThing(a, b), `«${a}» må ikke passe på «${b}»`);

// Kerneordet: parenteser og ord som "kogte", "marinerede", "øko", "frost" og "hjemmelavet" ignoreres,
// ental/flertal og sammensatte ord bliver til samme vare – men "på glas", "dåse" og "tørrede" er en anden vare.
const core = [
  ["Nakkekoteletter", "Marinerede nakkekotelet-strimler"], ["Nakkekoteletter", "Nakkekotelet-strimler, marinerede (til stegte ris)"],
  ["Nakkekoteletter", "Nakkekoteletstrimler"], ["Nakkekotelet", "Nakkekoteletter"],
  ["Jasminris", "Jasminris, kogte (til stegte ris)"], ["Ærter", "Ærter, fine (Änglamark, øko, frost)"],
  ["Ferskenmarmelade", "Ferskenmarmelade (hjemmelavet 2/9-2026)"], ["Kartoffel", "Kartofler (øko, danske)"],
  ["Æble", "Æbler"], ["Pærer", "Pære"], ["Grønne bønner", "Grønne bønner (frost, uden mærkat)"], ["Hjemmelavet pesto", "Pesto"],
];
for (const [a, b] of core) assert.ok(P.sameThing(a, b) && P.sameThing(b, a), `«${a}» burde passe på «${b}»`);
const coreDiffer = [
  ["Kartofler", "Kartofler på glas"], ["Kikærter", "Tørrede kikærter"], ["Rødkål", "Syltet rødkål"], ["Løg", "Stegte løg"],
  ["Tomater", "Tomater på dåse"], ["Jasminris", "Basmatiris"], ["Ris", "Grødris"], ["Løg", "Løgpulver"],
];
for (const [a, b] of coreDiffer) assert.ok(!P.sameThing(a, b) && !P.sameThing(b, a), `«${a}» må ikke passe på «${b}»`);
assert.equal(P.stem("nakkekoteletter"), P.stem("nakkekotelet"));
assert.equal(P.stem("kartofler"), P.stem("kartoffel"));

// "Kartofler på glas" er ikke friske kartofler – heller ikke når det er den eneste kartoffelvare.
{
  const inv = [item({ id: "glas", name: "Kartofler på glas", qty: 1, unit: "glas" })];
  assert.equal(P.findStock("Kartofler", inv), null);
  inv.push(item({ id: "fri", name: "Kartofler (øko, danske)", qty: 2, unit: "kg" }));
  assert.equal(P.findStock("Kartofler", inv).id, "fri");
  assert.equal(P.findStock("Kartofler på glas", inv).id, "glas");
}

// matchItem finder også faste varer på 0 og foretrækker samme navn, så en vare med noget tilbage.
{
  const inv = [
    item({ id: "m0", name: "Mælk", qty: 0, unit: "l", min_qty: 1 }),
    item({ id: "m1", name: "Mælk (øko)", qty: 1, unit: "l" }),
    item({ id: "n", name: "Nakkekotelet-strimler, marinerede (til stegte ris)", qty: 400, unit: "g" }),
  ];
  assert.equal(P.matchItem("Mælk", inv).id, "m1", "normName er ens, og den har noget tilbage");
  assert.equal(P.matchItem("Mælk", [inv[0]]).id, "m0");
  assert.equal(P.matchItem("Nakkekoteletter", inv).id, "n");
  assert.equal(P.matchItem("Løg", inv), null);
}

// findStock: kun varer med noget tilbage; nøjagtigt navn foretrækkes, ellers den der udløber først.
{
  const inv = [
    item({ id: "c1", name: "Cherrytomater", qty: 1, expires: day(5) }),
    item({ id: "c2", name: "Snack cherrytomater", qty: 1, expires: day(1) }),
    item({ id: "c0", name: "Cherrytomater", qty: 0, min_qty: 1, expires: day(0) }),
    item({ id: "h", name: "Hvidløg", qty: 3 }),
  ];
  assert.equal(P.findStock("Cherrytomater", inv).id, "c1", "nøjagtigt navn med noget tilbage vinder");
  assert.equal(P.findStock("Tomater", inv).id, "c2", "ellers den, der udløber først");
  assert.equal(P.findStock("Løg", inv), null);
}

// ------------------------------------------------------ relinkRecipe
{
  const inv = [
    item({ id: "tom2", name: "Flåede tomater (øko)", qty: 2, unit: "dåse" }),
    item({ id: "okse", name: "Hakket oksekød", qty: 1, unit: "kg", expires: day(2) }),
    item({ id: "milk", name: "Mælk", qty: 0, unit: "l", min_qty: 1 }),
    item({ id: "hvid", name: "Hvidløg", qty: 4 }),
    item({ id: "pasta", name: "Pasta", qty: 500, unit: "g" }),
    item({ id: "fløde", name: "Fløde", qty: 0.25, unit: "l" }),
    item({ id: "salt", name: "Salt", qty: 1, unit: "pk" }),
  ];
  const recipe = {
    id: "r1", title: "Kødsovs", ingredients: [
      { name: "Flåede tomater", amount: "1 dåse", inventory_id: "tom-brugt-op", use_qty: 1 }, // den oprindelige vare er væk
      { name: "Hakket oksekød", amount: "400 g", inventory_id: null, use_qty: null }, // g mod kg
      { name: "Mælk", amount: "2 dl", inventory_id: "milk", use_qty: 0.2 }, // fast vare på 0 = ikke på lager
      { name: "Løg", amount: "1 stk", inventory_id: null }, // må ikke ramme hvidløg
      { name: "Pasta", amount: "500 g", inventory_id: "pasta", use_qty: 450 }, // egen vare findes stadig
      { name: "Fløde", amount: "1 l", inventory_id: null }, // mere end der er → begrænses til lageret
      { name: "Salt", amount: "efter smag", inventory_id: null }, // ingen mængde
    ],
  };
  const linked = P.relinkRecipe(recipe, inv);
  const [tom, okse, milk, onion, pasta, flode, salt] = linked.ingredients;
  assert.deepEqual([tom.inventory_id, tom.in_stock, tom.use_qty, tom.stock_name], ["tom2", true, 1, "Flåede tomater (øko)"]);
  assert.deepEqual([okse.inventory_id, okse.use_qty, okse.in_stock], ["okse", 0.4, true]);
  assert.deepEqual([milk.in_stock, milk.inventory_id, milk.use_qty], [false, null, null]);
  assert.deepEqual([onion.in_stock, onion.inventory_id], [false, null]);
  assert.deepEqual([pasta.inventory_id, pasta.use_qty, pasta.in_stock, pasta.stock_name], ["pasta", 450, true, "Pasta"]);
  assert.equal(flode.use_qty, 0.25);
  assert.deepEqual([salt.inventory_id, salt.use_qty, salt.in_stock], ["salt", null, true]);
  assert.equal(recipe.ingredients[0].inventory_id, "tom-brugt-op", "den gemte opskrift ændres ikke");
  assert.deepEqual(P.relinkRecipe({ id: "x", title: "Tom" }, inv).ingredients, []);

  // En ny vare med samme navn bliver fundet, når den oprindelige er brugt op.
  inv.push(item({ id: "milk2", name: "Mælk", qty: 1, unit: "l" }));
  const again = P.relinkRecipe(recipe, inv).ingredients[2];
  assert.deepEqual([again.inventory_id, again.in_stock, again.use_qty], ["milk2", true, 0.2]);
}

// ------------------------------------------------------------- datoer
assert.equal(P.addDays("2026-12-31", 1), "2027-01-01");
assert.equal(P.addDays("2026-03-29", 1), "2026-03-30", "sommertid må ikke skubbe datoen");
assert.equal(P.addDays("2026-03-01", -1), "2026-02-28");
assert.deepEqual(P.weekDays("2026-12-28"), ["2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
assert.equal(P.weekDays().length, 7);
assert.equal(P.weekDays()[0], T);

// lunchDays: hverdage fra i dag til fredag; i weekenden næste uge.
const mon = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"];
assert.deepEqual(P.lunchDays("2026-12-12"), mon, "lørdag → næste mandag-fredag");
assert.deepEqual(P.lunchDays("2026-12-13"), mon, "søndag → næste mandag-fredag");
assert.deepEqual(P.lunchDays("2026-12-14"), mon);
assert.deepEqual(P.lunchDays("2026-12-16"), mon.slice(2));
assert.deepEqual(P.lunchDays("2026-12-18"), ["2026-12-18"]);

// ---------------------------------------------------------- normalizeState
{
  const s = L.normalizeState(null);
  assert.deepEqual([s.plan, s.prices, s.push, s.settings.madpakke_for], [[], {}, { subs: [], recalls_seen: [] }, []]);
  const kept = L.normalizeState({ plan: [{ id: "p" }], prices: { løg: { name: "Løg", price: 5 } }, push: { subs: [{ endpoint: "x" }] }, settings: { madpakke_for: ["a"] } });
  assert.deepEqual([kept.plan.length, kept.prices.løg.price, kept.push.subs.length, kept.push.recalls_seen, kept.settings.madpakke_for], [1, 5, 1, [], ["a"]]);
  const broken = L.normalizeState({ plan: {}, prices: [], push: [], settings: { madpakke_for: "a" } });
  assert.deepEqual([broken.plan, broken.prices, broken.push.subs, broken.settings.madpakke_for], [[], {}, [], []]);
}

// ---------------------------------------------------------------- ugeplan
{
  const state = L.normalizeState({
    family: [{ id: "e", name: "Emma", allergies: ["maelk"] }],
    inventory: [item({ id: "pasta", name: "Pasta", qty: 500, unit: "g" }), item({ id: "løg", name: "Løg", qty: 3 })],
  });
  state.suggestions = [
    { id: "s1", title: "Pasta med tomat", ingredients: [{ name: "Pasta", amount: "400 g" }, { name: "Flåede tomater", amount: "1 dåse", category: "Kolonial" }], allergy_hits: [] },
    { id: "s2", title: "Lasagne", ingredients: [{ name: "Ost", amount: "200 g" }], allergy_hits: ["Mælk (Emma)"] },
  ];
  throwsMsg(() => P.planSet(state, { date: "i morgen", title: "Pizza" }), "dato");
  throwsMsg(() => P.planSet(state, { title: "Pizza" }), "dato");
  throwsMsg(() => P.planSet(state, { date: "2026-02-31", title: "Pizza" }), "dato");
  throwsMsg(() => P.planSet(state, { date: T, title: "   " }), "Vælg en ret");
  throwsMsg(() => P.planSet(state, { date: T, recipe_id: "findes-ikke" }), "findes ikke");
  throwsMsg(() => P.planSet(state, { date: T, recipe_id: "s2" }), "allergier");
  assert.equal(state.saved_recipes.length, 0);
  assert.equal(state.plan.length, 0);

  // Et forslag gemmes, så planen ikke mister det, når der laves nye forslag.
  const e1 = P.planSet(state, { date: day(1), recipe_id: "s1", meal: "Natmad" });
  assert.equal(state.saved_recipes.length, 1);
  const saved = state.saved_recipes[0];
  assert.deepEqual([saved.title, saved.favorite], ["Pasta med tomat", false]);
  assert.notEqual(saved.id, "s1");
  assert.deepEqual([e1.date, e1.meal, e1.recipe_id, e1.title], [day(1), "Aftensmad", saved.id, "Pasta med tomat"]);
  // Samme forslag igen: ingen dublet i de gemte opskrifter.
  P.planSet(state, { date: day(3), recipe_id: "s1" });
  assert.equal(state.saved_recipes.length, 1);
  assert.equal(state.plan.find((p) => p.date === day(3)).recipe_id, saved.id);
  // En gemt opskrift bruges direkte.
  assert.equal(P.planSet(state, { date: day(2), recipe_id: saved.id, meal: "Frokost" }).recipe_id, saved.id);

  // Fritekst, og en ny ret på samme dag og måltid erstatter den gamle.
  const free = P.planSet(state, { date: day(1), title: "  Pizza  " });
  assert.deepEqual([free.title, free.recipe_id], ["Pizza", null]);
  assert.equal(state.plan.filter((p) => p.date === day(1)).length, 1);
  P.planSet(state, { date: day(1), meal: "Morgenmad", title: "Grød" });
  P.planSet(state, { date: day(1), meal: "Frokost", title: "x".repeat(150) });
  assert.equal(state.plan.find((p) => p.title.startsWith("x")).title.length, 100);
  // Sorteret efter dato og derefter Aftensmad, Frokost, Morgenmad.
  assert.deepEqual(state.plan.map((p) => [p.date, p.meal]), [
    [day(1), "Aftensmad"], [day(1), "Frokost"], [day(1), "Morgenmad"], [day(2), "Frokost"], [day(3), "Aftensmad"],
  ]);

  // Gamle dage ryddes: mere end 7 dage siden forsvinder, præcis 7 dage siden bliver.
  state.plan.unshift({ id: "gl", date: day(-8), meal: "Aftensmad", title: "Gammel" }, { id: "kant", date: day(-7), meal: "Aftensmad", title: "Kant" });
  P.prunePlan(state);
  assert.ok(!state.plan.some((p) => p.id === "gl"));
  assert.ok(state.plan.some((p) => p.id === "kant"));

  // planShop: kun de næste 7 dage, kun retter med opskrift, og kun det der mangler.
  state.saved_recipes.push(
    { id: "r-out", title: "Om otte dage", ingredients: [{ name: "Laks", amount: "400 g" }] },
    { id: "r-old", title: "I går", ingredients: [{ name: "Rejer", amount: "200 g" }] },
    { id: "r-løg", title: "Løgsuppe", ingredients: [{ name: "Løg", amount: "1 kg" }, { name: "Hvidløg", amount: "2 fed" }] },
  );
  state.plan.push(
    { id: "o", date: day(7), meal: "Aftensmad", recipe_id: "r-out", title: "Om otte dage" },
    { id: "y", date: day(-1), meal: "Aftensmad", recipe_id: "r-old", title: "I går" },
    { id: "d", date: day(4), meal: "Aftensmad", recipe_id: "slettet", title: "Slettet opskrift" },
    { id: "l", date: day(6), meal: "Aftensmad", recipe_id: "r-løg", title: "Løgsuppe" },
  );
  const added = P.planShop(state);
  assert.deepEqual(state.shopping.map((e) => e.name).sort(), ["Flåede tomater", "Hvidløg"], "pasta og løg er på lager; laks og rejer er uden for ugen");
  const tomEntry = state.shopping.find((e) => e.name === "Flåede tomater");
  assert.deepEqual([tomEntry.amount, tomEntry.reason, tomEntry.category, tomEntry.source], ["1 dåse", "Pasta med tomat", "Kolonial", "recipe"]);
  assert.equal(added, 2, "samme ret to gange i ugen tæller kun de varer, der faktisk kom på listen");
  assert.equal(P.planShop(state), 0, "allerede på listen → intet nyt");
  assert.equal(P.planShop(state, day(7), 1), 1, "et andet vindue tager laksen med");
}

// -------------------------------------------------------------- madpakker
{
  const state = L.normalizeState({
    family: [
      { id: "e", name: "Emma", allergies: ["maelk"] },
      { id: "f", name: "Far", allergies: ["noedder"] },
    ],
    settings: { madpakke_for: ["e"], undgaa: [{ name: "Nitrit", aliases: ["E250"] }] },
    inventory: [
      item({ id: "rug", name: "Rugbrød", qty: 1, location: "Kolonial" }),
      item({ id: "bol", name: "Boller", qty: 6, location: "Fryser" }), // frosset brød er fint
      item({ id: "rev", name: "Revet ost", qty: 200, unit: "g", location: "Køleskab" }),
      item({ id: "ski", name: "Skiveost", qty: 300, unit: "g", location: "Køleskab" }),
      item({ id: "lev", name: "Leverpostej", qty: 1, location: "Køleskab", expires: day(3) }),
      item({ id: "spe", name: "Spegepølse med E 250", qty: 1, location: "Køleskab" }),
      item({ id: "æbl", name: "Æbler", qty: 6, location: "Køleskab", expires: day(9) }),
      item({ id: "pær", name: "Pærer", qty: 4, location: "Køleskab", expires: day(4) }),
      item({ id: "gul", name: "Gulerødder", qty: 1, unit: "kg", location: "Køleskab" }),
      item({ id: "ban", name: "Bananer", qty: 3, location: "Kolonial", expires: day(-1) }), // udløbet
      item({ id: "agu", name: "Agurk", qty: 0, min_qty: 1, location: "Køleskab" }), // tom
      item({ id: "blå", name: "Blåbær", qty: 250, unit: "g", location: "Fryser" }), // frossen frugt
      item({ id: "ana", name: "Ananas i dåse", qty: 1, location: "Kolonial" }),
      item({ id: "nød", name: "Hasselnødder", qty: 100, unit: "g", location: "Kolonial" }),
    ],
  });
  let lp = P.lunchPlan(state, state.settings.undgaa);
  const opts = (key) => lp.groups.find((g) => g.key === key).options.map((o) => o.name);
  assert.deepEqual(lp.for, [{ id: "e", name: "Emma", age: null }]);
  assert.deepEqual(lp.checked_for, ["Emma"]);
  assert.deepEqual(opts("brod").sort(), ["Boller", "Rugbrød"]);
  assert.deepEqual(opts("paalaeg"), ["Leverpostej"], "ingen ost til Emma (mælk) og ingen spegepølse (E250 på undgå-listen)");
  assert.deepEqual(opts("frugt"), ["Pærer", "Æbler", "Gulerødder"], "sorteret efter udløb; uden udløbet, tom, frossen og dåse");
  assert.deepEqual(opts("snack"), ["Hasselnødder"], "Emma tåler nødder");
  assert.deepEqual(lp.missing, []);
  assert.equal(lp.groups.find((g) => g.key === "frugt").options[0].days_left, 4);

  // Dagene følger lunchDays fra i dag, og frugt er to forskellige pr. dag.
  assert.deepEqual(lp.days.map((d) => d.date), P.lunchDays());
  for (const d of lp.days) {
    assert.deepEqual(d.items.map((i) => i.group), ["Brød", "Pålæg", "Frugt & grønt", "Snack"]);
    const [a, b] = d.items[2].name.split(" + ");
    assert.ok(a && b && a !== b, `to forskellige frugter: ${d.items[2].name}`);
  }
  if (lp.days.length > 1) assert.notEqual(lp.days[0].items[2].name, lp.days[1].items[2].name, "frugten skifter fra dag til dag");

  // Far har nøddeallergi: ingen nødder, og snack mangler.
  state.settings.madpakke_for = ["f"];
  lp = P.lunchPlan(state, state.settings.undgaa);
  assert.deepEqual(opts("snack"), []);
  assert.ok(opts("paalaeg").includes("Revet ost") && opts("paalaeg").includes("Skiveost"));
  assert.deepEqual(lp.missing, ["Snack"]);
  assert.ok(lp.days.every((d) => d.items[3].name === null));

  // Ingen valgt → hele familien tjekkes.
  state.settings.madpakke_for = [];
  lp = P.lunchPlan(state, []);
  assert.deepEqual([lp.for, lp.checked_for], [[], ["Emma", "Far"]]);
  assert.deepEqual(opts("paalaeg").sort(), ["Leverpostej", "Spegepølse med E 250"], "uden undgå-listen er spegepølsen med");

  // Kun én frugt → kun én pr. dag.
  state.inventory = state.inventory.filter((i) => !["æbl", "pær"].includes(i.id));
  lp = P.lunchPlan(state, []);
  assert.ok(lp.days.every((d) => d.items[2].name === "Gulerødder"));
}

// ---------------------------------------------------------------- priser
{
  const state = L.normalizeState(null);
  assert.equal(P.setPrice(state, "", 10), null);
  assert.equal(P.setPrice(state, "Løg", "abc"), null);
  assert.equal(P.setPrice(state, "Løg", 0), null);
  assert.equal(P.setPrice(state, "Løg", -5), null);
  assert.equal(P.setPrice(state, "Løg", 20000), null);
  assert.deepEqual(state.prices, {});
  const e = P.setPrice(state, "  Hakket oksekød (8-12%) ", "39,999", " 1 kg ");
  assert.deepEqual(e, { name: "Hakket oksekød (8-12%)", price: 40, amount: "1 kg", date: T });
  assert.equal(state.prices["hakket oksekød"], e);
  P.setPrice(state, "Hakket oksekød", 45, "1 kg"); // samme vare → overskrives
  assert.equal(Object.keys(state.prices).length, 1);
  assert.equal(state.prices["hakket oksekød"].price, 45);

  const prices = {};
  const s2 = { prices };
  P.setPrice(s2, "Kyllingebryst", 20, "1 kg");
  P.setPrice(s2, "Flåede tomater (øko)", 8, "1 dåse");
  P.setPrice(s2, "Mælk", 12, "1 l");
  P.setPrice(s2, "Salt", 5);
  P.setPrice(s2, "Æg", 30, "10 stk");
  assert.equal(P.priceFor("kyllingebryst", prices).price, 20);
  assert.equal(P.priceFor("Flåede tomater", prices).price, 8, "fundet med navnematch");
  assert.equal(P.priceFor("Hvidløg", prices), null);
  const cost = (name, amount) => P.ingredientCost({ name, amount }, prices);
  assert.equal(cost("Kyllingebryst", "200 g"), 4, "200 g af 20 kr/kg = 4 kr");
  assert.equal(cost("Kyllingebryst", "1,5 kg"), 30);
  assert.equal(cost("Mælk", "2 dl"), 2.4);
  assert.equal(cost("Æg", "3"), 9);
  assert.equal(cost("Flåede tomater", "2 dåse"), 16);
  assert.equal(cost("Kyllingebryst", "2 stk"), null, "stk kan ikke regnes om til kg");
  assert.equal(cost("Kyllingebryst", "efter smag"), null);
  assert.equal(cost("Salt", "efter smag"), 5, "pris uden mængde bruges, når ingrediensen heller ingen mængde har");
  assert.equal(cost("Salt", "1 tsk"), null);
  assert.equal(cost("Hvidløg", "2 fed"), null);

  const rc = P.recipeCost({ ingredients: [{ name: "Kyllingebryst", amount: "400 g" }, { name: "Mælk", amount: "2,5 dl" }, { name: "Hvidløg", amount: "2 fed" }] }, prices);
  assert.deepEqual(rc, { total: 11, known: 2, count: 3 }, "8 + 3 kr, og hvidløg er ukendt");
  assert.deepEqual(P.recipeCost({}, prices), { total: 0, known: 0, count: 0 });

  const s3 = L.normalizeState({ prices });
  L.addShopping(s3, "Mælk", "2 l");
  L.addShopping(s3, "Kyllingebryst");
  L.addShopping(s3, "Hvidløg");
  assert.deepEqual(P.shoppingEstimate(s3), { total: 32, known: 2, count: 3 }, "hele pakker: 12 + 20 kr");

  // Højst 500 priser: de ældste ryddes.
  const big = L.normalizeState(null);
  for (let i = 0; i < 500; i++) big.prices[`vare ${i}`] = { name: `Vare ${i}`, price: 1, amount: "", date: i === 7 ? "2020-01-01" : "2026-01-01" };
  P.setPrice(big, "Ny vare", 10);
  assert.equal(Object.keys(big.prices).length, 500);
  assert.ok(!("vare 7" in big.prices) && "ny vare" in big.prices);
}

// ------------------------------------------------------------------ API
{
  const sent = [];
  let pushOk = true;
  const deps = { geminiKey: "", geminiModel: "", vapidPublic: "PUBKEY", sendPush: async (sub, msg) => { sent.push([sub.endpoint, msg.tag]); return pushOk; } };
  const state = L.normalizeState({ family: [{ id: "e", name: "Emma", allergies: ["maelk"] }, { id: "f", name: "Far", allergies: [] }] });
  const run = (action, payload, d = deps) => act(state, action, payload, d);
  const fails = async (action, payload, part, d = deps) => {
    await assert.rejects(() => run(action, payload, d), (e) => e instanceof ApiError && e.message.includes(part), `${action} burde fejle med «${part}»`);
  };

  await run("inventory_add", { items: [
    { name: "Hakket oksekød", qty: 1, unit: "kg", location: "Køleskab", category: "Kød & fisk" },
    { name: "Flåede tomater (øko)", qty: 2, unit: "dåse" },
    { name: "Rugbrød", qty: 1, location: "Kolonial" },
    { name: "Skiveost", qty: 300, unit: "g", location: "Køleskab" },
    { name: "Æbler", qty: 6, location: "Køleskab" },
  ] });
  state.saved_recipes.push({ id: "ks", title: "Kødsovs", favorite: false, ingredients: [
    { name: "Hakket oksekød", amount: "400 g", inventory_id: "brugt-op", use_qty: 400 },
    { name: "Flåede tomater", amount: "1 dåse", inventory_id: null },
    { name: "Løg", amount: "1 stk", inventory_id: null, category: "Frugt & grønt" },
  ], steps: [] });
  await run("price_set", { name: "Hakket oksekød", price: "60", amount: "1 kg" });
  await fails("price_set", { name: " ", price: 10 }, "navn");
  await fails("price_set", { name: "Løg", price: "gratis" }, "pris");
  await run("price_set", { name: "Løg", price: 4, amount: "1 stk" });
  await run("price_set", { name: "Løg", price: "" }); // tom pris sletter
  assert.equal(state.prices["løg"], undefined);

  let v = view(state, deps);
  const ks = v.saved_recipes[0];
  assert.equal(ks.ingredients[0].inventory_id, state.inventory.find((i) => i.name === "Hakket oksekød").id, "kobles til den nye vare");
  assert.equal(ks.ingredients[0].use_qty, 0.4);
  assert.deepEqual(ks.ingredients.map((i) => i.in_stock), [true, true, false]);
  assert.deepEqual(ks.cost, { total: 24, known: 1, count: 3 });
  assert.deepEqual(v.plan.map((d) => d.date), P.weekDays());
  assert.ok(v.plan.every((d) => d.meals.length === 0));
  assert.deepEqual(v.prices.map((p) => p.name), ["Hakket oksekød"]);
  assert.deepEqual(v.push, { available: true, public_key: "PUBKEY", devices: 0 });
  assert.deepEqual(view(state, { geminiKey: "", geminiModel: "" }).push, { available: false, public_key: "", devices: 0 });
  assert.deepEqual(v.lunch.checked_for, ["Emma", "Far"]);
  assert.ok(!v.lunch.groups.find((g) => g.key === "paalaeg").options.length, "skiveost udelades pga. Emmas mælkeallergi");

  // Ugeplan via API
  await fails("plan_set", { date: "nej", title: "Pizza" }, "dato");
  await run("plan_set", { date: day(1), recipe_id: "ks" });
  await run("plan_set", { date: day(2), title: "Pizza" });
  await run("plan_set", { date: day(9), title: "Langt ude" });
  v = view(state, deps);
  assert.deepEqual(v.plan[1].meals.map((m) => [m.title, m.missing]), [["Kødsovs", 1]]);
  assert.deepEqual(v.plan[2].meals.map((m) => [m.title, m.missing]), [["Pizza", null]]);
  assert.ok(!v.plan.some((d) => d.meals.some((m) => m.title === "Langt ude")), "kun 7 dage i visningen");
  let res = await run("plan_shop", {});
  assert.deepEqual([res.save, res.extra.added], [true, 1]);
  assert.deepEqual(state.shopping.map((e) => [e.name, e.reason]), [["Løg", "Kødsovs"]]);
  assert.equal((await run("plan_shop", {})).save, false);
  const pizza = state.plan.find((p) => p.title === "Pizza");
  assert.equal((await run("plan_remove", { id: pizza.id })).save, true);
  assert.equal((await run("plan_remove", { id: pizza.id })).save, false);

  // Madpakker
  await run("lunch_for", { members: ["f", "ukendt"] });
  assert.deepEqual(state.settings.madpakke_for, ["f"]);
  assert.deepEqual(view(state, deps).lunch.groups.find((g) => g.key === "paalaeg").options.map((o) => o.name), ["Skiveost"]);
  res = await run("lunch_shop", {});
  assert.deepEqual([res.save, res.extra.added], [true, 1]);
  const snack = state.shopping.find((e) => e.name === "Snack til madpakker");
  assert.deepEqual([snack.reason, snack.category], ["Madpakker", "Andet"]);
  await run("lunch_for", { members: "e" });
  assert.deepEqual(state.settings.madpakke_for, []);
  // Sletter man en person, fjernes vedkommende fra madpakkerne.
  await run("lunch_for", { members: ["e", "f"] });
  await run("family_delete", { id: "f" });
  assert.deepEqual(state.settings.madpakke_for, ["e"]);

  // Priser på indkøbslisten og fra bestillingen
  await run("shopping_add", { name: "Havremælk", amount: "1 l" });
  await run("price_set", { name: "Havremælk", price: 15, amount: "1 l" });
  v = view(state, deps);
  assert.equal(v.shopping.find((e) => e.name === "Havremælk").price.price, 15);
  assert.equal(v.shopping.find((e) => e.name === "Løg").price, null);
  assert.deepEqual(v.shopping_estimate, { total: 15, known: 1, count: state.shopping.length });
  const loeg = state.shopping.find((e) => e.name === "Løg");
  const oat = state.shopping.find((e) => e.name === "Havremælk");
  for (const e of [loeg, oat]) await run("shopping_toggle", { id: e.id, in_cart: true });
  await run("order_complete", { amount: 100, prices: [{ id: loeg.id, price: "3,5" }, { id: oat.id, price: 18 }, { id: "findes-ikke", price: 99 }, null, { id: loeg.id, price: "nej" }] });
  assert.deepEqual([state.prices["løg"].price, state.prices["løg"].amount, state.prices["løg"].name], [3.5, "1 stk", "Løg"]);
  assert.equal(state.prices["havremælk"].price, 18);
  assert.equal(Object.keys(state.prices).length, 3);
  assert.ok(state.inventory.some((i) => i.name === "Løg"));

  // Push
  await fails("push_subscribe", { subscription: { endpoint: "http://usikker", keys: { p256dh: "a", auth: "b" } } }, "gyldig");
  await fails("push_subscribe", { subscription: { endpoint: "https://push.example/1", keys: { p256dh: "a" } } }, "gyldig");
  await fails("push_subscribe", {}, "gyldig");
  const sub = (n) => ({ subscription: { endpoint: `https://push.example/${n}`, keys: { p256dh: "p", auth: "a" } }, device: "Telefon" });
  await run("push_subscribe", sub(1));
  await run("push_subscribe", sub(1));
  assert.equal(state.push.subs.length, 1, "samme enhed tilmeldes kun én gang");
  assert.deepEqual([state.push.subs[0].device, state.push.subs[0].added], ["Telefon", T]);
  for (let i = 2; i <= 12; i++) await run("push_subscribe", sub(i));
  assert.equal(state.push.subs.length, 10);
  assert.ok(!state.push.subs.some((s) => s.endpoint.endsWith("/1")), "de ældste falder af");
  assert.equal(view(state, deps).push.devices, 10);
  await run("push_test", { endpoint: "https://push.example/12" });
  assert.deepEqual(sent, [["https://push.example/12", "test"]]);
  await fails("push_test", { endpoint: "https://push.example/1" }, "ikke slået til");
  await fails("push_test", { endpoint: "https://push.example/12" }, "ikke slået til", { geminiKey: "", geminiModel: "" });
  pushOk = false;
  await fails("push_test", { endpoint: "https://push.example/12" }, "kunne ikke sendes");
  assert.equal((await run("push_unsubscribe", { endpoint: "https://push.example/12" })).save, true);
  assert.equal((await run("push_unsubscribe", { endpoint: "https://push.example/12" })).save, false);
  assert.equal(state.push.subs.length, 9);
}

// ------------------------------------------------------------------ MCP
{
  let db = {
    family: [{ id: "e", name: "Emma", allergies: ["maelk"] }],
    inventory: [item({ id: "pasta", name: "Pasta", qty: 500, unit: "g" }), item({ id: "tom", name: "Flåede tomater", qty: 1, unit: "dåse" })],
    saved_recipes: [
      { id: "pt", title: "Pasta med tomat", ingredients: [{ name: "Pasta", amount: "400 g", inventory_id: "gammel" }, { name: "Flåede tomater (øko)", amount: "1 dåse" }], steps: [] },
      { id: "ls", title: "Laksesuppe", ingredients: [{ name: "Laks", amount: "300 g" }, { name: "Pasta", amount: "100 g" }], steps: [] },
    ],
  };
  let saves = 0;
  const store = { load: async () => structuredClone(db), save: async (s) => { db = structuredClone(s); saves++; } };
  let rpcId = 0;
  const call = async (name, args) => {
    const r = (await handleRpc({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }, store)).result;
    let out = r.content[0].text;
    try { out = JSON.parse(out); } catch { /* ren tekst */ }
    return { out, isError: r.isError };
  };
  const tools = (await handleRpc({ jsonrpc: "2.0", id: 0, method: "tools/list" }, store)).result.tools.map((t) => t.name);
  assert.ok(["update_mealplan", "update_favorites", "set_prices"].every((t) => tools.includes(t)));
  assert.ok(!tools.includes("plan_meal") && !tools.includes("set_recipe_favorite"), "de gamle navne vises ikke længere");

  let r = await call("get_household", {});
  assert.deepEqual(r.out.kan_laves_nu, ["Pasta med tomat"], "laksesuppen mangler laks");
  assert.deepEqual(r.out.ugeplan.map((d) => d.dato), P.weekDays());
  assert.ok(r.out.ugeplan.every((d) => d.maaltider.length === 0));

  r = await call("plan_meal", { date: day(1), title: "laksesuppe" });
  assert.equal(r.isError, false);
  assert.deepEqual(r.out, { planlagt: "Laksesuppe", dato: day(1), maaltid: "Aftensmad", gemt_opskrift: true, mangler: ["Laks"] });
  assert.equal(db.plan[0].recipe_id, "ls");
  r = await call("plan_meal", { date: day(1), title: "Pizza", meal: "Frokost" });
  assert.deepEqual([r.out.planlagt, r.out.gemt_opskrift, r.out.mangler, r.out.maaltid], ["Pizza", false, null, "Frokost"]);
  assert.equal(db.plan.find((p) => p.title === "Pizza").recipe_id, null);
  r = await call("get_household", {});
  assert.deepEqual(r.out.ugeplan[1].maaltider, [{ maaltid: "Aftensmad", ret: "Laksesuppe" }, { maaltid: "Frokost", ret: "Pizza" }]);

  const before = saves;
  assert.equal((await call("plan_meal", { date: "snart", title: "Pizza" })).isError, true);
  assert.equal((await call("plan_meal", { date: day(2) })).isError, true);
  assert.equal(saves, before, "fejl gemmes ikke");

  r = await call("plan_meal", { date: day(1), meal: "Frokost", remove: true });
  assert.deepEqual([r.out.fjernet, r.isError], [true, false]);
  assert.deepEqual(db.plan.map((p) => p.title), ["Laksesuppe"]);
  const s2 = saves;
  r = await call("plan_meal", { date: day(1), meal: "Frokost", remove: true });
  assert.equal(r.out.fjernet, false);
  assert.equal(saves, s2);

  r = await call("set_prices", { items: [
    { name: "Laks", price_kr: 50, amount: "500 g" }, { name: "Pasta", price_kr: "12,5", amount: "1 kg" },
    { name: "", price_kr: 10 }, { name: "Gratis", price_kr: 0 }, "ikke et objekt",
  ] });
  assert.deepEqual(r.out, { gemt: ["Laks", "Pasta"], sprunget_over: ["", "Gratis"] });
  assert.deepEqual([db.prices["laks"].price, db.prices["pasta"].price, db.prices["laks"].amount], [50, 12.5, "500 g"]);
  const s3 = saves;
  r = await call("set_prices", { items: [{ name: "Laks", price_kr: -1 }] });
  assert.deepEqual(r.out.gemt, []);
  assert.equal(saves, s3, "intet gemt → ingen skrivning");
}

// ------------------------------------- kan_laves_nu og "cooked" med kerneord (eksemplet fra Stegte ris)
{
  let db = {
    family: [{ id: "a", name: "A", allergies: ["aeg", "maelk"] }, { id: "f", name: "Far", allergies: [] }],
    inventory: [
      item({ id: "nak", name: "Nakkekotelet-strimler, marinerede (til stegte ris)", qty: 400, unit: "g", location: "Køleskab" }),
      item({ id: "jas", name: "Jasminris, kogte (til stegte ris)", qty: 600, unit: "g", location: "Køleskab" }),
      item({ id: "ært", name: "Ærter, fine (Änglamark, øko, frost)", qty: 450, unit: "g", location: "Fryser" }),
      item({ id: "soja", name: "Sojasauce (øko, ØGØ, 250 ml)", qty: 250, unit: "ml" }),
      item({ id: "kglas", name: "Kartofler på glas", qty: 1, unit: "glas" }),
    ],
    saved_recipes: [
      { id: "sr", title: "Stegte ris med nakkekoteletter", ingredients: [
        { name: "Nakkekoteletter", amount: "400 g" }, { name: "Jasminris", amount: "500 g" }, { name: "Ærter", amount: "200 g" },
        { name: "Sojasauce", amount: "3 spsk" }, { name: "Salt og peber", amount: "efter smag" },
      ], steps: [] },
      { id: "kar", title: "Kartoffelsalat", ingredients: [{ name: "Kartofler", amount: "1 kg" }], steps: [] },
      { id: "om", title: "Omelet", ingredients: [{ name: "Æg", amount: "6 stk" }, { name: "Mælk", amount: "1 dl" }], steps: [] },
      { id: "fl", title: "Fiskefrikadeller med ris", ingredients: [{ name: "Fiskefrikadeller", amount: "8 stk" }], steps: [] },
    ],
    settings: { undgaa: [{ name: "Palmeolie", aliases: [] }] },
  };
  let saves = 0;
  const store = { load: async () => structuredClone(db), save: async (s) => { db = structuredClone(s); saves++; } };
  let rpcId = 100;
  const call = async (name, args) => {
    const r = (await handleRpc({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }, store)).result;
    let out = r.content[0].text;
    try { out = JSON.parse(out); } catch { /* ren tekst */ }
    return { out, isError: r.isError };
  };

  let r = await call("get_household", {});
  assert.deepEqual(r.out.kan_laves_nu, ["Stegte ris med nakkekoteletter"], "kartoffelsalaten kan ikke laves med kartofler på glas");

  // "cooked": Claude trækker fra med opskriftens egne navne.
  r = await call("update_inventory", { cooked: "Stegte ris med nakkekoteletter", changes: [
    { name: "Nakkekoteletter", used_qty: 400 }, { name: "Jasminris", used_qty: 500 }, { name: "Ærter", used_qty: 200 },
    { name: "Kartofler", used_qty: 1 },
  ] });
  assert.deepEqual(r.out.opdateret, [
    "Nakkekotelet-strimler, marinerede (til stegte ris): brugt op", "Jasminris, kogte (til stegte ris): 100 g tilbage",
    "Ærter, fine (Änglamark, øko, frost): 250 g tilbage",
  ]);
  assert.deepEqual(r.out.ikke_fundet, ["Kartofler"], "kartofler på glas må ikke trækkes fra som friske kartofler");
  assert.equal(db.inventory.find((i) => i.id === "kglas").qty, 1);
  r = await call("get_household", {});
  assert.deepEqual(r.out.kan_laves_nu, [], "nu mangler nakkekoteletterne");

  // ------------------------------------------------------------ update_mealplan
  r = await call("update_mealplan", { date: day(1), meal: "aftensmad", title: "stegte ris med nakkekoteletter" });
  assert.equal(r.isError, false);
  assert.deepEqual([r.out.planlagt, r.out.maaltid, r.out.gemt_opskrift, r.out.erstattede], ["Stegte ris med nakkekoteletter", "Aftensmad", true, null]);
  assert.deepEqual([r.out.allergi_advarsel, r.out.undgaa_advarsel, r.out.tjekket_for], [[], [], ["A", "Far"]]);
  assert.deepEqual(r.out.mangler, ["Nakkekoteletter"]);
  assert.equal(db.plan[0].recipe_id, "sr");

  // Allergiadvarsel for den gemte opskrift – men kun for dem, der spiser med.
  r = await call("update_mealplan", { date: day(2), title: "Omelet" });
  assert.equal(r.isError, false, "planlægges med en advarsel, ligesom de andre værktøjer");
  assert.ok(r.out.allergi_advarsel.some((w) => w.includes("Æg (A)")) && r.out.allergi_advarsel.some((w) => w.includes("Mælk")));
  r = await call("update_mealplan", { date: day(2), title: "Omelet", eaters: ["far"] });
  assert.deepEqual([r.out.allergi_advarsel, r.out.tjekket_for, r.out.erstattede], [[], ["Far"], null]);
  assert.equal((await call("update_mealplan", { date: day(2), title: "Omelet", eaters: ["Ukendt"] })).isError, true);

  // Fritekst tjekkes på titlen, og undgå-listen giver undgaa_advarsel.
  r = await call("update_mealplan", { date: day(3), meal: "Frokost", title: "Rejesalat med palmeolie" });
  assert.deepEqual([r.out.gemt_opskrift, r.out.mangler], [false, null]);
  assert.deepEqual(r.out.undgaa_advarsel, [{ tekst: "Rejesalat med palmeolie", rammer: ["Palmeolie"] }]);
  r = await call("update_mealplan", { date: day(3), meal: "Frokost", title: "Fiskefrikadeller med ris" });
  assert.equal(r.out.erstattede, "Rejesalat med palmeolie");

  // Flyt: samme ret og opskrift, ny dag/måltid. Står der noget, erstattes det.
  r = await call("update_mealplan", { date: day(1), move_to_date: day(4) });
  assert.deepEqual([r.out.flyttet, r.out.til, r.out.erstattede], ["Stegte ris med nakkekoteletter", { dato: day(4), maaltid: "Aftensmad" }, null]);
  assert.equal(db.plan.find((x) => x.date === day(4)).recipe_id, "sr");
  assert.ok(!db.plan.some((x) => x.date === day(1)));
  r = await call("update_mealplan", { date: day(4), move_to_date: day(2) });
  assert.equal(r.out.erstattede, "Omelet");
  r = await call("update_mealplan", { date: day(2), move_to_meal: "Frokost" });
  assert.deepEqual(r.out.til, { dato: day(2), maaltid: "Frokost" });

  r = await call("get_household", {});
  assert.deepEqual(r.out.ugeplan[2].maaltider, [{ maaltid: "Frokost", ret: "Stegte ris med nakkekoteletter" }]);
  assert.deepEqual(r.out.ugeplan[3].maaltider, [{ maaltid: "Frokost", ret: "Fiskefrikadeller med ris" }]);

  // Fjern, og fejl der ikke gemmes.
  r = await call("update_mealplan", { date: day(3), meal: "frokost", remove: true });
  assert.deepEqual([r.out.fjernet, r.out.dagen_nu], ["Fiskefrikadeller med ris", []]);
  const s0 = saves;
  for (const bad of [
    { date: day(3), meal: "Frokost", remove: true }, { date: day(5), move_to_date: day(6) }, { date: day(2), meal: "Brunch", title: "Pizza" },
    { date: day(2) }, { date: "snart", title: "Pizza" }, { date: day(2), meal: "Frokost", move_to_date: "i morgen" },
  ]) assert.equal((await call("update_mealplan", bad)).isError, true, JSON.stringify(bad));
  assert.equal(saves, s0, "fejl gemmes ikke");
  assert.ok(db.plan.some((x) => x.date === day(2) && x.meal === "Frokost"), "et mislykket flyt mister ikke måltidet");

  // Det gamle navn virker stadig for Claude-klienter, der har det gemt.
  r = await call("plan_meal", { date: day(5), title: "Pizza" });
  assert.deepEqual([r.isError, r.out.planlagt], [false, "Pizza"]);

  // ------------------------------------------------------------ update_favorites
  r = await call("update_favorites", { add: ["stegte ris", "Omelet"], remove: [] });
  assert.deepEqual([r.out.tilfoejet, r.out.favoritter, r.out.ikke_fundet], [["Stegte ris med nakkekoteletter", "Omelet"], ["Stegte ris med nakkekoteletter", "Omelet"], []]);
  r = await call("update_favorites", { remove: ["omelet"], add: ["Lasagne"] });
  assert.deepEqual([r.out.fjernet, r.out.ikke_fundet, r.out.favoritter], [["Omelet"], ["Lasagne"], ["Stegte ris med nakkekoteletter"]]);
  assert.ok(r.out.gemte_opskrifter.includes("Omelet"), "ukendt navn → listen over gemte opskrifter");
  r = await call("get_household", {});
  assert.deepEqual(r.out.favoritter, ["Stegte ris med nakkekoteletter"]);
  const s1 = saves;
  assert.equal((await call("update_favorites", {})).isError, true);
  r = await call("update_favorites", { add: ["Lasagne"] });
  assert.equal(saves, s1, "intet fundet → ingen skrivning");
  r = await call("set_recipe_favorite", { title: "Omelet" });
  assert.deepEqual(r.out.favoritter, ["Stegte ris med nakkekoteletter", "Omelet"], "det gamle navn virker stadig");

  const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, store);
  assert.ok(init.result.instructions.includes("update_mealplan") && init.result.instructions.includes("update_favorites"));
  assert.ok(!init.result.instructions.includes("plan_meal") && !init.result.instructions.includes("set_recipe_favorite"));
}

console.log("ok – navnematch (kerneord), ugeplan, madpakker, priser, push og MCP-værktøjerne update_mealplan, update_favorites og set_prices virker");
