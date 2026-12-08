// Mymatti web-app. Al logik (lager, allergitjek, indkøb) ligger på serveren; her vises og sendes der kun.
const API = ["localhost", "127.0.0.1"].includes(location.hostname)
  ? "/api"
  : "https://dmwgqmdvvuognflntjdb.supabase.co/functions/v1/mymatti-mcp/api";
const MCP_BASE = "https://dmwgqmdvvuognflntjdb.supabase.co/functions/v1/mymatti-mcp/";
const DISCLAIMER = "Allergitjekket er en hjælp, ikke en garanti. Læs altid varedeklarationen på de konkrete produkter.";
const THEMES = [["skov", "Skov"], ["hav", "Hav"], ["baer", "Bær"], ["sol", "Sol"], ["grafit", "Grafit"], ["nat", "Nat"]];
const THEME_COLORS = { skov: "#1F6F4A", hav: "#1D5FA8", baer: "#9B2C55", sol: "#A85F0A", grafit: "#2F3A44", nat: "#121815" };
const TABS = [["overblik", "🏠", "Overblik"], ["lager", "🥕", "Lager"], ["opskrifter", "🍳", "Opskrifter"], ["indkob", "🛒", "Indkøb"], ["familie", "👨‍👩‍👧", "Familie"]];
const STEP = { g: 100, ml: 100, kg: 0.5, l: 0.5 };

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* privat vindue */ } },
};

const S = {
  code: store.get("mymatti-code"), view: null, tab: "overblik", busy: false,
  where: "Alle", pending: null, pendingNote: "", recalls: null, cooking: null, recipeTab: "forslag", newCode: null,
  shopSearch: "", allergyCard: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (qty, unit = "") => `${Number(qty).toFixed(2).replace(/\.?0+$/, "").replace(".", ",")} ${unit}`.trim();
const kr = (n) => Math.round(n).toLocaleString("da-DK");
const dayLabel = (date, today) => {
  const d = new Date(`${date}T12:00:00`);
  const diff = Math.round((Date.parse(date) - Date.parse(today)) / 86400000);
  const name = d.toLocaleDateString("da-DK", { weekday: "long" });
  const short = d.toLocaleDateString("da-DK", { day: "numeric", month: "numeric" });
  return `${diff === 0 ? "I dag" : diff === 1 ? "I morgen" : name.charAt(0).toUpperCase() + name.slice(1)} <span class="muted">${short}</span>`;
};
const costText = (c) => (c && c.known ? `≈ ${kr(c.total)} kr.${c.known < c.count ? ` <span class="muted">(pris kendt for ${c.known} af ${c.count})</span>` : ""}` : "");
const opts = (values, selected) => values.map((v) => `<option${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");

function setTheme(name) {
  const theme = THEMES.some(([key]) => key === name) ? name : "skov";
  document.documentElement.dataset.theme = theme;
  $('meta[name="theme-color"]').content = THEME_COLORS[theme];
  store.set("mymatti-theme", theme);
}

let toastTimer;
function toast(message, error = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = error ? "error" : "";
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, error ? 6000 : 2600);
}

/** Send en handling til serveren. Returnerer svaret, eller null hvis den fejlede (fejlen er vist). */
async function api(action, payload = {}, { quiet = false } = {}) {
  if (!quiet) { S.busy = true; $("#app").classList.add("busy"); }
  try {
    const resp = await fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(S.code ? { "x-mymatti-code": S.code } : {}) },
      body: JSON.stringify({ action, payload }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) { logout(); toast("Husstandskoden er ikke gyldig.", true); return null; }
    if (!resp.ok) { toast(data.error || "Der opstod en fejl. Prøv igen.", true); return null; }
    if (data.view) S.view = data.view;
    return data;
  } catch {
    toast("Ingen forbindelse. Tjek nettet, og prøv igen.", true);
    return null;
  } finally {
    if (!quiet) { S.busy = false; $("#app").classList.remove("busy"); }
  }
}

function logout() {
  store.set("mymatti-code", null);
  Object.assign(S, { code: null, view: null, tab: "overblik", pending: null, recalls: null });
  render();
}

// ------------------------------------------------------------------ skærme
function freshness(item) {
  const d = item.days_left;
  if (d === null || d === undefined) return "";
  const days = (n) => `${n} ${n === 1 ? "dag" : "dage"}`;
  if (d < 0) return `<span class="dot late"></span>udløbet for ${days(-d)} siden`;
  if (d === 0) return `<span class="dot soon"></span>udløber i dag`;
  return `<span class="dot${d <= 3 ? " soon" : ""}"></span>${days(d)} tilbage`;
}

function viewLogin() {
  if (S.newCode) {
    return `<h1>Jeres husstand er oprettet</h1>
      <div class="card warn"><p><b>Gem husstandskoden nu.</b> Den er jeres eneste nøgle til dataene og kan ikke genskabes, hvis den bliver væk.</p>
      <pre id="newcode">${esc(S.newCode)}</pre>
      <button data-act="copy" data-target="newcode">Kopiér koden</button></div>
      <p class="muted">Del koden med din partner, så I bruger samme lager. Den står også under Familie, så længe I er logget ind.</p>
      <button class="primary" data-act="enter-new">Jeg har gemt koden – fortsæt</button>`;
  }
  return `<h1>Mymatti</h1>
    <p class="muted">Familiens madlager, opskrifter og indkøb – med styr på allergierne.</p>
    <form class="card" data-form="login">
      <label>Husstandskode<input name="code" autocomplete="off" autocapitalize="off" spellcheck="false" required minlength="32" placeholder="Indsæt koden her"></label>
      <button class="primary">Åbn husstanden</button>
    </form>
    <div class="card"><h3>Ny her?</h3><p class="muted">Opret en husstand, og få en kode, som I deler i familien.</p>
      <button data-act="create">Opret ny husstand</button></div>`;
}

function viewOverblik(v) {
  const soon = v.inventory.filter((i) => i.qty > 0 && i.days_left !== null && i.days_left <= 3);
  const low = v.inventory.filter((i) => i.low);
  const stat = (n, label, cls = "") => `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  let html = `<h1>Mymatti</h1>
    <div class="stats">${stat(v.inventory.filter((i) => i.qty > 0).length, "På lager")}${stat(soon.length, "Brug snart", soon.length ? "warn" : "")}
    ${stat(low.length, "Mangler", low.length ? "alert" : "")}${stat(v.shopping.length, "Indkøb")}</div>`;
  if (v.budget.month) {
    const over = v.budget.spent > v.budget.month;
    html += `<div class="stack"><p>Madbudget denne måned: <b>${kr(v.budget.spent)}</b> af ${kr(v.budget.month)} kr.${over ? ` <span class="alert-text">(${kr(v.budget.spent - v.budget.month)} kr. over)</span>` : ""}</p>
      <div class="bar${over ? " over" : ""}"><i data-width="${Math.min(v.budget.spent / v.budget.month, 1) * 100}"></i></div></div>`;
  }
  const tonight = v.plan?.[0]?.meals.find((m) => m.meal === "Aftensmad");
  if (tonight) html += `<div class="card"><p class="muted">I aften</p><h3>🍽️ ${esc(tonight.title)}</h3>${tonight.missing ? `<p class="alert-text">Mangler ${tonight.missing} vare(r)</p>` : ""}
    <button data-act="go-plan">Se ugeplanen</button></div>`;
  else if (v.inventory.length) html += `<div class="card tight"><p>Intet planlagt i aften. <button class="quiet" data-act="go-plan">📅 Planlæg ugen</button></p></div>`;
  if (!v.family.length) html += `<div class="card warn"><p>Start med at indtaste familiens allergier, så opskrifter og indkøb tager højde for dem.</p><button data-act="tab" data-tab="familie">Gå til Familie</button></div>`;
  if (!v.inventory.length) html += `<div class="card"><p>Lageret er tomt. Skriv, hvad I har i køleskab, fryser og skabe.</p><button class="primary" data-act="tab" data-tab="lager">Tilføj varer</button></div>`;
  else html += `<button class="primary" data-act="tab" data-tab="opskrifter">Hvad skal vi have i aften?</button>`;

  if (S.recalls?.relevant.length) {
    html += `<h2>⚠️ Tilbagekaldte produkter, der kan vedrøre jer</h2>` + S.recalls.relevant.map((r) => `<div class="card alert">
      <a href="${esc(r.link)}" target="_blank" rel="noopener"><b>${esc(r.title)}</b></a><p>${esc(r.description)}</p>
      <p class="alert-text">${[r.items.length ? "Matcher jeres varer: " + esc(r.items.join(", ")) : "", r.allergens.length ? "Udeklareret allergen: " + esc(r.allergens.join(", ")) : ""].filter(Boolean).join(" · ")}</p></div>`).join("")
      + `<p class="muted">Matchet er lavet på varenavn. Tjek mærke, batch og dato i opslaget.</p>`;
  }
  if (soon.length) {
    html += `<h2>Brug først</h2><ul class="plain">${soon.map((i) => `<li class="card tight"><div class="item-head"><b>${esc(i.name)}</b><span class="qty">${fmt(i.qty, i.unit)}</span></div><p class="muted">${esc(i.location)} · ${freshness(i)}</p></li>`).join("")}</ul>`;
    const ids = new Set(soon.map((i) => i.id));
    const ideas = v.saved_recipes.filter((r) => r.ingredients.some((i) => ids.has(i.inventory_id))).slice(0, 3);
    if (ideas.length) html += `<p>💡 Gemte retter, der bruger dem: ${ideas.map((r) => `<b>${r.favorite ? "❤️ " : ""}${esc(r.title)}</b>`).join(", ")}</p>`;
  }
  if (low.length) html += `<h2>Faste varer, der er ved at slippe op</h2><ul class="plain">${low.map((i) => `<li class="card tight"><div class="item-head"><b>${esc(i.name)}</b><span class="qty">${fmt(i.qty, i.unit)} af ${fmt(i.min_qty, i.unit)}</span></div></li>`).join("")}</ul><p class="muted">De er lagt på indkøbslisten automatisk.</p>`;
  if (v.profile.allergens.length || v.profile.other.length) {
    html += `<h2>Familiens allergier</h2><ul class="plain">${[...v.profile.allergens, ...v.profile.other].map((a) => `<li>${esc(a.label)} – ${esc(a.who.join(", "))}</li>`).join("")}${(v.profile.tolerates ?? []).map((t) => `<li class="muted">${esc(t.who)} tåler alligevel: ${esc(t.terms.join(", "))}</li>`).join("")}</ul><p class="muted">${DISCLAIMER}</p>`;
  }
  if (S.recalls && !S.recalls.error) {
    html += `<details class="card"><summary>Seneste tilbagekald fra Fødevarestyrelsen (${S.recalls.total})</summary><ul class="plain">${S.recalls.latest.map((r) => `<li><a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)}</a> <span class="muted">${esc(r.published ?? "")}</span></li>`).join("")}</ul>
      <a href="${esc(S.recalls.page)}" target="_blank" rel="noopener">Se alle tilbagekald</a></details>`;
  }
  return html;
}

