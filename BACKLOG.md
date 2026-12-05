# Backlogg

Saker att följa upp. Det översta är nästa att göra. Flytta en punkt till
"Klart" med datum när den är gjord.

## Att följa upp

### Säkerhet: lås arbetsflödena (förslag 2, ej påbörjat)
*Tillagt 2026-12-05. Översynen 5 dec hittade inga läckta hemligheter i git-historiken. Workerns inloggning, rollkontroller och CSP är bra.*

1. **Lås GitHub-tilläggen till fasta commit-SHA:er** i stället för flytande taggar. I dag används `actions/checkout@v4` (7 ställen), `actions/setup-python@v5` (6), `actions/setup-node@v4` (1) och `actions/upload-artifact@v4` (2).
   - Slå upp SHA:n med `git ls-remote --tags https://github.com/actions/<namn>.git`. GitHubs API är spärrat i sessionen, men git fungerar.
   - Lås till senaste v4/v5-SHA först, med versionen som kommentar (`@<sha> # v4.x.y`).
   - Senaste stora versionerna 5 dec 2026 var checkout v7.0.1 (`3d3c42e5aac5ba805825da76410c181273ba90b1`), setup-python v7.1.0 (`6d4fd22b20465ccc0f7354476588e8df7c9ca0e0`), setup-node v7.2.0 (`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`) och upload-artifact v7.0.2 (`cf430e030ddbb5b0abf93d22962f4752f3646cd9`). Att byta stor version är en egen ändring som ska testas för sig.
2. **Lägg `permissions: contents: read`** i `telegram.yml` och `invites.yml`, som saknar raden och därför får repots standardbehörighet.
3. **Lägg till `.github/dependabot.yml`** med veckovisa förslag för `github-actions`, `pip` (requirements.txt) och `npm` (webapp/).
4. **Testa omfattande:**
   - kör `scheduled-jobs.yml` (models_check, test), `telegram.yml` (check), `trends.yml` (test), `authorities.yml`, `brief.yml` (check) och `invites.yml` för hand;
   - låt deploy.yml gå på en push och se att migreringssteget svarar 200;
   - kontrollera att stegen "Report a stopped run" och "Keep the report deck" fortfarande fungerar.

### Säkerhet: inställningar som ägaren gör själv (förslag 1)
- Settings → Code security: slå på Secret scanning, Push protection och Dependabot alerts. Allt var avstängt 5 dec, fast det är gratis för publika repon.
- Settings → Rules: en regel på `main` som förbjuder force-push och radering. Main var oskyddad 5 dec.
- Tvåstegsverifiering på GitHub- och Cloudflare-kontot. Se över Cloudflare-token för deploy så att den bara har Workers-rättigheter.

### Oryx: hitta en källa som går att läsa
Oryx (Blogspot) svarar 429 eller 403 till GitHubs servrar de flesta nätter. Sedan Version 3.68 är det en notering och inget fel, men kortet "Ryska materielförluster" syns inte förrän en läsning lyckas. Leta efter en öppen datamängd som bygger på Oryx och som går att hämta på ett tillåtet sätt.

### Läget 16 nov (läs först nästa gång)
*Uppdaterat 2026-11-16.*

**I produktion (hm-v3.59):**
- **Bjud in en vän** (Version 3.43). Knappen finns på Idag, i Mer och som
  ett kort på Idag ibland. Den ger ett färdigt meddelande med länken
  `/?v=inbjudan`, att skicka med delningsmenyn, SMS, WhatsApp, mejl eller
  kopiering. Status visar hur ofta knappen öppnas och används, och hur
  många som kommer via en inbjudan.
- **Gästräknare** på Status (Version 3.42). Jobbet `guest_check` läser
  appen som gäst från Actions. Gäster når appen; 0 riktiga gäster
  15–16 nov.
- **Kartans punkter** (Version 3.44): morgonsvepet ger nu varje händelse
  `places` (ort och land). Kartan använder dem före textmatchningen.
  Gäller rapporter från 17 nov.
