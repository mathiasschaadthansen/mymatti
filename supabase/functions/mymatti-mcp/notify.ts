// Hvilke push-beskeder en husstand skal have lige nu: "Brug snart" én gang om dagen og nye tilbagekaldelser.
// Ren funktion: den sender intet, men sætter husstandens markører (push.soon_sent og push.recalls_seen).
import * as L from "./logic.ts";
import type { Any, State } from "./logic.ts";
import { relinkRecipe } from "./planning.ts";
import { relevant } from "./recalls.ts";

export type PushMessage = { title: string; body: string; tag: string; url: string };

/** "Brug snart" sendes fra dette klokkeslæt (dansk tid). */
export const SOON_HOUR = 15;
/** Tilbagekaldelser sendes kun i dette tidsrum (dansk tid), så ingen bliver vækket om natten. */
export const RECALL_HOURS = [7, 21];
const MAX_RECALL_MESSAGES = 3;
const MAX_SEEN = 200;

/** Dato (YYYY-MM-DD) og time (0–23) i Danmark for et tidspunkt. */
export function copenhagen(now: Date): { date: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Copenhagen", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const list = (names: string[]) => names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} og ${names[names.length - 1]}`;
const when = (d: number) => (d === 0 ? "i dag" : d === 1 ? "i morgen" : "om 2 dage");

/** Kort, stabil nøgle til et link, så hver tilbagekaldelse får sit eget notifikations-tag. */
function shortHash(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Varer med noget tilbage, der udløber i dag eller inden for 2 dage. Den, der udløber først, står først. */
export function soonItems(state: State, date: string): Any[] {
  return state.inventory
    .filter((i: Any) => i.qty > 0 && typeof i.expires === "string" && /^\d{4}-\d{2}-\d{2}$/.test(i.expires))
    .map((i: Any) => ({ item: i, days: daysBetween(date, i.expires) }))
    .filter((x: Any) => x.days >= 0 && x.days <= 2)
    .sort((a: Any, b: Any) => a.days - b.days || String(a.item.name).localeCompare(String(b.item.name), "da"));
}

/** Op til 2 gemte opskrifter, der bruger varerne. Favoritter først, så dem der bruger flest af varerne. */
export function recipesUsing(state: State, ids: Set<string>, max = 2): Any[] {
  const profile = L.familyProfile(state);
  return state.saved_recipes
    .filter((r: Any) => !L.checkRecipe(r, profile).length)
    .map((r: Any) => {
      const linked = relinkRecipe(r, state.inventory);
      const used = new Set(linked.ingredients.filter((i: Any) => i.in_stock && ids.has(i.inventory_id)).map((i: Any) => i.inventory_id));
      return { recipe: r, used: used.size };
    })
    .filter((x: Any) => x.used > 0)
    .sort((a: Any, b: Any) => Number(!!b.recipe.favorite) - Number(!!a.recipe.favorite) || b.used - a.used ||
      String(a.recipe.title).localeCompare(String(b.recipe.title), "da"))
    .slice(0, max)
    .map((x: Any) => x.recipe);
}

function soonMessage(state: State, date: string): PushMessage | null {
  const soon = soonItems(state, date);
  if (!soon.length) return null;
  // Samme vare kan stå flere gange (flere pakker); den nævnes kun én gang.
  const names: string[] = [...new Set<string>(soon.map((x: Any) => String(x.item.name)))];
  const title = `Brug snart: ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` +${names.length - 3}` : ""}`;
  const first = soon[0];
  const more = names.length - 1;
  const lines = [`${first.item.name} udløber ${when(first.days)}.` + (more ? ` ${more} ${more === 1 ? "vare" : "varer"} mere inden for 2 dage.` : "")];
  const recipes = recipesUsing(state, new Set(soon.map((x: Any) => x.item.id)));
  lines.push(recipes.length ? `Forslag: ${list(recipes.map((r: Any) => `«${r.title}»`))}.` : "Find en ret, der bruger dem, i Mymatti.");
  return { title: short(title, 80), body: short(lines.join(" "), 200), tag: "brug-snart", url: "/" };
}

function recallMessages(state: State, feed: Any[], hour: number): PushMessage[] {
  if (!feed.length || hour < RECALL_HOURS[0] || hour >= RECALL_HOURS[1]) return [];
  const seen = new Set<string>(state.push.recalls_seen);
  const fresh = relevant(feed, state, L.familyProfile(state)).filter((r: Any) => r.link && !seen.has(r.link));
  if (!state.push.recalls_seen.length) {
    // Første kørsel: de tilbagekaldelser, der allerede findes, kan ses i appen. Kun nye giver en notifikation.
    state.push.recalls_seen = ["start", ...fresh.map((r: Any) => r.link)].slice(-MAX_SEEN);
    return [];
  }
  if (!fresh.length) return [];
  state.push.recalls_seen = [...state.push.recalls_seen, ...fresh.map((r: Any) => r.link)].slice(-MAX_SEEN);
  const out: PushMessage[] = fresh.slice(0, MAX_RECALL_MESSAGES).map((r: Any) => {
    const why = [];
    if (r.items?.length) why.push(`Kan passe på jeres ${list(r.items)}.`);
    if (r.allergens?.length) why.push(`Udeklareret allergen: ${r.allergens.join(", ")}.`);
    why.push("Tjek emballagen.");
    return { title: short(`Tilbagekaldt: ${r.title}`, 100), body: short(why.join(" "), 200), tag: `tilbagekald-${shortHash(r.link)}`, url: r.link };
  });
  if (fresh.length > MAX_RECALL_MESSAGES) {
    const rest = fresh.length - MAX_RECALL_MESSAGES;
    out.push({
      title: `${rest} ${rest === 1 ? "tilbagekaldelse" : "tilbagekaldelser"} mere`,
      body: "Flere tilbagekaldte varer kan passe på jeres lager eller allergier. Se listen i Mymatti.",
      tag: "tilbagekald-flere", url: "/",
    });
  }
  return out;
}

/**
 * Beskeder til én husstand på tidspunktet now. recallsFeed er Fødevarestyrelsens feed (fra fetchRecalls).
 * Markørerne sættes med det samme, så samme besked ikke sendes to gange.
 */
export function buildNotifications(state: State, recallsFeed: Any[], now: Date = new Date()): PushMessage[] {
  const { date, hour } = copenhagen(now);
  const out: PushMessage[] = [];
  if (hour >= SOON_HOUR && state.push.soon_sent !== date) {
    const msg = soonMessage(state, date);
    if (msg) {
      out.push(msg);
      state.push.soon_sent = date;
    }
  }
  out.push(...recallMessages(state, recallsFeed ?? [], hour));
  return out;
}

/** Det, en kørsel har ændret i push-delen. Bruges til at lægge ændringerne oven på nyere data ved samtidige gem. */
export type PushChanges = { soon_sent?: string; seen: string[]; gone: string[] };

export function pushChanges(before: Any, after: Any, gone: string[]): PushChanges {
  const old = new Set<string>(before.recalls_seen ?? []);
  return {
    soon_sent: after.soon_sent !== before.soon_sent ? after.soon_sent : undefined,
    seen: (after.recalls_seen ?? []).filter((l: string) => !old.has(l)),
    gone,
  };
}

export const hasChanges = (c: PushChanges) => !!c.soon_sent || c.seen.length > 0 || c.gone.length > 0;

/** Læg ændringerne ind i (en frisk udgave af) husstandens data. */
export function applyPushChanges(state: State, c: PushChanges): State {
  if (c.soon_sent && (!state.push.soon_sent || state.push.soon_sent < c.soon_sent)) state.push.soon_sent = c.soon_sent;
  if (c.seen.length) {
    const have = new Set<string>(state.push.recalls_seen);
    state.push.recalls_seen = [...state.push.recalls_seen, ...c.seen.filter((l) => !have.has(l))].slice(-MAX_SEEN);
  }
  if (c.gone.length) state.push.subs = state.push.subs.filter((s: Any) => !c.gone.includes(s.endpoint));
  return state;
}
