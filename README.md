# Mymatti

Web-app til familiens madlager: skriv hvad I har, få opskrifter ud fra det, og få gjort indkøbet til
Bilka ToGo klar – med hensyn til familiens allergier hele vejen. Kører på https://mymatti.netlify.app/.

## Det kan appen

- **Lager** – skriv varerne frit, indsæt en ordrebekræftelse, eller tag et foto af køleskab eller bon.
  Varerne vises som kort med plus/minus. Faste varer med et minimum kommer selv på indkøbslisten.
- **Opskrifter** – forslag ud fra lageret, hvor varer der udløber snart bruges først (kræver AI-nøgle,
  ellers spørger man Claude). "Lavet" trækker forbruget fra lageret. Gemte opskrifter kan markeres som
  ❤️ favoritter, der vises først og har deres egen fane; Claude kan gøre det samme med `update_favorites`.
- **Indkøb** – samlet liste med søge-link til Bilka ToGo pr. vare og en færdig besked til Claude med
  [HandleMCP](https://handlemcp.dk/bilkatogo-api/), som kan fylde kurven. Man bestiller og betaler selv.
- **Allergier** – de 14 EU-allergener plus fritekst pr. familiemedlem. Opskrifter tjekkes to gange:
  AI'en får allergierne som krav, og bagefter frasorterer et uafhængigt ordbaseret tjek forslag, der rammer.
- **Tilbagekaldte produkter** – Fødevarestyrelsens tilbagekald holdes op mod lageret og allergierne.
- **Claude** – samme data kan bruges fra Claude som brugerdefineret connector (MCP).
- **Ugeplan** – 7 dage frem med aftensmad (og evt. frokost/morgenmad). Gemte opskrifter kobles til lageret, som det er nu,
  så man ser hvad der mangler, og ét tryk lægger det på indkøbslisten. Claude kan tilføje, flytte og fjerne måltider med `update_mealplan` (allergitjekket mod dem, der spiser med).
- **Lagermatch** – opskrifternes ingredienser findes på lageret ud fra kerneordet: tekst i parentes og ord som "kogte",
  "marinerede", "øko" og "frost" ignoreres, og ental/flertal og sammensatte ord er samme vare ("Nakkekoteletter" ~
  "Marinerede nakkekotelet-strimler"). "På glas", "dåse", "tørrede" og "syltet" er derimod en anden vare.
- **Alder** – fødselsår (valgfrit) på familiemedlemmer. Alderen sendes med til Gemini og Claude, så retter og
  madpakker passer til, hvem der spiser. Til børn under 5 år sorteres hele nødder fra madpakkerne.
- **Madpakker** – forslag til hverdagene ud fra lageret (brød, pålæg, frugt & grønt, snack) uden AI, allergitjekket
  for dem, der får madpakke.
- **Priser** – priser gemmes, når en ordre afsluttes (eller af Claude med `set_prices`), og bruges til at vise
  opskrifternes kostpris og et skøn over indkøbslisten.
- **Indkøb i butikken** – søgefelt på listen, og varer i kurven samles nederst under "✓ I kurven".
- **Allergikort** – kort tekst med familiens allergier til restaurant, skole eller bedsteforældre. Teksten kan rettes
  (fx med telefonnummer eller hvor medicinen ligger) og gemmes på husstanden, så den er ens på alle telefoner.
- **Del med QR-kode** – under Familie vises en QR-kode med husstandens link (`#kode=…`). Den giver fuld adgang.
- **Notifikationer** – "Brug snart" kl. 15 for varer, der udløber inden for 2 dage, og nye tilbagekaldelser, der
  passer på lager eller allergier (kl. 7–21). Web Push uden tredjepart; på iPhone skal appen først føjes til hjemmeskærmen.

- **Undgå-liste** – husstandens egne regler om ingredienser og tilsætningsstoffer, fx E250 med aliaserne
  natriumnitrit, nitrit og nitritsalt. Varer og opskrifter, der rammer listen, får en advarsel – men bliver aldrig
  afvist; det gør kun allergier. Øvrige regler kan skrives i fritekst. Begge findes under Familie → Indstillinger.

Allergitjekket er en hjælp, ikke en garanti. Læs altid varedeklarationen.

## Opbygning

| Del | Hvor | Hvad |
| --- | --- | --- |
| Hjemmeside | `web/` på Netlify | Statisk side uden byggetrin (`index.html`, `app.js`, `app.css`). |
| Server | `supabase/functions/mymatti-mcp/` | Supabase Edge Function med API til siden og MCP-server til Claude. |
| Data | Tabellen `mymatti_state` | Én række pr. husstand; id er SHA-256 af husstandskoden. |
| Allergiregler | `mymatti/core.py` | Kilden. `python scripts/gen_allergens.py` genererer `allergens.ts`. |

Serverens filer: `index.ts` (indgange og login), `api.ts` (handlinger bag siden), `mcp.ts` (Claude-værktøjer),
`logic.ts` (lager, indkøb, allergitjek), `ai.ts` (Gemini), `recalls.ts` (tilbagekald), `planning.ts` (ugeplan, madpakker,
priser og match mellem opskrifter og lager), `push.ts` (Web Push: VAPID og kryptering), `notify.ts` (hvilke beskeder der sendes).

### Husstandskode

Hver husstand har en tilfældig kode, som indtastes én gang pr. telefon og står under Familie i appen.
Koden selv gemmes ingen steder – kun dens SHA-256. Den kan ikke genskabes, hvis den bliver væk.

### Husstandsregler

`settings.undgaa` er en liste af `{ name, aliases }`, og `settings.oevrige_regler` er fritekst. Matchingen
(`avoidHits` i `logic.ts`) ser bort fra store/små bogstaver og skriver E-numre om, så "E 250", "E-250" og "e250"
er det samme. E-numre og ord under fire bogstaver skal stå alene; længere ord rammer også inde i sammensatte ord.
Benægtelser giver ingen advarsel: træf efter "uden", "fri for", "ingen" eller "ikke tilsat" (evt. med op til to ord
imellem, men ikke "med"), og ord der ender på "-fri" ("nitritfri", "E250-fri"). Hvert træf vurderes for sig, så
"uden E250, men med nitritsalt" stadig giver advarsel.
Træf vises som `undgaa_advarsel` hos Claude og `avoid`/`avoid_hits` i webappen – adskilt fra allergiadvarslerne.

### Claude-connectoren

Adressen er `https://<projekt>.supabase.co/functions/v1/mymatti-mcp/<husstandskode>` og tilføjes på
claude.ai under Tilpas → Connectors → Tilføj brugerdefineret forbindelse med "Intet login".
Adressen er hemmelig: alle med den kan læse og rette husstandens data.

## Udvikling

```bash
DEMO=1 node scripts/dev-server.mjs   # siden og API'et lokalt på http://localhost:8788 (data i hukommelsen)
node tests/api_test.mjs              # API-handlingerne
node tests/mcp_test.mjs              # Claude-værktøjerne, og at allergireglerne stemmer med Python
node tests/ai_test.mjs               # AI-kaldet: kort tænkning, fallback og tidsgrænse
node tests/rules_test.mjs            # undgå-listen og at allergitjekket er uændret
node tests/planning_test.mjs         # ugeplan, madpakker, priser og navnematch
node tests/push_test.mjs             # Web Push-kryptering, VAPID og push-beskeder
pip install pytest && python -m pytest   # allergireglerne i mymatti/core.py
```

Med `DEMO=1` oprettes en eksempel-husstand, hvis kode er `demo` gentaget 10 gange.

## Drift

- **Netlify:** udgiver mappen `web` (se `netlify.toml`). Ingen byggekommando eller miljøvariabler.
- **Supabase:** funktionen `mymatti-mcp` udgives med `verify_jwt = false` (den har sit eget login).
  Tabellerne oprettes med `supabase/schema.sql`; push-jobbet med `supabase/migrations/20261207120000_push.sql`
  (pg_cron kalder `.../mymatti-mcp/cron` hver time med et token fra `mymatti_config`). VAPID-nøglerne laves af
  funktionen selv første gang.
- **AI (valgfrit):** læg en Gemini-nøgle som secret `GEMINI_API_KEY` på funktionen. Standardmodellen er
  `gemini-flash-lite-latest` og kan ændres med `GEMINI_MODEL`. Uden nøgle virker alt undtagen opskrifter
  og foto i appen.