function itemFields(i, v, prefix = "") {
  return `<label>Vare<input name="${prefix}name" value="${esc(i.name)}" required maxlength="80"></label>
    <div class="row"><label class="grow">Mængde<input name="${prefix}qty" type="number" inputmode="decimal" min="0" step="any" value="${i.qty}"></label>
    <label class="grow">Enhed<select name="${prefix}unit">${opts(v.units, i.unit)}</select></label></div>
    <div class="row"><label class="grow">Placering<select name="${prefix}location">${opts(v.locations, i.location)}</select></label>
    <label class="grow">Kategori<select name="${prefix}category">${opts(v.categories, i.category)}</select></label></div>
    <div class="row"><label class="grow">Udløber (valgfri)<input name="${prefix}expires" type="date" value="${esc(i.expires ?? "")}"></label>
    <label class="grow">Minimum (fast vare)<input name="${prefix}min_qty" type="number" inputmode="decimal" min="0" step="any" value="${i.min_qty ?? ""}" placeholder="Ikke fast vare"></label></div>`;
}

function viewLager(v) {
  let html = `<h1>Lager</h1>`;
  if (S.pending) {
    html += `<div class="card"><h3>Tjek varerne, før de lægges på lager</h3>
      <p class="muted">Mængde og holdbarhed er et skøn. Sæt den rigtige dato på kød og mejeri – resten kan stå.</p>
      ${S.pendingNote ? `<p class="alert-text">${esc(S.pendingNote)}</p>` : ""}
      <form class="stack" data-form="pending">${S.pending.map((i, n) => `<div class="card"><div class="row spread"><b>${esc(i.name)}</b><button type="button" class="quiet danger" data-act="pending-remove" data-n="${n}">Fjern</button></div>
        <div class="row"><label class="grow">Mængde<input name="qty${n}" type="number" inputmode="decimal" min="0" step="any" value="${i.qty}"></label>
        <label class="grow">Enhed<select name="unit${n}">${opts(v.units, i.unit)}</select></label></div>
        <div class="row"><label class="grow">Placering<select name="location${n}">${opts(v.locations, i.location)}</select></label>
        <label class="grow">Udløber<input name="expires${n}" type="date" value="${esc(i.expires ?? "")}"></label></div></div>`).join("")}
      <div class="row"><button class="primary grow">Læg ${S.pending.length} vare(r) på lager</button><button type="button" data-act="pending-cancel">Fortryd</button></div></form></div>`;
    return html;
  }
  html += `<form class="card" data-form="parse"><label>Hvad har I?<textarea name="text" placeholder="Fx: 2 l havremælk, 400 g kyllingebryst, ris, 3 dåser flåede tomater, løg" required></textarea></label>
    <div class="row"><button class="primary grow">Tilføj varer</button>
    <label class="btn">📷 Foto<input type="file" accept="image/*" data-change="photo" hidden></label></div>
    <p class="muted">Skriv frit, indsæt en ordrebekræftelse, eller tag et billede af køleskabet eller bonen${v.ai_available ? "" : " (foto kræver, at AI er sat op)"}.</p></form>
    <button data-act="staple-new">📌 Tilføj fast vare</button>`;
  const flagged = v.inventory.filter((i) => i.warnings.length);
  if (flagged.length) html += `<details class="card warn"><summary>⚠️ ${flagged.length} vare(r) indeholder familiens allergener</summary><ul class="plain">${flagged.map((i) => `<li><b>${esc(i.name)}</b>: ${esc(i.warnings.join("; "))}</li>`).join("")}</ul><p class="muted">De holdes ude af opskrifter til de berørte personer.</p></details>`;
  html += `<div class="chips" role="group" aria-label="Placering">${["Alle", ...v.locations].map((w) => `<button class="chip" data-act="where" data-where="${esc(w)}" aria-pressed="${S.where === w}">${esc(w)}</button>`).join("")}</div>`;
  const shown = v.inventory.filter((i) => S.where === "Alle" || i.location === S.where);
  if (!shown.length) html += `<p class="muted">${v.inventory.length ? `Ingen varer i ${esc(S.where.toLowerCase())}.` : "Ingen varer endnu."}</p>`;
  html += shown.map((i) => {
    const step = STEP[i.unit] ?? 1;
    const details = [esc(i.location), freshness(i), i.min_qty ? `📌 min. ${fmt(i.min_qty, i.unit)}` : "",
      i.avoid?.length ? `<span class="avoid-text">⛔ undgå: ${esc(i.avoid.join(", "))}</span>` : ""].filter(Boolean).join(" · ");
    return `<div class="card${i.low ? " alert" : ""}"><div class="item-head"><b>${esc(i.name)}${i.warnings.length ? " ⚠️" : ""}</b><span class="qty">${fmt(i.qty, i.unit)}</span></div>
      <div class="item-foot"><p class="muted">${details}</p>
      <div class="actions"><button class="square" data-act="adjust" data-id="${i.id}" data-delta="${-step}" aria-label="Brugt ${fmt(step, i.unit)} ${esc(i.name)}">−</button>
      <button class="square" data-act="adjust" data-id="${i.id}" data-delta="${step}" aria-label="Læg ${fmt(step, i.unit)} ${esc(i.name)} til">+</button>
      <button data-act="edit-item" data-id="${i.id}">Ret</button></div></div></div>`;
  }).join("");
  return html;
}