- **Idag:**
  - bara nyheter under indexet;
  - värmekarta med länder och platser;
  - Cloudflare Workers AI som reserv efter Gemini.
- **Omräkningen 15 nov gick:** 6,2 → 6,2 med huvudmodellen kl. 12:13.

**Nästa steg:**
1. Klart 20 nov: migrationer körs nu av Workern efter varje deploy (D1 Edit behövs inte).
2. **Efter 17 nov:** se att svepets `places` kommer med och att fler
   händelser får punkter på kartan.
3. **Efter en vecka:** titta på Status, under "Gäster utan konto" och
   "Bjud in en vän".
4. **Åtkomstförfrågningar och gästnotiser:** prova i appen. Tabellerna
   finns nu, men inga förfrågningar har kommit än.

### Styrkor: läget 5 nov (läs först)
*Uppdaterat 2026-11-05.*

**I produktion (hm-v3.40):**
- Fliken Styrkor har två delar.
  - **Ryska baser:** kartan bygger på grunddatabasen
    (`config/forces_db/`). Vapen- och förbandskort finns på `#/styrkor?sys=`
    och `?unit=`.
  - **Anfall mot Ukraina:** Kaggle-data. Spåren kopplas ihop mellan
    rapportens rader, och vapenkorten visar bild och prestanda.
- **Grunddatabasen (5 nov):** 325 baser (13 med bild) och 487 förband,
  alla med egna texter; 104 av förbanden är marinfartyg. 132 system (130
  med bild).
  Siffror och beslut i `config/forces_db/README.md`.
- **Nattjobb efter 04:00-rapporten:**
  - `src/forces.py`: anfall, uppföljningar och truppändringar. Faller
    tillbaka på flash-lite när huvudkvoten är slut.
  - Veckosökningen (`src/forces_survey.py`): 3 anrop flash-lite per natt.
  - ISW-läsningen (`src/forces_isw.py`): läser nattens bedömning (via
    criticalthreats.org) och uppdaterar förbandens status. Högst ett
    lite-anrop per dygn, inget när inget känt förband nämns. Fungerar:
    6 förband ur bedömningen 2 nov, 4 ur bedömningen 4 nov.
  - NASA FIRMS (`src/forces_firms.py`): brand sedd av satellit vid anfall,
    jämfört med normalnivån de 7 dagarna före. Använder repo-hemligheten
    `FIRMS_MAP_KEY`, inga modellanrop. Nyckeln fungerar; hittills 0 anfall
    med brand över normalnivån.
  - `src/strikes.py`: hämtar Kaggle-datan, utan modellanrop.
- **Statusens ålder** syns på förbands- och baskort ("uppdaterad <datum>").
  Status äldre än 60 dagar tonas ner och märks "ej bekräftad sedan".
- **Bildjobbet `forces_images`** körs onsdagar (schema 13:17 UTC) och
  committar bilder till `main`. Inga modellanrop. Första körningen 4 nov
  gav 4 basbilder: plesetsk, pusjkin, severomorsk-3 och sokol.
- **Tester** i `tests/`: `python3 -m unittest discover -s tests` (utan nät).
- **Kartorna (2 nov):**
  - Djup zoom. Grupper efter skärmavstånd som löses upp när man zoomar.
  - Basnamn under punkterna och bara där de får plats; de skymmer aldrig en
    bas och tar inga tryck.
  - Land- och stadsnamn, gradnät, mjuk zoom med hjulet och dubbeltryck
    för att zooma in. Ett drag väljer ingen bas av misstag.
  - Anfallskartan går också att panorera och zooma.
  - Gemensamma hjälpfunktioner i `app.js`: `attachPanZoom`, `mapLand`
    och `mapPlaces`.
- **Kartan, version 2 (hm-v3.27):**
  - Fina kustlinjer och gränser (Natural Earth 1:10m) laddas när man
    zoomar in; bara länder i bild ritas.
  - Sjöar, de stora floderna och regiongränserna i Ryssland, Belarus och
    Ukraina.
  - Minikarta nere till vänster när man har zoomat in. Den visar var man
    är, och ett tryck flyttar dit.
  - Underlag och skript finns i `webapp/scripts/map_data/`.
