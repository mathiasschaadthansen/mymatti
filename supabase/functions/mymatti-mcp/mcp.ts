// MCP-server (JSON-RPC over HTTP, uden session) med værktøjer til husstandens lager, allergier og indkøb.
import * as L from "./logic.ts";
import type { Any, State } from "./logic.ts";
import * as P from "./planning.ts";

export type Store = { load: () => Promise<State>; save: (state: State) => Promise<void> };

const INSTRUCTIONS = `Mymatti er en dansk families madlager, allergier og indkøbsliste.
- Kald altid get_household først. Svar på dansk.
- Allergierne er absolutte krav. Aftensmad skal kunne tåles af alle i familien, medmindre brugeren siger andet.
- "taaler_alligevel" er undtagelser, personen godt kan tåle (fx mandler trods nøddeallergi); check_allergens tager højde for dem.
- Kald check_allergens med alle ingredienser, før du foreslår en ret eller et produkt, og foreslå aldrig noget, der giver en advarsel.
  Tjekket er ordbaseret og kan overse noget: brug også din egen viden om skjulte allergener, og bed brugeren læse varedeklarationen.
- Undgå varer på undgå-listen, og bed brugeren tjekke varedeklarationen. Undgå-listen er husstandens egne regler, ikke allergier:
  "undgaa_advarsel" er en advarsel, ikke en afvisning. "oevrige_regler" er husstandens øvrige regler i fritekst.
- Tag hensyn til familiemedlemmernes alder (fx madpakker og portioner til børn). "alder" er null, hvis den ikke er oplyst.
- Brug lagerets varer først, især dem der udløber snart. Opdatér lageret med update_inventory, når brugeren har lavet en ret.
- Gemte opskrifter kan være favoritter ("favoritter" i get_household). Foreslå gerne favoritterne, når brugeren mangler idéer,
  og tilføj eller fjern favoritter med update_favorites, når brugeren beder om det.
- Ugeplanen ("ugeplan" i get_household) viser, hvad familien skal have de næste 7 dage. Tilføj, flyt eller fjern måltider med
  update_mealplan, når brugeren beder om det. Angiv eaters, hvis ikke hele familien spiser med. Får du allergi_advarsel,
  så sig det tydeligt til brugeren og foreslå en anden ret; undgaa_advarsel er kun en advarsel.
- "kan_laves_nu" er gemte opskrifter, hvor alt er på lager. Varer matches på kerneordet, så "Nakkekoteletter" finder
  "Marinerede nakkekotelet-strimler". Når en ret er lavet, kan du trække ingredienserne fra med update_inventory og
  opskriftens egne navne.
- Når du ser priser (fx hos Bilka ToGo), så gem dem med set_prices, så appen kan regne opskrifternes pris ud.
- Du må aldrig bestille eller betale. Indkøb lægges på listen eller i kurven; brugeren gennemfører selv hos Bilka ToGo.`;

const str = { type: "string" }, numT = { type: "number" }, bool = { type: "boolean" };
const itemProps = {
  name: { ...str, description: "Kort dansk varenavn uden mængde, fx 'Havremælk'" },
  qty: numT,
  unit: { type: "string", enum: L.UNITS },
  category: { type: "string", enum: L.CATEGORIES },
  location: { type: "string", enum: L.LOCATIONS },
  expires: { ...str, description: "Udløbsdato ÅÅÅÅ-MM-DD, hvis den kendes" },
  days_fresh: { ...numT, description: "Skønnet holdbarhed i dage fra i dag, hvis datoen ikke kendes" },
  min_qty: { ...numT, description: "Sættes kun for faste varer: minimum, før varen automatisk lægges på indkøbslisten" },
};