function recipeCard(r, v, saved) {
  const missing = r.ingredients.filter((i) => !i.in_stock);
  let html = `<div class="card" id="r-${r.id}"><h3>${saved && r.favorite ? `<span aria-label="Favorit">❤️</span> ` : ""}${esc(r.title)}</h3>
    <p class="muted">⏱ ${esc(r.time_min ?? "?")} min · 👥 ${esc(r.servings ?? "?")} pers. · ${missing.length ? `🛒 mangler ${missing.length}` : "✅ kan laves nu"}${r.cost?.known ? ` · ${costText(r.cost)}` : ""}</p>`;
  if (r.allergy_hits?.length) html += `<div class="card alert"><b>Indeholder allergener for familien</b><ul class="plain">${r.allergy_hits.map((h) => `<li class="alert-text">${esc(h)}</li>`).join("")}</ul></div>`;
  if (r.avoid_hits?.length) html += `<div class="card warn"><b>Står på jeres undgå-liste</b><ul class="plain">${r.avoid_hits.map((h) => `<li>${esc(h)}</li>`).join("")}</ul><p class="muted">Ikke en allergi – tjek varedeklarationen, eller vælg et alternativ.</p></div>`;
  else if (r.eaters?.length) html += `<p class="muted">Allergitjekket for: ${esc(r.eaters.join(", "))}</p>`;
  html += `<p>${esc(r.description ?? "")}</p><details><summary>Ingredienser og fremgangsmåde</summary><div class="stack">
    <ul class="plain">${r.ingredients.map((i) => `<li>${i.in_stock ? "✅" : "🛒"} ${esc(i.amount)} ${esc(i.name)}${i.in_stock && i.stock_name && i.stock_name.toLowerCase() !== String(i.name).toLowerCase() ? ` <span class="muted">(har: ${esc(i.stock_name)})</span>` : ""}</li>`).join("")}</ul>
    <ol class="steps">${(r.steps ?? []).map((s) => `<li>${esc(s)}</li>`).join("")}</ol>${r.tip ? `<p class="muted">💡 ${esc(r.tip)}</p>` : ""}</div></details>`;
  if (S.cooking === r.id) {
    const used = r.ingredients.filter((i) => i.in_stock);
    html += `<form class="card" data-form="cooked" data-id="${r.id}"><h3>Hvad brugte I?</h3>${used.length ? "" : `<p class="muted">Opskriften bruger ingen varer, der stadig er på lager.</p>`}
      ${used.map((i) => { const item = v.inventory.find((x) => x.id === i.inventory_id); return `<label>${esc(item.name)} (har ${fmt(item.qty, item.unit)})<input name="${item.id}" type="number" inputmode="decimal" min="0" step="any" value="${i.use_qty ?? 0}"></label>`; }).join("")}
      <div class="row"><button class="primary grow">Træk fra lageret</button><button type="button" data-act="cook-cancel">Fortryd</button></div></form>`;
  } else {
    html += `<div class="row even"><button data-act="recipe-shop" data-id="${r.id}"${missing.length ? "" : " disabled"} aria-label="Læg manglende varer på indkøbslisten">🛒 Mangler</button>
      <button data-act="cook" data-id="${r.id}">✅ Lavet</button>
      <button data-act="plan-recipe" data-id="${r.id}">📅 Planlæg</button>
      ${saved ? `<button data-act="recipe-favorite" data-id="${r.id}" data-on="${r.favorite ? "" : "1"}" aria-pressed="${!!r.favorite}">${r.favorite ? "❤️ Favorit" : "🤍 Favorit"}</button><button class="danger" data-act="recipe-delete" data-id="${r.id}">Fjern</button>` : `<button data-act="recipe-save" data-id="${r.id}"${v.saved_recipes.some((x) => x.title === r.title) ? " disabled" : ""}>⭐ Gem</button>`}</div>`;
  }
  return html + `</div>`;
}