- **Bilder** förstoras när man håller nere eller trycker på dem
  (`zoomableImg`), med upphovsperson och licens.
- Nattjobbet ser nu tidigare nätters "Övrigt", så att samma händelse inte
  tas upp igen (Rostov kom tillbaka 2 nov).
- **Driftsättning:** sker av sig själv i GitHub Actions (`deploy.yml`) vid
  push till `main` som ändrar `webapp/` och efter varje körning av
  Scheduled jobs. Bildjobbets bilder kommer alltså ut utan manuell
  driftsättning. För hand: behörighetsregler finns (`/permissions`); kör
  `env -u CLOUDFLARE_API_TOKEN npx wrangler deploy` som ett eget
  kommando med arbetsmappen `webapp/`.

**Viktigt om "molnjobb":** subagenter som startas med molnisolering härifrån
kördes lokalt i `.claude/worktrees/` på användarens vanliga användningsgräns,
inte i molnet. Den andra omgången stoppades av femtimmarsgränsen 2 nov kl. 06.
Användaren vill använda molnkrediterna. Starta därför långa jobb som en egen
session på claude.ai/code, och skriv instruktionen till en fil i grenen.

**Kvar att göra:**
1. Granska bildjobbets logg efter varje onsdagskörning (11 nov: inga nya bilder).
2. Valfritt: frontlinjen som kartlager, om DeepStateMap ger skriftligt
   tillstånd att återpublicera geometrin (steg 5 i
   `config/forces_db/TREDJE_OMGANGEN.md`).

**Kvar att följa upp i grunddatabasen:**
- Materiel kopplas till förband när artikeln nämner den i nutid; äldre
  materiel kan ha slunkit med.
- Militärdistrikten bygger på tolkningen av reformen 2024.
- Fartygens hemmabas är flottans huvudbas när Wikipedias lista bara anger
  flotta.

**Kvota:** huvudmodellen gemini-3.8-flash har 20 anrop per dygn, och dygnet
nollställs kl. 09 svensk tid. Rapporterna tar ungefär 16. Lite-modellen:
trådbevakningen 2, Narrativ 8, enkäten 3, ISW högst 1, plus reserv
(budgettabell i `config/forces_db/README.md`). Kör inte `forces`
manuellt efter kl. 09 dagen före en natt, för då kan 04-körningen få slut
på kvoten (det hände 2 nov). Flash-lite har en egen kvot och används av
veckosökningen och som reserv.

### Håll koll på trådbevakningens klassning
*Lagt till 2026-10-31. Kontrollerat 2026-11-02 och 2026-11-15.* De senaste körningarna gav
2, 5 respektive 2 av 6 trådar som "ny utveckling". Ingen ändring behövs än.
Om det går tillbaka till nästan alla trådar varje gång, skärp instruktionen i
`src/hourly_monitor.py`.

### Förnya GitHub-token för Workern innan den går ut
*Lagt till 2026-10-31.*

Workern startar körningarna med Worker-hemligheten `GITHUB_DISPATCH_TOKEN`,
en finkornig token för `threat_monitor` med Actions read/write. När den går
ut faller körningarna tillbaka på GitHubs opålitliga schema. Skapa en ny token
och kör `npx wrangler secret put GITHUB_DISPATCH_TOKEN` i Terminal-appen,
från mappen `webapp/`. Se `webapp/DEPLOY.md`, Version 3.8.

### Incidentkartan: erfarenheter och nästa justeringar
*Lagt till 2026-11-21 (Version 3.48).*

**Erfarenheter från första veckan:**
1. **Källfältet:** första bakåtfyllnaden behöll 0 av 35 förslag, eftersom
   poolens artiklar har `link` och inte `url`. Rättat, och testat med
   riktiga fältnamn.