const TOOLS: Any[] = [
  {
    name: "get_household",
    description: "Hent familiens allergier og præferencer, hele lageret (med dage til udløb), indkøbslisten og månedsbudgettet. Kald den først.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "check_allergens",
    description: "Tjek ingredienser eller produktnavne mod familiens allergier og husstandens undgå-liste. Returnerer allergiadvarsler pr. tekst, der rammer, og separat undgaa_advarsel for undgå-listen. Kald den før hvert forslag til ret eller produkt.",
    inputSchema: {
      type: "object",
      properties: {
        texts: { type: "array", items: str, description: "Ingrediens- eller produktnavne, ét pr. element" },
        eaters: { type: "array", items: str, description: "Navne på dem, der spiser med. Udelad for hele familien." },
      },
      required: ["texts"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "add_to_inventory",
    description: "Læg varer på lager, fx efter indkøb eller når brugeren fortæller, hvad de har. Ens varer samme sted lægges sammen.",
    inputSchema: {
      type: "object",
      properties: { items: { type: "array", items: { type: "object", properties: itemProps, required: ["name"] } } },
      required: ["items"],
    },
  },
  {
    name: "update_inventory",
    description: "Ret lageret: træk forbrug fra (used_qty), sæt ny mængde, dato eller minimum, eller fjern en vare. Find varen med id (helst) eller navn.",
    inputSchema: {
      type: "object",
      properties: {
        changes: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: str, name: str,
              used_qty: { ...numT, description: "Forbrug, der trækkes fra" },
              unit: { ...str, description: "Enhed for used_qty/set_qty, hvis den ikke er varens egen" },
              set_qty: numT, expires: str, min_qty: { ...numT, description: "0 fjerner varen som fast vare" },
              remove: bool,
            },
          },
        },
        cooked: { ...str, description: "Navnet på retten, hvis ændringen skyldes, at den er lavet" },
      },
      required: ["changes"],
    },
  },
  {
    name: "add_to_shopping_list",
    description: "Læg varer på indkøbslisten til Bilka ToGo. Faste varer under minimum kommer på af sig selv.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: str, amount: { ...str, description: "Fx '1 kg' eller '2 stk'" },
              reason: { ...str, description: "Fx rettens navn" }, category: { type: "string", enum: L.CATEGORIES },
            },
            required: ["name"],
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "update_shopping_list",
    description: "Markér varer som lagt i kurven (in_cart) eller fjern dem fra indkøbslisten. Find varen med navn eller id.",
    inputSchema: {
      type: "object",
      properties: {
        changes: { type: "array", items: { type: "object", properties: { id: str, name: str, in_cart: bool, remove: bool } } },
      },
      required: ["changes"],
    },
  },
  {
    name: "complete_order",
    description: "Brugeren har selv gennemført bestillingen: flyt varerne i kurven over på lageret og gem beløbet til månedsbudgettet. Kald den kun, når brugeren bekræfter, at der er bestilt.",
    inputSchema: {
      type: "object",
      properties: {
        amount_kr: { ...numT, description: "Hvad bestillingen kostede" },
        all_items: { ...bool, description: "true = alle varer på listen er købt, ikke kun dem markeret i kurven" },
      },
    },
  },
  {
    name: "save_recipe",
    description: "Gem en opskrift, så den kan ses i web-appen under Gemte. Opskriften allergitjekkes og afvises, hvis den rammer familiens allergier.",
    inputSchema: {
      type: "object",
      properties: {
        title: str, description: str, time_min: numT, servings: numT,
        ingredients: {
          type: "array",
          items: { type: "object", properties: { name: str, amount: str, category: { type: "string", enum: L.CATEGORIES } }, required: ["name", "amount"] },
        },
        steps: { type: "array", items: str },
        tip: str,
        favorit: { ...bool, description: "true = gem som favorit" },
      },
      required: ["title", "ingredients", "steps"],
    },
  },
  {
    name: "update_mealplan",
    description: "Tilføj, flyt eller fjern et måltid på ugeplanen. Er titlen en gemt opskrift, kobles den til opskriften; ellers gemmes den som fritekst (fx 'Pizza'). Retten allergitjekkes mod dem, der spiser med, og svaret har allergi_advarsel og undgaa_advarsel. Get_household viser planen under \"ugeplan\".",
    inputSchema: {
      type: "object",
      properties: {
        date: { ...str, description: "Dato ÅÅÅÅ-MM-DD for måltidet (ved flyt: hvor det står nu)" },
        meal: { type: "string", enum: P.MEALS, description: "Standard: Aftensmad" },
        title: { ...str, description: "Tilføj: rettens navn – helst titlen på en gemt opskrift" },
        move_to_date: { ...str, description: "Flyt: ny dato ÅÅÅÅ-MM-DD" },
        move_to_meal: { type: "string", enum: P.MEALS, description: "Flyt: nyt måltid (standard: det samme)" },
        remove: { ...bool, description: "true fjerner måltidet fra planen" },
        eaters: { type: "array", items: str, description: "Navne på dem, der spiser med. Udelad for hele familien." },
      },
      required: ["date"],
    },
  },
  {
    name: "update_favorites",
    description: "Tilføj eller fjern gemte opskrifter som favoritter, fundet på navn. Get_household viser dem under \"favoritter\".",
    inputSchema: {
      type: "object",
      properties: {
        add: { type: "array", items: str, description: "Titler på gemte opskrifter, der skal være favoritter" },
        remove: { type: "array", items: str, description: "Titler på opskrifter, der ikke længere skal være favoritter" },
      },
    },
  },
  {
    name: "set_prices",
    description: "Gem hvad varer koster, fx fra Bilka ToGo eller en kvittering. Bruges til at vise opskrifternes pris og et skøn over indkøbslisten.",
    inputSchema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { ...str, description: "Varenavn som på lageret, fx 'Havremælk'" },
              price_kr: numT,
              amount: { ...str, description: "Pakkens størrelse, fx '1 l' eller '500 g'" },
            },
            required: ["name", "price_kr"],
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "update_rules",
    description: "Ret husstandens regler: tilføj eller ret poster på undgå-listen (ingredienser og tilsætningsstoffer, husstanden vil undgå, fx E250 – ikke allergier), fjern poster, eller sæt de øvrige regler i fritekst.",
    inputSchema: {
      type: "object",
      properties: {
        add: {
          type: "array",
          description: "Poster at tilføje. Findes navnet allerede, erstattes dens aliaser.",
          items: {
            type: "object",
            properties: {
              name: { ...str, description: "Fx 'E250' eller 'Palmeolie'" },
              aliases: { type: "array", items: str, description: "Andre navne, der skal fanges, fx 'natriumnitrit', 'nitrit'" },
            },
            required: ["name"],
          },
        },
        remove: { type: "array", items: str, description: "Navne på poster, der skal fjernes" },
        oevrige_regler: { ...str, description: "Erstatter husstandens øvrige regler i fritekst. Tom tekst fjerner dem." },
      },
    },
  },
];