function viewOpskrifter(v) {
  let html = `<h1>Opskrifter</h1><div class="chips"><button class="chip" data-act="recipe-tab" data-rt="forslag" aria-pressed="${S.recipeTab === "forslag"}">Forslag</button>
    <button class="chip" data-act="recipe-tab" data-rt="gemte" aria-pressed="${S.recipeTab === "gemte"}">Gemte (${v.saved_recipes.length})</button>
    <button class="chip" data-act="recipe-tab" data-rt="favoritter" aria-pressed="${S.recipeTab === "favoritter"}">❤️ Favoritter (${v.saved_recipes.filter((r) => r.favorite).length})</button>
    <button class="chip" data-act="recipe-tab" data-rt="ugeplan" aria-pressed="${S.recipeTab === "ugeplan"}">📅 Ugeplan</button>
    <button class="chip" data-act="recipe-tab" data-rt="madpakker" aria-pressed="${S.recipeTab === "madpakker"}">🥪 Madpakker</button></div>`;
  if (S.recipeTab === "ugeplan") return html + viewUgeplan(v);
  if (S.recipeTab === "madpakker") return html + viewMadpakker(v);
  if (S.recipeTab === "gemte") {
    return html + (v.saved_recipes.length ? v.saved_recipes.map((r) => recipeCard(r, v, true)).join("") : `<p class="muted">Ingen gemte opskrifter endnu.</p>`);
  }
  if (S.recipeTab === "favoritter") {
    const favs = v.saved_recipes.filter((r) => r.favorite);
    return html + (favs.length ? favs.map((r) => recipeCard(r, v, true)).join("")
      : `<p class="muted">Ingen favoritter endnu. Tryk 🤍 Favorit på en gemt opskrift for at tilføje den.</p>`);
  }
  if (!v.ai_available) html += `<div class="card warn"><p>Opskriftsforslag her i appen kræver, at AI er sat op. Du kan i stedet spørge Claude, hvis Mymatti er tilsluttet der.</p></div>`;
  else if (!v.inventory.some((i) => i.qty > 0)) html += `<div class="card"><p>Lageret er tomt – tilføj varer først.</p></div>`;
  else {
    html += `<form class="card" data-form="generate">
      ${v.family.length ? `<fieldset class="stack"><legend class="muted">Hvem spiser med?</legend>${v.family.map((m) => `<label class="check"><input type="checkbox" name="eater" value="${m.id}" checked>${esc(m.name)}</label>`).join("")}</fieldset>` : ""}
      <div class="row"><label class="grow">Måltid<select name="meal">${opts(["Aftensmad", "Madpakker", "Frokost", "Morgenmad", "Bagværk/dessert"], "Aftensmad")}</select></label>
      <label class="grow">Personer<input name="persons" type="number" min="1" max="20" value="${v.settings.persons}"></label></div>
      <div class="row"><label class="grow">Maks. tid<select name="max_time">${[15, 20, 30, 45, 60, 90].map((t) => `<option value="${t}"${t === 20 ? " selected" : ""}>${t} min</option>`).join("")}</select></label>
      <label class="grow">Antal forslag<select name="count">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}"${n === 3 ? " selected" : ""}>${n}${n === 7 ? " (ugeplan)" : ""}</option>`).join("")}</select></label>
      <label class="grow">Må købe ekstra<select name="max_missing">${[0, 1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}"${n === 2 ? " selected" : ""}>${n} varer</option>`).join("")}</select></label></div>
      <label>Ønsker (valgfrit)<input name="wishes" maxlength="200" placeholder="Fx børnevenligt, brug kyllingen"></label>
      <button class="primary">Find opskrifter</button></form>`;
  }
  const safe = v.suggestions.filter((r) => !r.allergy_hits?.length), blocked = v.suggestions.filter((r) => r.allergy_hits?.length);
  if (safe.length > 1 && safe.some((r) => r.ingredients.some((i) => !i.in_stock))) html += `<button data-act="recipe-shop">🛒 Læg alt, der mangler til de ${safe.length} retter, på indkøbslisten</button>`;
  html += safe.map((r) => recipeCard(r, v, false)).join("");
  if (blocked.length) html += `<details class="card alert"><summary>🚫 ${blocked.length} forslag frasorteret af allergitjekket</summary>${blocked.map((r) => `<p><b>${esc(r.title)}</b></p><ul class="plain">${r.allergy_hits.map((h) => `<li class="alert-text">${esc(h)}</li>`).join("")}</ul>`).join("")}</details>`;
  if (v.suggestions.length) html += `<p class="muted">${DISCLAIMER}</p>`;
  return html;
}

function viewUgeplan(v) {
  let html = `<p class="muted">De næste 7 dage. Tryk "Planlæg" på en opskrift, eller tilføj en ret direkte på dagen.</p>`;
  for (const day of v.plan) {
    html += `<div class="card tight"><div class="item-head"><b>${dayLabel(day.date, v.today)}</b><button class="quiet" data-act="plan-day" data-date="${day.date}">＋ Tilføj</button></div>
      ${day.meals.length ? `<ul class="plain">${day.meals.map((m) => `<li class="item-foot"><span>${m.meal !== "Aftensmad" ? `<span class="muted">${esc(m.meal)}:</span> ` : ""}<b>${esc(m.title)}</b>${m.recipe_id ? (m.missing ? ` <span class="alert-text">· mangler ${m.missing}</span>` : ` <span class="muted">· ✅ kan laves</span>`) : ""}</span>
        <span class="actions">${m.recipe_id ? `<button class="quiet" data-act="plan-open" data-id="${m.recipe_id}">Vis</button>` : ""}<button class="square danger" data-act="plan-remove" data-id="${m.id}" aria-label="Fjern ${esc(m.title)} fra planen">✕</button></span></li>`).join("")}</ul>` : `<p class="muted">Intet planlagt.</p>`}</div>`;
  }
  const missing = v.plan.flatMap((d) => d.meals).reduce((n, m) => n + (m.missing || 0), 0);
  html += `<button class="primary" data-act="plan-shop"${missing ? "" : " disabled"}>🛒 Læg det, der mangler til ugen, på indkøbslisten${missing ? ` (${missing})` : ""}</button>`;
  return html;
}

function viewMadpakker(v) {
  const L = v.lunch, chosen = new Set(L.for.map((m) => m.id));
  let html = `<form class="card" data-form="lunch-for"><h3>Hvem skal have madpakke?</h3>
    ${v.family.length ? `<div class="chips">${v.family.map((m) => `<label class="check chip-check"><input type="checkbox" name="member" value="${m.id}"${chosen.has(m.id) ? " checked" : ""}>${esc(m.name)}${ageOf(m, v.today) !== null ? ` (${ageText(ageOf(m, v.today))})` : ""}</label>`).join("")}</div>
    <button>Gem</button>` : `<p class="muted">Opret familien under Familie først.</p>`}</form>`;
  if (!L.for.length) return html + `<p class="muted">Vælg hvem der skal have madpakke, så forslagene passer til deres allergier.</p>`;
  html += `<p class="muted">Forslag ud fra lageret – tjekket for allergier hos ${esc(L.checked_for.join(", "))} og jeres undgå-liste. Varer, der udløber først, bruges først.</p>`;
  for (const note of L.notes ?? []) html += `<p class="card warn">${esc(note)}</p>`;
  for (const day of L.days) {
    html += `<div class="card tight"><b>${dayLabel(day.date, v.today)}</b><ul class="plain lunch">${day.items.map((it) => `<li><span class="muted">${esc(it.group)}:</span> ${it.name ? esc(it.name) : `<span class="alert-text">mangler</span>`}</li>`).join("")}</ul></div>`;
  }
  if (L.missing.length) html += `<div class="card warn"><p>Der er ingen ${esc(L.missing.join(", ").toLowerCase())} på lager, der passer.</p><button data-act="lunch-shop">🛒 Sæt på indkøbslisten</button></div>`;
  html += `<details class="card"><summary>Det har I til madpakker</summary>${L.groups.map((g) => `<p><b>${esc(g.label)}</b> (${g.count}): ${g.options.length ? esc(g.options.map((o) => o.name).join(", ")) : "–"}</p>`).join("")}</details>
    <p class="muted">Vil I have nye idéer? Vælg "Madpakker" under Forslag.</p>`;
  return html;
}

function shoppingText(v) { return v.shopping.map((e) => `- ${e.name}${e.amount ? ` – ${e.amount}` : ""}`).join("\n"); }
function claudePrompt(v) {
  const avoid = [...v.profile.allergens, ...v.profile.other].map((a) => a.label);
  let p = "Fyld min kurv hos BilkaToGo med denne indkøbsliste. Vælg det billigste produkt, der passer, og vis mig dine valg og usikre varer, før du lægger noget i kurven. Du må ikke bestille eller betale – det gør jeg selv.";
  if (avoid.length) p += `\nVigtigt: Familien har allergi over for: ${avoid.join(", ")}. Vælg kun produkter uden disse allergener som ingrediens, og fortæl mig, hvis du er i tvivl om en vare. ${v.settings.traces_ok ? "Varer mærket 'kan indeholde spor af' er i orden." : "Undgå også varer mærket 'kan indeholde spor af'."}`;
  if (v.settings.shop_prefs) p += `\nØnsker til varevalg: ${v.settings.shop_prefs}.`;
  const rules = (v.settings.undgaa ?? []).map((r) => r.aliases.length ? `${r.name} (${r.aliases.join(", ")})` : r.name);
  if (rules.length) p += `\nUndgå helst produkter med: ${rules.join("; ")}. Det er ikke allergier, men tjek varedeklarationen og vælg et alternativ uden.`;
  if (v.settings.oevrige_regler) p += `\nØvrige regler: ${v.settings.oevrige_regler}`;
  return `${p}\n\n${shoppingText(v)}`;
}

function viewIndkob(v) {
  let html = `<h1>Indkøb</h1><form class="card" data-form="shop-add"><div class="row"><label class="grow">Vare<input name="name" required maxlength="80" placeholder="Fx havregryn"></label>
    <label class="grow">Mængde<input name="amount" maxlength="40" placeholder="Fx 1 kg"></label></div>
    <div class="row"><label class="grow">Varegruppe<select name="category">${opts(v.categories, "Andet")}</select></label><button class="primary">Tilføj</button></div></form>`;
  if (!v.shopping.length) return html + `<div class="card"><p>Indkøbslisten er tom. Faste varer under minimum og manglende ingredienser fra opskrifter kommer på af sig selv.</p></div>` + pricesBlock(v);
  const card = (e) => `<div class="card${e.in_cart ? " done" : ""}" data-search="${esc(`${e.name} ${e.reason ?? ""}`.toLowerCase())}"><div class="item-foot"><label class="check"><input type="checkbox" data-change="cart" data-id="${e.id}"${e.in_cart ? " checked" : ""}><span><b>${esc(e.name)}</b>${e.amount ? ` · ${esc(e.amount)}` : ""}${e.price ? ` <span class="muted">· ca. ${kr(e.price.price)} kr.</span>` : ""}</span></label>
      <div class="actions"><a class="btn" href="${esc(e.bilka_url)}" target="_blank" rel="noopener" aria-label="Find ${esc(e.name)} hos Bilka">Bilka</a><button class="square danger" data-act="shop-remove" data-id="${e.id}" aria-label="Fjern ${esc(e.name)}">✕</button></div></div>
      ${e.warnings.length ? `<p class="alert-text">⚠️ ${esc(e.warnings.join("; "))}</p>` : e.reason ? `<p class="muted">${esc(e.reason)}</p>` : ""}
      ${e.avoid?.length ? `<p class="avoid-text">⛔ Undgå: ${esc(e.avoid.join(", "))} – tjek varedeklarationen</p>` : ""}</div>`;
  const inCart = v.shopping.filter((e) => e.in_cart);
  const est = v.shopping_estimate;
  html += `<label class="search"><span class="sr-only">Søg på indkøbslisten</span><input type="search" data-input="shop-search" value="${esc(S.shopSearch)}" placeholder="🔍 Søg på listen" autocomplete="off"></label>
    <p class="muted">${v.shopping.length - inCart.length} tilbage · ${inCart.length} i kurven${est.known ? ` · anslået ${kr(est.total)} kr.${est.known < est.count ? ` (pris kendt for ${est.known} af ${est.count})` : ""}` : ""}</p>
    <p class="muted" data-noresult hidden>Ingen varer matcher søgningen.</p>`;
  for (const cat of v.categories) {
    const entries = v.shopping.filter((e) => e.category === cat && !e.in_cart);
    if (entries.length) html += `<section class="stack" data-group><h2>${esc(cat)}</h2>${entries.map(card).join("")}</section>`;
  }
  if (inCart.length) html += `<section class="stack" data-group><h2>✓ I kurven (${inCart.length})</h2>${inCart.map(card).join("")}</section>`;
  html += `<p class="muted">Sæt flueben, når en vare er i kurven – så ryger den ned i bunden.</p>
    <h2>Gør bestillingen klar</h2>
    <details class="card"><summary>Lad Claude fylde kurven (HandleMCP)</summary><div class="stack"><p class="muted">Kræver Claude på computeren med HandleMCP sat op. Claude bestiller og betaler aldrig.</p>
      <pre id="prompt">${esc(claudePrompt(v))}</pre><button data-act="copy" data-target="prompt">Kopiér besked til Claude</button></div></details>
    <details class="card"><summary>Indkøbslisten som tekst</summary><div class="stack"><pre id="listtext">${esc(shoppingText(v))}</pre><button data-act="copy" data-target="listtext">Kopiér listen</button></div></details>
    <a class="btn primary" href="https://www.bilkatogo.dk/" target="_blank" rel="noopener">Åbn Bilka ToGo</a>
    <form class="card" data-form="order"><h3>Når bestillingen er gennemført</h3><p class="muted">De afkrydsede varer lægges på lageret.</p>
      <label>Hvad kom bestillingen på? (kr., valgfrit)<input name="amount" type="number" inputmode="decimal" min="0" step="any"></label>
      ${inCart.length ? `<details><summary>Priser pr. vare (valgfrit)</summary><p class="muted">Bruges til at vise, hvad opskrifterne koster, og et skøn over næste indkøb.</p>
        ${inCart.map((e) => `<label>${esc(e.name)}${e.amount ? ` (${esc(e.amount)})` : ""}<input name="price-${e.id}" type="number" inputmode="decimal" min="0" step="any" placeholder="${e.price ? `Sidst ${String(e.price.price).replace(".", ",")} kr.` : "kr."}"></label>`).join("")}</details>` : ""}
      <button class="primary"${inCart.length ? "" : " disabled"}>Læg ${inCart.length} vare(r) på lager</button></form>`;
  if (v.profile.allergens.length || v.profile.other.length) html += `<p class="muted">${DISCLAIMER}</p>`;
  return html + pricesBlock(v);
}

function pricesBlock(v) {
  return `<details class="card"><summary>💰 Kendte priser (${v.prices.length})</summary><div class="stack">
    <p class="muted">Priserne bruges til opskrifternes kostpris og til at anslå indkøbslisten. Skriv pakkens størrelse, så prisen kan regnes om (fx 1 kg).</p>
    ${v.prices.length ? `<ul class="plain">${v.prices.map((p) => `<li class="item-foot"><span><b>${esc(p.name)}</b> ${String(p.price).replace(".", ",")} kr.${p.amount ? ` / ${esc(p.amount)}` : ""} <span class="muted">${esc(p.date)}</span></span>
      <button class="square danger" data-act="price-remove" data-name="${esc(p.name)}" aria-label="Fjern prisen på ${esc(p.name)}">✕</button></li>`).join("")}</ul>` : ""}
    <form class="stack" data-form="price"><div class="row"><label class="grow">Vare<input name="name" required maxlength="80" placeholder="Fx havremælk"></label></div>
      <div class="row"><label class="grow">Pris (kr.)<input name="price" type="number" inputmode="decimal" min="0" step="any" required></label>
      <label class="grow">Pakke<input name="amount" maxlength="40" placeholder="Fx 1 l"></label></div><button>Gem pris</button></form></div></details>`;
}

// Skjulte kilder til hvert allergen – vises på allergikortet.
const HIDDEN = {
  gluten: "brød, pasta, rasp, kiks, paneringer, sojasauce, øl",
  krebsdyr: "rejer, krabbe, hummer, surimi, nogle fiskefrikadeller",
  aeg: "mayonnaise, remoulade, aioli, frisk pasta, marengs, kager og paneringer",
  fisk: "fiskesauce, worcestershiresauce, ansjoser, kaviar",
  jordnoedder: "peanutbutter, satay, nogle müslibarer og asiatiske retter",
  soja: "sojasauce, tofu, edamame, miso, sojalecithin",
  maelk: "smør, fløde, ost, yoghurt, valle, kasein, laktose – også i mange brød, kager og pølser",
  noedder: "pesto, marcipan, nougat, nutella, praliner, müsli",
  selleri: "bouillon, suppeterninger, krydderiblandinger",
  sennep: "dressinger, remoulade, marinader, pølser",
  sesam: "tahin, hummus, sesamolie, boller med sesam",
  sulfitter: "vin, tørret frugt (fx abrikoser, rosiner), eddike",
  lupin: "lupinmel i glutenfrit brød og kager",
  bloeddyr: "muslinger, blæksprutte, østerssauce",
};

/** Alder ud fra fødselsåret (den alder, personen fylder i år). */
function ageOf(m, today) {
  const y = Number(m.birth_year);
  return y ? Number(String(today).slice(0, 4)) - y : null;
}
const ageText = (age) => (age === null || age === undefined ? "" : `${age < 1 ? "under 1" : age} år`);

function allergyCardText(v, ids) {
  const label = (k) => v.allergen_options.find((o) => o.key === k)?.label ?? k;
  const lines = [];
  for (const m of v.family.filter((x) => ids.includes(x.id))) {
    const age = ageText(ageOf(m, v.today));
    lines.push(`ALLERGIKORT – ${m.name}${age ? ` (${age})` : ""}`);
    const all = [...m.allergies.map(label), ...(m.other_allergies ? [m.other_allergies] : [])];
    lines.push(all.length ? `Må IKKE få: ${all.join(", ")}` : "Ingen kendte fødevareallergier.");
    if (m.tolerates) lines.push(`Tåler alligevel: ${m.tolerates}`);
    const hidden = m.allergies.filter((k) => HIDDEN[k]).map((k) => `• ${label(k).split(" (")[0]}: ${HIDDEN[k]}`);
    if (hidden.length) lines.push("Pas på skjulte kilder:", ...hidden);
    if (m.dislikes) lines.push(`Kan ikke lide (ikke allergi): ${m.dislikes}`);
    lines.push("");
  }
  const avoid = (v.settings.undgaa ?? []).map((r) => r.name);
  if (avoid.length) lines.push(`Familien undgår også (ikke allergi): ${avoid.join(", ")}`);
  lines.push(v.settings.traces_ok ? "Varer mærket \"kan indeholde spor af\" er i orden." : "Undgå også varer mærket \"kan indeholde spor af\".");
  lines.push("Læs altid varedeklarationen. Er du i tvivl, så lad være.");
  return lines.join("\n");
}

function sheetAllergyCard(text) {
  const v = S.view, ids = S.allergyCard ?? v.family.filter((m) => m.allergies.length || m.other_allergies).map((m) => m.id);
  S.allergyCard = ids;
  const saved = v.settings.allergy_card || "";
  const value = text ?? (saved || allergyCardText(v, ids));
  openSheet(`<div class="stack"><h2>Allergikort</h2><p class="muted">Til bedsteforældre, gæster, skole og institution. Ret teksten, så den passer – fx med telefonnummer, eller hvor medicinen ligger – og tryk Gem. Så er kortet det samme på alle jeres telefoner.</p>
    <div class="chips">${v.family.map((m) => `<button class="chip" data-act="card-toggle" data-id="${m.id}" aria-pressed="${ids.includes(m.id)}">${esc(m.name)}</button>`).join("")}</div>
    <p class="muted">${saved && text === undefined ? "Viser jeres gemte tekst. " : ""}Vælger du personer til eller fra, laves teksten forfra ud fra familiens allergier.</p>
    <label for="allergycard" class="sr-only">Allergikortets tekst</label>
    <textarea id="allergycard" class="card-text" rows="14" maxlength="3000">${esc(value)}</textarea>
    <div class="row"><button class="primary grow" data-act="card-save">Gem tekst</button>${saved ? `<button class="grow" data-act="card-reset">Lav ny tekst</button>` : ""}</div>
    <div class="row">${navigator.share ? `<button class="grow" data-act="card-share">Del</button>` : ""}<button class="grow" data-act="copy" data-target="allergycard">Kopiér</button><button data-act="sheet-close">Luk</button></div></div>`);
}

function shareLink() { return `${location.origin}/#kode=${encodeURIComponent(S.code)}`; }

function qrImage(text) {
  if (typeof window.qrcode !== "function") return "";
  const qr = window.qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return `<img class="qr" src="${qr.createDataURL(6, 2)}" alt="QR-kode til husstanden" width="240" height="240">`;
}

function notifyBlock(v) {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const on = !!store.get("mymatti-push-endpoint");
  let body;
  if (!v.push.available) body = `<p class="muted">Notifikationer er ikke sat op på serveren endnu.</p>`;
  else if (!supported) body = `<p class="muted">Denne browser kan ikke modtage notifikationer. På iPhone skal Mymatti først lægges på hjemmeskærmen (Del → Føj til hjemmeskærm) og åbnes derfra.</p>`;
  else if (on) body = `<p>✅ Slået til på denne telefon.</p><div class="row"><button class="grow" data-act="push-test">Send en test</button><button class="danger" data-act="push-off">Slå fra</button></div>`;
  else body = `<button class="primary" data-act="push-on">Slå notifikationer til</button>`;
  return `<h2>🔔 Notifikationer</h2><div class="card"><p class="muted">Få besked kl. 15, når kød eller mejeri skal bruges inden for 2 dage, og med det samme, hvis et tilbagekaldt produkt matcher jeres varer eller allergier.</p>
    ${body}${v.push.devices ? `<p class="muted">${v.push.devices} enhed(er) i husstanden får notifikationer.</p>` : ""}</div>`;
}

function viewFamilie(v) {
  const theme = document.documentElement.dataset.theme;
  let html = `<h1>Familie</h1>` + v.family.map((m) => {
    const labels = [...m.allergies.map((k) => v.allergen_options.find((o) => o.key === k)?.label.split(" (")[0]), m.other_allergies].filter(Boolean);
    const age = ageText(ageOf(m, v.today));
    return `<div class="card"><div class="item-head"><b>${esc(m.name)}${age ? ` <span class="muted">· ${age}</span>` : ""}</b><button data-act="member-edit" data-id="${m.id}">Ret</button></div>
      <p class="muted">${labels.length ? esc(labels.join(", ")) : "Ingen allergier"}${m.tolerates ? ` · tåler alligevel: ${esc(m.tolerates)}` : ""}${m.dislikes ? ` · kan ikke lide: ${esc(m.dislikes)}` : ""}</p></div>`;
  }).join("");
  html += `<div class="row"><button class="primary grow" data-act="member-edit">Tilføj familiemedlem</button>${v.family.length ? `<button class="grow" data-act="allergy-card">🪪 Allergikort</button>` : ""}</div><p class="muted">${DISCLAIMER}</p>
    <h2>Farvetema</h2><div class="chips">${THEMES.map(([key, label]) => `<button class="chip" data-act="theme" data-theme-key="${key}" aria-pressed="${theme === key}">${label}</button>`).join("")}</div>
    <p class="muted">Temaet gælder kun på denne telefon.</p>
    <h2>Indstillinger</h2><form class="card" data-form="settings">
      <label>Antal personer I normalt laver mad til<input name="persons" type="number" min="1" max="20" value="${v.settings.persons}"></label>
      <label>Månedligt madbudget (kr.) – 0 hvis I ikke har et<input name="budget_month" type="number" min="0" step="100" value="${v.settings.budget_month}"></label>
      <label>Ønsker til varevalg ved indkøb<input name="shop_prefs" maxlength="200" value="${esc(v.settings.shop_prefs)}"></label>
      <label class="check"><input type="checkbox" name="traces_ok"${v.settings.traces_ok ? " checked" : ""}>Varer mærket “kan indeholde spor af …” er i orden</label>
      <label>Øvrige regler (fritekst)<textarea name="oevrige_regler" maxlength="1000" placeholder="Fx helst ikke kød mere end to gange om ugen">${esc(v.settings.oevrige_regler ?? "")}</textarea></label>
      <button class="primary">Gem indstillinger</button></form>
    <h2>Undgå-liste</h2><div class="card"><p class="muted">Ingredienser og tilsætningsstoffer, I vil undgå – fx E250. Det er ikke allergier: varerne får en advarsel, men bliver ikke afvist.</p>
      ${(v.settings.undgaa ?? []).length ? `<ul class="plain">${v.settings.undgaa.map((r) => `<li class="item-foot"><span><b>${esc(r.name)}</b>${r.aliases.length ? `<br><span class="muted">også: ${esc(r.aliases.join(", "))}</span>` : ""}</span>
        <button class="square danger" data-act="avoid-remove" data-name="${esc(r.name)}" aria-label="Fjern ${esc(r.name)} fra undgå-listen">✕</button></li>`).join("")}</ul>` : `<p>Listen er tom.</p>`}
      <form class="stack" data-form="avoid-add"><div class="row"><label class="grow">Navn<input name="name" required maxlength="60" placeholder="Fx E250"></label></div>
        <label>Andre navne (adskil med komma)<input name="aliases" maxlength="600" placeholder="Fx natriumnitrit, nitrit, nitritsalt"></label>
        <button>Tilføj til undgå-listen</button></form></div>
    ${notifyBlock(v)}
    <h2>Husstandskode</h2><div class="card"><p class="muted">Koden giver adgang til alle jeres data. Del den kun med dem, der skal bruge appen.</p>
      <details><summary>📱 Del med QR-kode</summary><div class="stack"><p class="muted">Scan med kameraet på den anden telefon – så åbner Mymatti direkte i jeres husstand. Giver fuld adgang, så vis den kun til familien.</p>
        <div class="qr-wrap">${qrImage(shareLink())}</div><pre id="sharelink">${esc(shareLink())}</pre><button data-act="copy" data-target="sharelink">Kopiér linket</button></div></details>
      <details><summary>Vis koden</summary><div class="stack"><pre id="code">${esc(S.code)}</pre><button data-act="copy" data-target="code">Kopiér koden</button></div></details>
      <details><summary>Tilslut Claude</summary><div class="stack"><p class="muted">Tilføj denne adresse som brugerdefineret connector i Claude. Så kan Claude se og rette lager og indkøbsliste.</p>
      <pre id="mcp">${esc(MCP_BASE + S.code)}</pre><button data-act="copy" data-target="mcp">Kopiér adressen</button></div></details>
      <button class="danger" data-act="logout">Log ud på denne telefon</button></div>`;
  return html;
}

const VIEWS = { overblik: viewOverblik, lager: viewLager, opskrifter: viewOpskrifter, indkob: viewIndkob, familie: viewFamilie };

function render() {
  const app = $("#app"), tabs = $("#tabs");
  if (!S.code || !S.view) {
    tabs.hidden = true;
    app.innerHTML = S.code && !S.newCode ? `<p class="muted">Henter…</p>` : viewLogin();
    return;
  }
  tabs.hidden = false;
  tabs.innerHTML = TABS.map(([key, icon, label]) => `<button data-act="tab" data-tab="${key}"${S.tab === key ? ' aria-current="page"' : ""}><span aria-hidden="true">${icon}</span>${label}</button>`).join("");
  app.innerHTML = VIEWS[S.tab](S.view);
  for (const el of app.querySelectorAll("[data-width]")) el.style.width = `${el.dataset.width}%`;
  if (S.tab === "indkob") filterShopping();
  if (S.openRecipe) {
    const el = document.getElementById(`r-${S.openRecipe}`);
    S.openRecipe = null;
    if (el) { el.querySelector("details")?.setAttribute("open", ""); el.scrollIntoView({ block: "start" }); }
  }
}

// ------------------------------------------------------------------ dialog
function openSheet(html) {
  const sheet = $("#sheet");
  sheet.innerHTML = html;
  if (!sheet.open) sheet.showModal();
}
const closeSheet = () => $("#sheet").close();
$("#sheet").addEventListener("close", () => { $("#sheet").innerHTML = ""; });

function sheetItem(item, title) {
  openSheet(`<form class="stack" data-form="item" data-id="${item.id ?? ""}"><h2>${esc(title)}</h2>${itemFields(item, S.view)}
    <div class="row"><button class="primary grow">Gem</button><button type="button" data-act="sheet-close">Luk</button>
    ${item.id ? `<button type="button" class="danger" data-act="item-delete" data-id="${item.id}">Slet</button>` : ""}</div></form>`);
}

function planCandidates(v) {
  const saved = [...v.saved_recipes].sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite));
  const sugg = v.suggestions.filter((r) => !r.allergy_hits?.length && !v.saved_recipes.some((x) => x.title === r.title));
  return [...saved, ...sugg];
}