2. **Platserna:** 25 av 33 incidenter hamnade bara i landet. Modellen
   angav ofta ingen ort, och de orter den angav saknades ibland i
   ortslistan (Sulina, Telenești, Gotland). Nu anger modellen
   koordinater, som godtas inom 250 km från en känd ort i samma land.
3. **Täckningen:** omgångar om 45 poster gav 37 incidenter av 181 poster.
   Omgångarna är nu 20 poster, med en tydlig uppmaning att ta med alla.
4. **Dubbletter:** få. Ett troligt par (Polen 6 och 11 nov, samma
   spionnätverk) ligger utanför fönstret på 3 dagar.
5. **Andra bakåtfyllnaden (21 nov, med modellkoordinater och omgångar om 20):**
   35 incidenter (tidigare 33). 23 har ort (tidigare 8) och 12 bara land.
   40 av 181 poster blev förslag (tidigare 37). Inga namngivna orter
   saknades. Två troliga dubbelpar finns: Moldavien 30 sep och 3 okt,
   Storbritannien 11 och 16 nov. Platsprecisionen är löst. Täckningen är
   fortfarande den svaga punkten.
5. **CSIS och IISS:** IISS-rapporten blockerar maskinläsning (403), så
   bara huvudresultatet används. CSIS publicerar inte sin databas, bara
   årssiffror och några namngivna fall.

**Att följa upp:**
- **Morgonkörningen 22 nov:** första dagliga körningen. Kontrollera antal
  incidentlika artiklar, föreslagna och sparade (`incidents.py stats`).
- **Om täckningen är låg:** ett tredje sökpass med Google News på
  incidentord per land, en extra lätt fråga per dag.
- **Om dubbletter blir ett problem:** längre fönster för samma land och
  slag när orten saknas, till exempel 7 dagar.
- **ACLED (Version 3.49, byggt 21 nov):** `src/acled.py`. Jobbet `acled`
  körs varje morgon och hämtar de senaste 60 dagarna. `acled_backfill` laddar
  2022 och framåt en gång. Det kräver GitHub-hemligheterna `ACLED_EMAIL` och
  `ACLED_PASSWORD`. Kontrollera nivån med `acled_check`. Open-nivån ger
  troligen inga händelserader, och Research ger dem med 12 månaders
  fördröjning. Inga ACLED-anteckningar visas, bara ort, slag och "ACLED" som
  källa. Följ upp antalet i `data/acled.json` och storleken på incidentloggen
  (taket är 2 MB per uppladdning).
  **21 nov:** inloggningen fungerar, men alla läsanrop, även det minsta,
  svarar `403 {"message":"Access denied"}`. Kontot ligger på Open-nivån,
  som inte ger API-åtkomst till händelser. Det som krävs är Research-nivå
  (en ansökan hos ACLED, helst med en adress från en organisation), eller en
  manuell nedladdning av ACLED:s aggregerade fil för Europa från webben,
  som läses in en gång. Morgonjobbet skriver bara en rad om 403 och går
  vidare.
  **Inläst 21 nov (Version 3.51):** ACLED:s aggregerade fil för Europa och
  Centralasien, veckor från 2018 till 7 nov 2026. Den gav 4 543 händelser i
  fyra grupper och 417 regioner. Den visas under Incidenter som "Bredare
  bakgrund". Ny fil: `python3 src/acled.py aggregate FIL.xlsx` och sedan
  repush. Kartlagret med regionernas punkter finns sedan Version 3.52.
- **Leidens universitet** har också en datamängd.

## Gratismodellerna (översyn 21 nov 2026)

- **Gemini huvudmodell** (gratisnivå, 20 anrop per dygn och modell): används
  av morgonrapporten (3–4 anrop) och omräkningen av indexet (0–2). Det blir
  ungefär 4–6 anrop per dygn. Taket nåddes senast 25–30 okt, innan
  trådbevakningen flyttades till lite-modellen; sedan dess bara enstaka 429.