const list = (v: unknown): Any[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

function household(state: State): Any {
  const profile = L.familyProfile(state);
  const budget = Number(state.settings.budget_month) || 0;
  return {
    i_dag: L.today(),
    familie: state.family.map((m: Any) => ({
      navn: m.name,
      alder: L.ageOf(m),
      allergier: (m.allergies ?? []).map(L.allergenLabel),
      andre_allergier: m.other_allergies || null,
      kan_ikke_lide: m.dislikes || null,
      taaler_alligevel: m.tolerates || null,
    })),
    regler: {
      spor_af: state.settings.traces_ok ? "Varer mærket 'kan indeholde spor af' er i orden." : "Undgå også varer mærket 'kan indeholde spor af'.",
      varevalg: state.settings.shop_prefs || null,
      personer: state.settings.persons,
      undgaa: state.settings.undgaa,
      oevrige_regler: state.settings.oevrige_regler || null,
    },
    lager: [...state.inventory]
      .sort((a: Any, b: Any) => (L.daysLeft(a) ?? 9999) - (L.daysLeft(b) ?? 9999))
      .map((i: Any) => ({
        id: i.id, vare: i.name, maengde: L.fmtQty(i.qty, i.unit), placering: i.location, kategori: i.category,
        udloeber: i.expires, dage_tilbage: L.daysLeft(i), minimum: i.min_qty ? L.fmtQty(i.min_qty, i.unit) : null,
        allergi_advarsel: L.checkText(i.name, profile),
        undgaa_advarsel: L.avoidHits(i.name, state.settings.undgaa),
      })),
    indkoebsliste: state.shopping.map((e: Any) => ({
      id: e.id, vare: e.name, maengde: e.amount || null, grund: e.reason || null, i_kurv: e.in_cart,
      allergi_advarsel: L.checkText(e.name, profile),
      undgaa_advarsel: L.avoidHits(e.name, state.settings.undgaa),
    })),
    budget: budget ? { maaned_kr: budget, brugt_kr: L.monthSpent(state) } : null,
    gemte_opskrifter: state.saved_recipes.map((r: Any) => r.title),
    kan_laves_nu: state.saved_recipes
      .filter((r: Any) => P.canMakeNow(r, state.inventory))
      .map((r: Any) => r.title),
    ugeplan: P.weekDays().map((date) => ({
      dato: date,
      maaltider: state.plan.filter((x: Any) => x.date === date).map((x: Any) => ({ maaltid: x.meal, ret: x.title })),
    })),
    favoritter: state.saved_recipes.filter((r: Any) => r.favorite).map((r: Any) => r.title),
  };
}

type Result = { out: Any; save?: boolean; error?: boolean };

/** Undgå-listens træf for hver tekst, der rammer en post. Altid en advarsel – aldrig en afvisning. */
function avoidWarnings(state: State, texts: string[], key: "tekst" | "vare"): Any[] {
  return texts
    .map((t) => ({ [key]: t, rammer: L.avoidHits(t, state.settings.undgaa) }))
    .filter((r) => r.rammer.length);
}

/** Gemt opskrift med titlen (uden forskel på store og små bogstaver). loose = også en titel, der indeholder teksten. */
function findSaved(state: State, title: string, loose = false): Any | null {
  const t = P.normName(title);
  if (!t) return null;
  return state.saved_recipes.find((r: Any) => P.normName(r.title) === t) ??
    (loose ? state.saved_recipes.find((r: Any) => P.normName(r.title).includes(t)) : null) ?? null;
}

/** Måltidets navn som i planen ("aftensmad" → "Aftensmad"). Tom = Aftensmad, ukendt = null. */
function mealName(v: unknown): string | null {
  const m = String(v ?? "").trim().toLowerCase();
  return m ? P.MEALS.find((x) => x.toLowerCase() === m) ?? null : "Aftensmad";
}

/** Allergi- og undgå-tjek af en ret på planen: den gemte opskrift, eller bare titlen, hvis den er fritekst. */
function mealWarnings(state: State, entry: Any, eaters: string[] | null): Any {
  const profile = L.familyProfile(state, eaters);
  const recipe = entry.recipe_id ? state.saved_recipes.find((r: Any) => r.id === entry.recipe_id) : null;
  const texts = recipe ? [recipe.title, ...(recipe.ingredients ?? []).map((i: Any) => String(i.name ?? ""))] : [entry.title];
  return {
    tjekket_for: profile.names,
    allergi_advarsel: recipe ? L.checkRecipe(recipe, profile) : L.checkText(entry.title, profile),
    undgaa_advarsel: avoidWarnings(state, texts, "tekst"),
    mangler: recipe ? P.missingFor(recipe, state.inventory) : null,
  };
}

function updateMealplan(state: State, args: Any): Result {
  const date = String(args.date ?? "").trim();
  const meal = mealName(args.meal);
  if (!meal) return { error: true, out: `Ukendt måltid "${args.meal}". Vælg mellem: ${P.MEALS.join(", ")}.` };
  const eaters = Array.isArray(args.eaters) && args.eaters.length ? args.eaters.map(String) : null;
  if (eaters && L.familyProfile(state, eaters).names.length !== eaters.length) {
    return { error: true, out: `Kender ikke alle navne. Familien er: ${state.family.map((m: Any) => m.name).join(", ") || "(ingen oprettet)"}` };
  }
  const at = (d: string, m: string) => state.plan.find((x: Any) => x.date === d && x.meal === m) ?? null;
  const day = (d: string) => state.plan.filter((x: Any) => x.date === d).map((x: Any) => ({ maaltid: x.meal, ret: x.title }));

  if (args.remove) {
    const entry = at(date, meal);
    if (!entry) return { error: true, out: `Der står ikke noget til ${meal.toLowerCase()} ${date}.` };
    state.plan = state.plan.filter((x: Any) => x !== entry);
    return { save: true, out: { fjernet: entry.title, dato: date, maaltid: meal, dagen_nu: day(date) } };
  }

  if (args.move_to_date !== undefined || args.move_to_meal !== undefined) {
    const entry = at(date, meal);
    if (!entry) return { error: true, out: `Der står ikke noget til ${meal.toLowerCase()} ${date}, som kan flyttes.` };
    const toDate = String(args.move_to_date ?? date).trim();
    const toMeal = args.move_to_meal === undefined ? meal : mealName(args.move_to_meal);
    if (!toMeal) return { error: true, out: `Ukendt måltid "${args.move_to_meal}". Vælg mellem: ${P.MEALS.join(", ")}.` };
    if (toDate === date && toMeal === meal) return { error: true, out: "Måltidet står allerede der." };
    const replaced = at(toDate, toMeal);
    state.plan = state.plan.filter((x: Any) => x !== entry);
    try {
      const moved = P.planSet(state, { date: toDate, meal: toMeal, recipe_id: entry.recipe_id, title: entry.title });
      return {
        save: true,
        out: { flyttet: moved.title, fra: { dato: date, maaltid: meal }, til: { dato: moved.date, maaltid: moved.meal },
          erstattede: replaced?.title ?? null, ...mealWarnings(state, moved, eaters) },
      };
    } catch (err) {
      return { error: true, out: (err as Error).message };
    }
  }

  const title = String(args.title ?? "").trim();
  if (!title) return { error: true, out: "Skriv rettens navn i title, eller brug remove eller move_to_date." };
  const recipe = findSaved(state, title);
  const replaced = at(date, meal);
  try {
    const entry = P.planSet(state, { date, meal, recipe_id: recipe?.id, title });
    return {
      save: true,
      out: { planlagt: entry.title, dato: entry.date, maaltid: entry.meal, gemt_opskrift: !!recipe,
        erstattede: replaced && replaced.title !== entry.title ? replaced.title : null, ...mealWarnings(state, entry, eaters) },
    };
  } catch (err) {
    return { error: true, out: (err as Error).message };
  }
}

export function callTool(state: State, name: string, args: Any): Result {
  args = args && typeof args === "object" ? args : {};
  switch (name) {
    case "get_household": {
      const before = JSON.stringify(state.shopping);
      L.syncStaples(state);
      return { out: household(state), save: JSON.stringify(state.shopping) !== before };
    }
    case "check_allergens": {
      const eaters = Array.isArray(args.eaters) ? args.eaters.map(String) : null;
      const profile = L.familyProfile(state, eaters);
      if (eaters && eaters.length && profile.names.length !== eaters.length) {
        return { error: true, out: `Kender ikke alle navne. Familien er: ${state.family.map((m: Any) => m.name).join(", ") || "(ingen oprettet)"}` };
      }
      const texts: string[] = Array.isArray(args.texts) ? args.texts.map(String) : [];
      const warnings = texts.map((t) => ({ tekst: t, advarsler: L.checkText(t, profile) })).filter((r) => r.advarsler.length);
      return {
        out: {
          tjekket_for: profile.names, antal_tjekket: texts.length, advarsler: warnings,
          ok: warnings.length === 0,
          undgaa_advarsel: avoidWarnings(state, texts, "tekst"),
          note: state.family.length
            ? "Ordbaseret tjek – kan overse skjulte allergener. Brugeren skal læse varedeklarationen."
            : "Der er ikke oprettet familiemedlemmer, så intet er tjekket. Bed brugeren oprette allergier i web-appen.",
        },
      };
    }
    case "add_to_inventory": {
      const added = list(args.items).map((raw) => L.addItem(state, raw)).filter(Boolean);
      L.syncStaples(state);
      return {
        save: added.length > 0,
        out: {
          lagt_paa_lager: added.map((i: Any) => `${i.name}: ${L.fmtQty(i.qty, i.unit)}`),
          undgaa_advarsel: avoidWarnings(state, added.map((i: Any) => i.name), "vare"),
        },
      };
    }
    case "update_inventory": {
      const done: string[] = [], missing: string[] = [];
      for (const ch of list(args.changes)) {
        // Navnet matches på kerneordet, så "Nakkekoteletter" finder "Marinerede nakkekotelet-strimler".
        const item = ch.id ? state.inventory.find((i: Any) => i.id === ch.id) ?? null : P.matchItem(String(ch.name ?? ""), state.inventory);
        if (!item) { missing.push(String(ch.name ?? ch.id ?? "?")); continue; }
        if (ch.remove) {
          state.inventory = state.inventory.filter((i: Any) => i !== item);
          done.push(`${item.name}: fjernet`);
          continue;
        }
        const toOwn = (q: unknown) => {
          const n = Number(q);
          if (!Number.isFinite(n) || n < 0) return null;
          return ch.unit ? L.convert(n, ch.unit, item.unit) : n;
        };
        if (ch.expires !== undefined) item.expires = /^\d{4}-\d{2}-\d{2}$/.test(String(ch.expires)) ? ch.expires : null;
        if (ch.min_qty !== undefined) item.min_qty = Number(ch.min_qty) > 0 ? Number(ch.min_qty) : null;
        if (ch.set_qty !== undefined) {
          const q = toOwn(ch.set_qty);
          if (q === null) { missing.push(`${item.name} (enheden ${ch.unit} kan ikke omregnes til ${item.unit})`); continue; }
          item.qty = Math.round(q * 1000) / 1000;
        }
        if (ch.used_qty !== undefined) {
          const q = toOwn(ch.used_qty);
          if (q === null) { missing.push(`${item.name} (enheden ${ch.unit} kan ikke omregnes til ${item.unit})`); continue; }
          L.deduct(state, item.id, q);
        }
        const still = state.inventory.includes(item);
        done.push(`${item.name}: ${still ? L.fmtQty(item.qty, item.unit) + " tilbage" : "brugt op"}`);
      }
      if (args.cooked && done.length) state.log = [{ date: L.today(), title: String(args.cooked) }, ...state.log].slice(0, 50);
      L.syncStaples(state);
      return { save: done.length > 0, out: { opdateret: done, ikke_fundet: missing } };
    }
    case "add_to_shopping_list": {
      const profile = L.familyProfile(state);
      const added: string[] = [], warnings: Any[] = [];
      for (const it of list(args.items)) {
        if (!String(it.name ?? "").trim()) continue;
        L.addShopping(state, it.name, String(it.amount ?? ""), String(it.reason ?? ""), it.category, "claude");
        added.push(String(it.name));
        const hits = L.checkText(String(it.name), profile);
        if (hits.length) warnings.push({ vare: it.name, advarsler: hits });
      }
      return {
        save: added.length > 0,
        out: { lagt_paa_listen: added, allergi_advarsler: warnings, undgaa_advarsel: avoidWarnings(state, added, "vare") },
      };
    }
    case "update_shopping_list": {
      const done: string[] = [], missing: string[] = [];
      for (const ch of list(args.changes)) {
        const name = String(ch.name ?? "").trim().toLowerCase();
        const entry = state.shopping.find((e: Any) => (ch.id && e.id === ch.id) || (name && e.name.toLowerCase() === name)) ??
          state.shopping.find((e: Any) => name && e.name.toLowerCase().includes(name));
        if (!entry) { missing.push(String(ch.name ?? ch.id ?? "?")); continue; }
        if (ch.remove) {
          state.shopping = state.shopping.filter((e: Any) => e !== entry);
          if (entry.source === "auto") {
            // Ellers ville den faste vare straks komme tilbage på listen.
            for (const i of state.inventory) if (i.name.toLowerCase() === entry.name.toLowerCase()) i.min_qty = null;
          }
          done.push(`${entry.name}: fjernet`);
        } else if (typeof ch.in_cart === "boolean") {
          entry.in_cart = ch.in_cart;
          done.push(`${entry.name}: ${ch.in_cart ? "i kurv" : "ikke i kurv"}`);
        }
      }
      return { save: done.length > 0, out: { opdateret: done, ikke_fundet: missing } };
    }
    case "complete_order": {
      if (args.all_items) for (const e of state.shopping) e.in_cart = true;
      const names = L.receivePurchased(state);
      if (!names.length) return { error: true, out: "Ingen varer er markeret som lagt i kurven. Markér dem med update_shopping_list, eller brug all_items." };
      const amount = Number(args.amount_kr);
      L.recordOrder(state, Number.isFinite(amount) ? amount : null);
      L.syncStaples(state);
      return { save: true, out: { lagt_paa_lager: names, brugt_denne_maaned_kr: L.monthSpent(state) } };
    }
    case "save_recipe": {
      const recipe = {
        id: L.newId(),
        title: String(args.title ?? "").trim(),
        description: String(args.description ?? ""),
        time_min: Number(args.time_min) || null,
        servings: Number(args.servings) || state.settings.persons,
        ingredients: list(args.ingredients).map((i) => ({
          name: String(i.name ?? ""), amount: String(i.amount ?? ""),
          category: L.CATEGORIES.includes(i.category) ? i.category : "Andet", inventory_id: null, use_qty: null,
        })),
        steps: Array.isArray(args.steps) ? args.steps.map(String) : [],
        allergens: [] as string[],
        tip: String(args.tip ?? ""),
        favorite: false,
      };
      if (!recipe.title || !recipe.ingredients.length) return { error: true, out: "Opskriften mangler titel eller ingredienser." };
      const hits = L.checkRecipe(recipe, L.familyProfile(state));
      const avoid = avoidWarnings(state, [recipe.title, ...recipe.ingredients.map((i) => i.name)], "tekst");
      if (hits.length) {
        return { error: true, out: { afvist: "Opskriften rammer familiens allergier og er ikke gemt.", advarsler: hits, undgaa_advarsel: avoid } };
      }
      recipe.allergens = [...new Set(recipe.ingredients.flatMap((i) => L.allergensIn(i.name)))];
      // En opskrift, der gemmes igen, beholder sin favoritmarkering, medmindre andet angives.
      const old = state.saved_recipes.find((r: Any) => r.title === recipe.title);
      recipe.favorite = typeof args.favorit === "boolean" ? args.favorit : !!old?.favorite;
      state.saved_recipes = [...state.saved_recipes.filter((r: Any) => r.title !== recipe.title), recipe];
      // Undgå-listen afviser aldrig en opskrift – den giver kun en advarsel.
      return { save: true, out: { gemt: recipe.title, favorit: recipe.favorite, undgaa_advarsel: avoid } };
    }
    case "update_mealplan":
      return updateMealplan(state, args);
    case "update_favorites": {
      const added: string[] = [], removed: string[] = [], missing: string[] = [];
      for (const [titles, fav, done] of [[args.add, true, added], [args.remove, false, removed]] as const) {
        for (const t of Array.isArray(titles) ? titles : []) {
          const r = findSaved(state, String(t), true);
          if (!r) { missing.push(String(t)); continue; }
          r.favorite = fav;
          done.push(r.title);
        }
      }
      if (!added.length && !removed.length && !missing.length) return { error: true, out: "Angiv opskrifter i add eller remove." };
      return {
        save: added.length > 0 || removed.length > 0,
        out: {
          tilfoejet: added, fjernet: removed, ikke_fundet: missing,
          favoritter: state.saved_recipes.filter((x: Any) => x.favorite).map((x: Any) => x.title),
          ...(missing.length ? { gemte_opskrifter: state.saved_recipes.map((x: Any) => x.title) } : {}),
        },
      };
    }
    // Ældre navne fra før update_mealplan og update_favorites. Vises ikke længere, men virker stadig.
    case "set_recipe_favorite": {
      const title = String(args.title ?? "").trim().toLowerCase();
      const r = state.saved_recipes.find((x: Any) => x.title.toLowerCase() === title) ??
        state.saved_recipes.find((x: Any) => title && x.title.toLowerCase().includes(title));
      if (!r) {
        return { error: true, out: `Ingen gemt opskrift hedder "${args.title ?? ""}". Gem den først med save_recipe. Gemte: ${state.saved_recipes.map((x: Any) => x.title).join(", ") || "(ingen)"}` };
      }
      r.favorite = args.favorit !== false;
      return { save: true, out: { opskrift: r.title, favorit: r.favorite, favoritter: state.saved_recipes.filter((x: Any) => x.favorite).map((x: Any) => x.title) } };
    }
    case "plan_meal": {
      const date = String(args.date ?? "");
      const meal = P.MEALS.includes(args.meal) ? args.meal : "Aftensmad";
      if (args.remove) {
        const before = state.plan.length;
        state.plan = state.plan.filter((x: Any) => !(x.date === date && x.meal === meal));
        return { save: state.plan.length < before, out: { fjernet: state.plan.length < before, dato: date, maaltid: meal } };
      }
      const title = String(args.title ?? "").trim().toLowerCase();
      const recipe = state.saved_recipes.find((r: Any) => r.title.toLowerCase() === title);
      try {
        const entry = P.planSet(state, { date, meal, recipe_id: recipe?.id, title: args.title });
        const missing = recipe ? P.relinkRecipe(recipe, state.inventory).ingredients.filter((i: Any) => !i.in_stock).map((i: Any) => i.name) : null;
        return { save: true, out: { planlagt: entry.title, dato: entry.date, maaltid: entry.meal, gemt_opskrift: !!recipe, mangler: missing } };
      } catch (err) {
        return { error: true, out: (err as Error).message };
      }
    }
    case "set_prices": {
      const saved: string[] = [], skipped: string[] = [];
      for (const it of list(args.items)) {
        (P.setPrice(state, it.name, it.price_kr, it.amount) ? saved : skipped).push(String(it.name ?? "?"));
      }
      return { save: saved.length > 0, out: { gemt: saved, sprunget_over: skipped } };
    }
    case "update_rules": {
      const added: string[] = [], removed: string[] = [], missing: string[] = [];
      try {
        for (const r of list(args.add)) added.push(L.upsertAvoid(state, r).name);
      } catch (err) {
        return { error: true, out: (err as Error).message };
      }
      for (const n of Array.isArray(args.remove) ? args.remove : []) (L.removeAvoid(state, n) ? removed : missing).push(String(n));
      const textChanged = typeof args.oevrige_regler === "string";
      if (textChanged) state.settings.oevrige_regler = String(args.oevrige_regler).trim().slice(0, 1000);
      return {
        save: added.length > 0 || removed.length > 0 || textChanged,
        out: {
          tilfoejet: added, fjernet: removed, ikke_fundet: missing,
          undgaa: state.settings.undgaa, oevrige_regler: state.settings.oevrige_regler || null,
        },
      };
    }
    default:
      return { error: true, out: `Ukendt værktøj: ${name}` };
  }
}

/** Gamle værktøjsnavne, som Claude kan have gemt fra før. De virker stadig, men vises ikke i tools/list. */
const LEGACY = ["plan_meal", "set_recipe_favorite"];

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];

/** Behandl én JSON-RPC-besked. Returnerer null for notifikationer. */
export async function handleRpc(msg: Any, store: Store): Promise<Any | null> {
  const id = msg?.id;
  const reply = (result: Any) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(-32600, "Invalid Request");
  if (id === undefined) return null; // notifikation

  switch (msg.method) {
    case "initialize": {
      const wanted = msg.params?.protocolVersion;
      return reply({
        protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: "mymatti", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = msg.params?.name;
      if (!TOOLS.some((t) => t.name === name) && !LEGACY.includes(name)) return fail(-32602, `Unknown tool: ${name}`);
      try {
        const state = L.normalizeState(await store.load());
        const res = callTool(state, name, msg.params?.arguments);
        if (res.save && !res.error) await store.save(state);
        const text = typeof res.out === "string" ? res.out : JSON.stringify(res.out, null, 1);
        return reply({ content: [{ type: "text", text }], isError: !!res.error });
      } catch (err) {
        console.error("tool failed", name, err);
        return reply({ content: [{ type: "text", text: "Der opstod en fejl i Mymatti. Prøv igen." }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}
