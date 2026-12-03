# Arbetsregler för Hotmonitor

- **Varje ny eller ändrad funktion i appen** får en rad, eller en uppdaterad
  text, i `webapp/public/features.js` med dagens datum i `added`. Det är den
  raden som tänder knappen "N nya funktioner", förhandsvisningen på Idag och
  siffran på Mer. En ändrad titel eller text visas igen för alla.
- Lägg samtidigt en post i `RELEASE_NOTES` i `webapp/public/app.js` och ett
  avsnitt i `webapp/CONTRACT.md`. Höj versionen i `webapp/public/sw.js` så att
  appen hämtar den nya koden.
- Repot är publikt: inga e-postadresser, nycklar eller tokens i filer.
- Rysk statsmedia och Telegram får inte användas som nyhetskällor i analysen.
- Gemini körs på gratisnivån: huvudmodellen har bara 20 anrop per dygn.
- **Veckoorienteringen** (`#/veckorapport`, `src/brief.py`, `webapp/src/brief.js`): när en ny
  funktion läggs till, fråga användaren om dess resultat ska kunna väljas in i
  veckoorienteringens PDF. Ska de det: lägg till ett avsnitt i `briefSource`, `SECTION_KEYS`,
  `BRIEF_SECTIONS` i app.js och `SECTION_LABEL`/`PAGE2` i brief.py.