- **Gemini lite-modell** (egen kvot): trådbevakning 2×, narrativ 3×,
  incidenter 1×, anfall och ISW. Det blir runt 10–15 anrop per dygn.
- **Tredje modell:** myndigheter 2×, och reserv för de övriga.
- **Workers AI** (Llama 3.3 70B, 9 000 neurons per dygn): reserv när
  Gemini svarar 503 eller 429.
- **Risker:** Google kan sänka gratiskvoten eller byta modellnamn. Koden
  väljer själv den nyaste lite-modellen, och `models_check` testar
  reserverna. 503 (hög belastning) förekommer några gånger i veckan och
  fångas av reserven.
- **Schemat är glesat ut** (21 nov): inget körs på natten före morgonrapporten.
  Kvällskörningarna kl. 21 är flyttade till kl. 16. Det sparar 2–3
  lite-anrop per dygn.

## Förslag som väntar på beslut

Inga just nu.

## Klart

- 2026-11-20: Migrationer via Workern (Version 3.46). Deploynyckeln saknar
  D1 Edit, så Workern kör nu själv de migrationer som saknas
  (`POST /api/ingest/migrate`), anropad av `deploy.yml`. En ny migration
  kräver bara en ny fil i `webapp/migrations/` och
  `node webapp/scripts/bundle_migrations.mjs`. 0017 lägger till de tabeller
  som tidigare skapades av koden.

- 2026-11-20: Översyn av indexets nivå (Version 3.45).
  - **Nivån:** band 6 är rätt för perioden. Dipparna till band 5 berodde på
    att modellen bara såg dagens nyheter (7 bandbyten på 30 dagar, alla
    dippar).
  - **Nya regler:** bandgolv (ett bandvillkor gäller i 7 dagar) och högst
    ±0,4 per dag inom samma band.
  - **20 nov rättat:** 5,5 → 6,0.
  - **17 och 18 nov:** morgonkörningarna stoppades efter en timme av Google
    News 503 i styrkesökningen. Rapporterna nådde appen men sparades inte i
    datat. De är nu återställda. Brytare för Google News, tidsgräns för
    styrkesökningen och mellansparning efter rapporten införda.

- 2026-11-16: De fem baserna med bara OpenStreetMap som källa har nu också
  Wikipedia (en).
  - **Donskoje:** rättad. Su-30SM och Su-24M finns i Tjernjachovsk.
    Donskoje är 72:a gardes flygbas med helikoptrar.
  - **Asipovitjy:** rättad. Iskander hör till 465:e robotbrigaden vid basen
    Juzjnyj, inte till 51:a artilleribrigaden. Polonez är struket som
    ej belagt.
  - **Perm, Kamenka och Kapustin Jar:** bekräftade.

- 2026-11-15: Kontroller och granskning.
  - **Index granskat:** 4 nov 7,0 → 6,4 (band 7 → 6) och 7 nov 4,3 → 6,0
    (band 4 → 6), med `index_review` som den 14 nov.
  - **Telegram-filtret:** 0 av de 40 senaste ryska posterna rör inrikes
    småsaker. Ingen skärpning behövs.
  - **Trådbevakningen:** 0–3 av 6 trådar som ny utveckling 11–14 nov. Ingen
    ändring behövs.
  - **Bildjobbet 11 nov:** gav inga nya bilder. De fyra från 4 nov
    (plesetsk, pusjkin, severomorsk-3, sokol) visar alla flygbaser och får
    vara kvar.
  - **Databasen:** migrationerna 0014 (åtkomstförfrågningar) och 0015
    (gästnotiser) hade aldrig körts. Deploynyckeln saknar D1 Edit, så
    steget hoppades tyst över. De kördes för hand 15 nov. Kommande
    migrationer måste också köras för hand tills nyckeln får D1 Edit.
  - **Gästräknare på Status** (Version 3.42).