function sheetPlanRecipe(id) {
  const r = [...S.view.saved_recipes, ...S.view.suggestions].find((x) => x.id === id);
  if (!r) return;
  openSheet(`<div class="stack"><h2>Hvornår skal I have ${esc(r.title)}?</h2>
    ${S.view.plan.map((d) => `<button data-act="plan-pick" data-date="${d.date}" data-id="${r.id}">${dayLabel(d.date, S.view.today)}${d.meals.some((m) => m.meal === "Aftensmad") ? ` <span class="muted">· erstatter ${esc(d.meals.find((m) => m.meal === "Aftensmad").title)}</span>` : ""}</button>`).join("")}
    <button data-act="sheet-close">Luk</button></div>`);
}

function sheetPlanDay(date) {
  const list = planCandidates(S.view);
  openSheet(`<div class="stack"><h2>${dayLabel(date, S.view.today)}</h2>
    <form class="row" data-form="plan-free" data-date="${date}"><label class="grow">Skriv en ret<input name="title" maxlength="100" required placeholder="Fx pizza, rester, fiskefrikadeller"></label><button class="primary">Tilføj</button></form>
    ${list.length ? `<p class="muted">Eller vælg en opskrift:</p>${list.map((r) => `<button class="left" data-act="plan-pick" data-date="${date}" data-id="${r.id}">${r.favorite ? "❤️ " : ""}${esc(r.title)} <span class="muted">· ${r.ingredients.every((i) => i.in_stock) ? "✅ kan laves nu" : `mangler ${r.ingredients.filter((i) => !i.in_stock).length}`}</span></button>`).join("")}` : ""}
    <button data-act="sheet-close">Luk</button></div>`);
}