- 2026-11-14: Värmekarta, steg 2 (Version 3.41).
  - **Platser:** vyn "Platser" ritar en punkt per ort. Orten hittas i
    händelsens egen text med Natural Earths ortslista
    (`webapp/public/forces/places.json`, byggd av
    `webapp/scripts/build_places.py`). En huvudstad räknas bara när texten
    säger "i/mot/vid".
  - **Utan ort:** ungefär hälften av händelserna har ingen ort och syns
    bara i landvyn.
  - **Kartan:** zoom och ett reglage med två handtag. Datumfälten följer
    reglaget och tvärtom.

- 2026-11-14: Värmekarta, steg 1 (Version 3.40). Fliken Karta är en riktig
  Europakarta där länderna färgas efter antal händelser, med från- och
  till-datum, snabbval och ett reglage som flyttar perioden. Ett tryck på ett
  land listar dess händelser med länk till händelsen och dess artiklar.

- 2026-11-05: Nattloggarna kontrollerade. ISW läste bedömningen 2 nov
  (6 förband) natten till 4 nov och bedömningen 4 nov (4 förband) 5 nov.
  FIRMS-nyckeln fungerar: 0–4 anfall kontrollerade per natt, inget med
  brand över normalnivån. Styrkeuppdateringen kl. 03 UTC 5 nov föll på 503
  hos huvudmodellen och kördes om 04:43 UTC utan fel. Bildjobbet 4 nov gav
  4 basbilder (plesetsk, pusjkin, severomorsk-3, sokol), alla public
  domain; granskade, alla visar ett flygfält eller flygplan och får vara
  kvar. De driftsätts av sig själva.
- 2026-11-04: Styrkor ser alla anfall i Ryssland och ockuperade områden
  (Version 3.18, hm-v3.33). Nattsökningen letade efter baserna med de
  svenska namnen ("Achtubinsk", "Voronezj", "Tichoretsk (719:e
  ammunitionsbasen)"), som engelska nyheter aldrig skriver; nu används
  engelsk stavning från det ryska namnet. Anfall mot raffinaderier,
  depåer, fabriker, hamnar m.m. utanför baslistan får plats via
  OpenStreetMap och kontrolleras med NASA FIRMS (3 km vid känt mål, 10 km
  när bara orten hittas). Varje anfall har en knapp till FIRMS satellitkarta
  för platsen och dagen. Rysslands anfall mot Ukraina kontrolleras inte med
  FIRMS: flygvapnet anger bara region.

- 2026-11-04: Anfallskartan visar 30 nätter löpande, alla valbara. Kaggle-
  datasetet uppdateras ungefär en gång i veckan (senast 31 okt), så
  nätterna efter dess senaste läses ur nyhetsrubriker som citerar
  flygvapnet (Google News, ingen rysk statsmedia), ett lite-anrop per natt
  högst, märkta preliminära (*) tills datasetet täcker dem. Första
  körningen: 1-3 nov. Nattens rapport kommer ut på morgonen, så natten
  till samma dag läses först nästa morgon. Lite-budgeten blir cirka
  16 av 20 per dygn.
- 2026-11-04: Alla tre trådkontroller den 3 nov föll på 503 hos
  huvudmodellen (före bytet till lite-modellen) men visades som "ok" på
  statussidan. Myndigheter hade inte uppdaterats sedan 2 nov (alla
  körningar föll på kvoten); 07:00-körningen 4 nov gick på lite-modellen
  och laddades upp. Ingen rapport finns för 3 nov.

- 2026-11-04: Appen tog inte emot några uppladdningar mellan 3 nov 21:51
  och 4 nov 07:20 UTC (401 invalid_jwt). `open_app.mjs` hade skapat
  Access-appen "Hotmonitor inloggning" (login, api/ingest/*, api/export/*)
  men dess AUD kom aldrig in i `ACCESS_AUD`. Båda AUD ligger nu i
  wrangler.jsonc och Workern är driftsatt. Morgonrapporten, kurserna och
  kartorna skickades om med det nya jobbet `repush` (inga modellanrop).
  Samma dag kördes `open_app.mjs --force` och den gamla Access-appen togs
  bort: appen är öppen för gäster (kontrollerat: läsvägarna svarar 200 som
  gäst utan e-postadresser och utan ryska rubriker eller länkar; admin 401;
  login, ingest och export bakom Access; jobbens uppladdning fungerar).
  `--force` behövdes för att Macen saknar CF_ACCESS_CLIENT_* i ~/.zshrc.

- 2026-11-03: Andra och tredje omgången av Styrkor (PR #1 och PR #2)
  mergade till main och driftsatta (hm-v3.29): grunddatabasen med 325 baser
  och 487 förband, ISW varje natt, statusens ålder, NASA FIRMS och
  bildjobbet. Repo-hemligheten `FIRMS_MAP_KEY` är inlagd.
- 2026-11-03: Appen är öppen för alla som gäst (Version 3.17, hm-v3.31).
  Gäster läser Idag, Arkiv, Ämnen, Karta, Styrkor, Narrativ och
  Myndigheter utan inloggning. Bedömarnas e-postadresser byts mot
  "Bedömare N", den ryska sidan i Narrativ visas bara som svenska
  sammanfattningar, svaren cachas en minut och sidan Om har AI-märkning.
  Bedöm, notiser och admin kräver fortfarande inloggning via `/login`.
  Detta ersätter förslaget om en hemlig gästlänk. Kräver driftsättning
  och ändrad Access, se `webapp/DEPLOY.md`, Version 3.17.
- 2026-11-03: Fliken Källor tar inte emot Telegram eller rysk statsmedia
  (Version 3.16, hm-v3.30). Workern svarar 422, även efter omdirigering;
  exporten till analysen och `src/news_sources.py` filtrerar bort sådana
  källor som redan finns. Kräver driftsättning av Workern.
- 2026-11-03: Huvudkvoten tog slut två gånger den 3 nov: 04:00-rapporten
  föll (mina manuella Styrkor-körningar kvällen före tog av samma
  kvotdygn) och Nato-briefen 17:00. Åtgärder: trådbevakningen går bara
  12:00 och 21:00 och på lite-modellen; ett anrop på huvudmodellen som
  möter slut kvot, eller överbelastning efter 2 omförsök (förr 6), byter
  till lite-modellen i stället för att falla. Narrativ och trådbevakningen
  byter åt andra hållet. Kör inga manuella Gemini-jobb på kvällen före en
  morgonrapport.
- 2026-11-03: Narrativ översätter på lite-modellen, max 60 per anrop;
  inlägg som modellen bedömer utanför ämnet tas bort ur appens databas.
  0 oöversatta ryska inlägg efter ändringen.

- 2026-11-02: Första dagliga bedömningen av handlingsalternativen
  granskad och rimlig. De markerade tecknen har källor: drönare över Rumänien
  är observerat, sabotage i Europa delvis. Sannolikheterna är stabila (hög,
  måttlig, låg), och kartan stämmer med texten.
- 2026-11-02: Första nattliga lägesbilden för Styrkor. Den föll på
  huvudkvoten och kördes om på flash-lite. Nu finns en reservmodell.
- 2026-11-02: Grunddatabasen, första omgången, sammanslagen och
  driftsatt (hm-v3.25): 255 baser, 383 förband, 132 vapensystem och 120
  bilder.
- 2026-11-02: Kartorna och bildförstoringen (hm-v3.26).

- 2026-11-01: Rysslands handlingsalternativ. Uppdateras varje dag efter
  morgonrapporten, 1 anrop. Den ryska sidan i Narrativ hålls utanför.

- 2026-11-01: Nato. En flik bredvid Svenska myndigheter, i samma Gemini-anrop
  (alternativ 1), översatt till svenska. Raden på Idag heter "Sverige och
  Nato".

- 2026-11-01: Svenska myndigheter. En rad på Idag och en egen sida, uppdateras
  kl. 07 och 17 (alternativ B). Mockupen finns på
  https://claude.ai/artifact/FMnaHUVGGBjyWZDTiD3rnd.