function urlB64ToBytes(b64) {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

async function pushOn() {
  try {
    if ((await Notification.requestPermission()) !== "granted") return toast("Notifikationer er ikke tilladt. Slå dem til i telefonens indstillinger.", true);
    const reg = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64ToBytes(S.view.push.public_key) });
    const device = /iphone|ipad/i.test(navigator.userAgent) ? "iPhone/iPad" : /android/i.test(navigator.userAgent) ? "Android" : "Computer";
    if (await api("push_subscribe", { subscription: sub.toJSON(), device })) { store.set("mymatti-push-endpoint", sub.endpoint); toast("Notifikationer er slået til"); }
  } catch {
    toast("Kunne ikke slå notifikationer til på denne telefon.", true);
  }
}

async function pushOff() {
  const endpoint = store.get("mymatti-push-endpoint");
  try { const reg = await navigator.serviceWorker.getRegistration(); const sub = await reg?.pushManager.getSubscription(); await sub?.unsubscribe(); } catch { /* allerede væk */ }
  if (endpoint) await api("push_unsubscribe", { endpoint });
  store.set("mymatti-push-endpoint", null);
  toast("Notifikationer er slået fra");
}

function sheetMember(m) {
  openSheet(`<form class="stack" data-form="member" data-id="${m.id ?? ""}"><h2>${m.id ? "Ret familiemedlem" : "Nyt familiemedlem"}</h2>
    <label>Navn<input name="name" value="${esc(m.name ?? "")}" required maxlength="40"></label>
    <label>Fødselsår (valgfrit)<input name="birth_year" value="${esc(m.birth_year ?? "")}" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Fx 2018" aria-describedby="birth-hint"></label>
    <p id="birth-hint" class="muted">Alderen bruges til at tilpasse forslag, fx madpakker og portioner til børn.</p>
    <fieldset class="stack"><legend class="muted">Allergier og intolerancer</legend>${S.view.allergen_options.map((o) => `<label class="check"><input type="checkbox" name="allergy" value="${o.key}"${(m.allergies ?? []).includes(o.key) ? " checked" : ""}>${esc(o.label)}</label>`).join("")}</fieldset>
    <label>Andre allergier (adskil med komma)<input name="other_allergies" value="${esc(m.other_allergies ?? "")}" maxlength="200" placeholder="Fx oksekød, græskar, kiwi"></label>
    <label>Tåler alligevel (undtagelser, adskil med komma)<input name="tolerates" value="${esc(m.tolerates ?? "")}" maxlength="200" placeholder="Fx mandler"></label>
    <label>Kan ikke lide (ikke allergi)<input name="dislikes" value="${esc(m.dislikes ?? "")}" maxlength="200" placeholder="Fx svampe, oliven"></label>
    <div class="row"><button class="primary grow">Gem</button><button type="button" data-act="sheet-close">Luk</button>
    ${m.id ? `<button type="button" class="danger" data-act="member-delete" data-id="${m.id}">Slet</button>` : ""}</div></form>`);
}

// ---------------------------------------------------------------- handlinger
async function copyFrom(id) {
  const el = $(`#${id}`);
  const text = el ? (el.value ?? el.textContent) : "";
  try { await navigator.clipboard.writeText(text); toast("Kopieret"); }
  catch { toast("Kunne ikke kopiere – markér teksten og kopiér selv.", true); }
}

const ACTIONS = {
  tab: (d) => { S.tab = d.tab; S.cooking = null; window.scrollTo(0, 0); },
  where: (d) => { S.where = d.where; },
  theme: (d) => setTheme(d.themeKey),
  "recipe-tab": (d) => { S.recipeTab = d.rt; },
  copy: (d) => copyFrom(d.target),
  logout,
  "sheet-close": closeSheet,
  create: async () => { const r = await api("create_household"); if (r?.code) S.newCode = r.code; },
  "enter-new": async () => { S.code = S.newCode; S.newCode = null; store.set("mymatti-code", S.code); await api("get"); loadRecalls(); },
  adjust: (d) => api("inventory_adjust", { id: d.id, delta: Number(d.delta) }, { quiet: true }),
  "edit-item": (d) => sheetItem(S.view.inventory.find((i) => i.id === d.id), "Ret vare"),
  "staple-new": () => sheetItem({ name: "", qty: 0, unit: "pk", location: "Kolonial", category: "Kolonial", min_qty: 1 }, "Ny fast vare"),
  "item-delete": async (d) => { if (await api("inventory_delete", { id: d.id })) closeSheet(); },
  "pending-remove": (d) => { S.pending.splice(Number(d.n), 1); if (!S.pending.length) S.pending = null; },
  "pending-cancel": () => { S.pending = null; },
  "member-edit": (d) => sheetMember(S.view.family.find((m) => m.id === d.id) ?? {}),
  "member-delete": async (d) => { if (await api("family_delete", { id: d.id })) closeSheet(); },
  "shop-remove": (d) => api("shopping_remove", { id: d.id }),
  "avoid-remove": (d) => api("avoid_remove", { name: d.name }),
  "recipe-shop": async (d) => { const r = await api("recipe_shop", { id: d.id }); if (r) toast(`${r.added} vare(r) lagt på indkøbslisten`); },
  "recipe-save": async (d) => { if (await api("recipe_save", { id: d.id })) toast("Opskrift gemt"); },
  "recipe-delete": (d) => api("recipe_delete", { id: d.id }),
  "recipe-favorite": async (d) => { if (await api("recipe_favorite", { id: d.id, favorite: !!d.on }, { quiet: true })) toast(d.on ? "Tilføjet til favoritter" : "Fjernet fra favoritter"); },
  cook: (d) => { S.cooking = d.id; },
  "go-plan": () => { S.tab = "opskrifter"; S.recipeTab = "ugeplan"; window.scrollTo(0, 0); },
  "plan-recipe": (d) => sheetPlanRecipe(d.id),
  "plan-day": (d) => sheetPlanDay(d.date),
  "plan-pick": async (d) => { if (await api("plan_set", { date: d.date, recipe_id: d.id })) { closeSheet(); toast("Sat på ugeplanen"); } },
  "plan-remove": (d) => api("plan_remove", { id: d.id }),
  "plan-open": (d) => { S.recipeTab = d.id && S.view.saved_recipes.find((r) => r.id === d.id)?.favorite ? "favoritter" : "gemte"; S.openRecipe = d.id; },
  "plan-shop": async () => { const r = await api("plan_shop"); if (r) toast(r.added ? `${r.added} vare(r) lagt på indkøbslisten` : "Der mangler ikke noget"); },
  "lunch-shop": async () => { const r = await api("lunch_shop"); if (r) toast(`${r.added} vare(r) lagt på indkøbslisten`); },
  "price-remove": (d) => api("price_set", { name: d.name, price: "" }),
  "allergy-card": () => { S.allergyCard = null; sheetAllergyCard(); },
  "card-toggle": (d) => { const ids = S.allergyCard ?? []; S.allergyCard = ids.includes(d.id) ? ids.filter((x) => x !== d.id) : [...ids, d.id]; sheetAllergyCard(allergyCardText(S.view, S.allergyCard)); },
  "card-save": async () => {
    const text = $("#allergycard").value.trim();
    if (await api("settings_save", { allergy_card: text })) { toast(text ? "Allergikort gemt" : "Allergikortet laves igen ud fra familien"); sheetAllergyCard(); }
  },
  "card-reset": async () => {
    if (!confirm("Slet jeres rettede tekst og lav kortet forfra ud fra familiens allergier?")) return;
    if (await api("settings_save", { allergy_card: "" })) { toast("Allergikortet er lavet forfra"); sheetAllergyCard(); }
  },
  "card-share": async () => { try { await navigator.share({ title: "Allergikort", text: $("#allergycard").value }); } catch { /* annulleret */ } },
  "push-on": pushOn,
  "push-off": pushOff,
  "push-test": async () => { if (await api("push_test", { endpoint: store.get("mymatti-push-endpoint") })) toast("Testen er sendt"); },
  "cook-cancel": () => { S.cooking = null; },
};

const num = (v) => (v === "" || v === null ? null : Number(String(v).replace(",", ".")));

const FORMS = {
  login: async (f) => { S.code = f.get("code").trim(); if (await api("get")) { store.set("mymatti-code", S.code); loadRecalls(); } else S.code = null; },
  parse: async (f) => { const r = await api("parse_text", { text: f.get("text") }); if (r) setPending(r); },
  pending: async (f) => {
    const items = S.pending.map((i, n) => ({ ...i, qty: num(f.get(`qty${n}`)) ?? i.qty, unit: f.get(`unit${n}`), location: f.get(`location${n}`), expires: f.get(`expires${n}`) || null }));
    if (await api("inventory_add", { items })) { toast(`${items.length} vare(r) lagt på lager`); S.pending = null; }
  },
  item: async (f, form) => {
    const item = { id: form.dataset.id || undefined, name: f.get("name"), qty: num(f.get("qty")) ?? 0, unit: f.get("unit"), location: f.get("location"), category: f.get("category"), expires: f.get("expires") || null, min_qty: num(f.get("min_qty")) };
    const ok = item.id ? await api("inventory_update", { item }) : await api("inventory_add", { items: [item] });
    if (ok) closeSheet();
  },
  member: async (f, form) => {
    const member = { id: form.dataset.id || undefined, name: f.get("name"), birth_year: f.get("birth_year"), allergies: f.getAll("allergy"), other_allergies: f.get("other_allergies"), dislikes: f.get("dislikes"), tolerates: f.get("tolerates") };
    if (await api("family_save", { member })) closeSheet();
  },
  settings: async (f) => { if (await api("settings_save", { persons: f.get("persons"), budget_month: f.get("budget_month"), shop_prefs: f.get("shop_prefs"), traces_ok: f.get("traces_ok") === "on", oevrige_regler: f.get("oevrige_regler") })) toast("Indstillinger gemt"); },
  "avoid-add": async (f) => { if (await api("avoid_add", { name: f.get("name"), aliases: f.get("aliases") })) toast(`${f.get("name").trim()} er på undgå-listen`); },
  "shop-add": (f) => api("shopping_add", { name: f.get("name"), amount: f.get("amount"), category: f.get("category") }),
  order: async (f) => {
    const prices = [...f.entries()].filter(([k, v]) => k.startsWith("price-") && v !== "").map(([k, v]) => ({ id: k.slice(6), price: num(v) }));
    const r = await api("order_complete", { amount: num(f.get("amount")), prices });
    if (r) toast(`${r.received.length} vare(r) lagt på lager`);
  },
  "lunch-for": async (f) => { if (await api("lunch_for", { members: f.getAll("member") })) toast("Gemt"); },
  price: async (f, form) => { if (await api("price_set", { name: f.get("name"), price: num(f.get("price")), amount: f.get("amount") })) { form.reset(); toast("Prisen er gemt"); } },
  "plan-free": async (f, form) => { if (await api("plan_set", { date: form.dataset.date, title: f.get("title") })) { closeSheet(); toast("Sat på ugeplanen"); } },
  generate: async (f, form) => {
    const eaters = f.getAll("eater");
    if (S.view.family.length && !eaters.length) return toast("Vælg mindst én, der spiser med.", true);
    const btn = form.querySelector("button.primary");
    if (btn) btn.textContent = "Laver forslag … det tager typisk 20–40 sekunder";
    await api("recipes_generate", { eaters, meal: f.get("meal"), persons: f.get("persons"), max_time: f.get("max_time"), count: f.get("count"), max_missing: f.get("max_missing"), wishes: f.get("wishes") });
  },
  cooked: async (f, form) => {
    const used = [...f.entries()].map(([inventory_id, qty]) => ({ inventory_id, qty: num(qty) ?? 0 }));
    if (await api("recipe_cooked", { id: form.dataset.id, used })) { S.cooking = null; toast("Lageret er opdateret"); }
  },
};

function setPending(r) {
  if (!r.items.length) return toast("Der blev ikke fundet nogen varer. Prøv at skrive dem på en anden måde.", true);
  S.pending = r.items;
  S.pendingNote = r.note || "";
}

async function onPhoto(input) {
  const file = input.files?.[0];
  if (!file) return;
  if (!S.view.ai_available) return toast("Foto kræver, at AI er sat op.", true);
  const kind = /bon|kvittering|receipt/i.test(file.name) ? "bon" : "koleskab";
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const r = await api("parse_image", { image_base64: base64, mime: file.type, kind });
  if (r) setPending(r);
}

async function loadRecalls() {
  const r = await api("recalls", {}, { quiet: true });
  if (r) { S.recalls = r; if (S.tab === "overblik") render(); }
}

document.addEventListener("click", async (event) => {
  const el = event.target.closest("[data-act]");
  if (!el || S.busy || el.disabled) return;
  await ACTIONS[el.dataset.act]?.(el.dataset);
  render();
});

document.addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-form]");
  if (!form) return;
  event.preventDefault();
  if (S.busy) return;
  await FORMS[form.dataset.form]?.(new FormData(form), form);
  render();
});

// Søgning på indkøbslisten filtrerer de viste kort uden at tegne siden igen, så tastaturet bliver oppe.
function filterShopping() {
  const q = S.shopSearch.trim().toLowerCase();
  let shown = 0;
  for (const card of document.querySelectorAll("[data-search]")) {
    const hit = !q || card.dataset.search.includes(q);
    card.hidden = !hit;
    if (hit) shown++;
  }
  for (const group of document.querySelectorAll("[data-group]")) group.hidden = !group.querySelector("[data-search]:not([hidden])");
  const none = $("[data-noresult]");
  if (none) none.hidden = shown > 0;
}

document.addEventListener("input", (event) => {
  if (event.target.dataset.input === "shop-search") { S.shopSearch = event.target.value; filterShopping(); }
});

document.addEventListener("change", async (event) => {
  const el = event.target.closest("[data-change]");
  if (!el) return;
  if (el.dataset.change === "cart") await api("shopping_toggle", { id: el.dataset.id, in_cart: el.checked }, { quiet: true });
  if (el.dataset.change === "photo") await onPhoto(el);
  render();
});

// --------------------------------------------------------------------- start
setTheme(store.get("mymatti-theme"));
// Delt link eller QR-kode: koden står efter # (sendes aldrig til serveren) – ?kode= virker også for ældre links.
const shared = new URLSearchParams(location.hash.slice(1)).get("kode") ?? new URLSearchParams(location.search).get("kode");
if (shared) { S.code = shared; store.set("mymatti-code", shared); history.replaceState(null, "", location.pathname); }
if ("serviceWorker" in navigator && store.get("mymatti-push-endpoint")) navigator.serviceWorker.register("sw.js").catch(() => {});
render();
if (S.code) api("get").then((r) => { render(); if (r) loadRecalls(); });
