# Arbetsflöde-admin – StreamBIM-widget

Adminverktyg för projektets arbetsflöden i StreamBIM:

- **Överblick:** alla arbetsflöden med förvald ansvarig, antal ärenden, ärenden per status och kopplade grupper.
- **Behörigheter:** en matris med grupper och arbetsflöden. Filtrera på grupp ("vad får grupp X göra?"), användare (direkt och via grupper) eller arbetsflöde ("vem får göra vad i flöde Y?").
- **Grupper:** medlemmar, deras roll i projektet och gruppens behörigheter.
- **Redigering:** projektadmin och högre kan klicka i matrisen. Ändringarna samlas i ett utkast och visas före/efter. De skrivs till StreamBIM först efter en bekräftelse. Andra roller ser en skrivskyddad vy.
- **Logg och export:** varje sparad ändring loggas (vem, när, vad, resultat). Allt kan exporteras till Excel (behörigheter, arbetsflöden, medlemmar, logg) eller CSV.
- **Diagnostik:** läser och visar StreamBIM:s råa svar, för att verifiera endpoints och fältnamn. Den skriver aldrig.

Widgeten är statisk (HTML och JavaScript, inget byggsteg, inga beroenden) och körs på GitHub Pages.

## Vad StreamBIM:s API stödjer

| Behov | Stöd | Källa och status |
|---|---|---|
| Anropa REST-API:t som inloggad användare | ✅ `makeApiRequest({ url, method, body })` i widget-API:t | Officiell README för streambim-widget-api |
| Lista arbetsflöden | ✅ `GET /project-{id}/api/v1/v2/workflows` | n8n-nodes-streambim, **inte verifierat i Test 1** |
| Läsa och ändra ett arbetsflöde | ⚠️ `GET`/`PATCH /workflows/{id}` finns | n8n-nodes-streambim. **Fälten för behörigheter är odokumenterade**, se nedan |
| Grupper | ✅ `GET /groups` | n8n-nodes-streambim, inte verifierat |
| Användare i en grupp | ✅ `GET /users?filter[groups]=["id"]` | n8n-nodes-streambim, inte verifierat |
| Min roll i projektet | ✅ `GET /project-members/{projekt}-{e-post}` → `privilege-level` (20 = projektadmin) | n8n-nodes-streambim, inte verifierat |
| Ärenden per arbetsflöde och status | ✅ `GET /topics?filter[workflow]=…`, `GET /topic-statuses` | n8n-nodes-streambim, inte verifierat |
| **Vilket fält som håller vilken behörighet** | ❌ **odokumenterat** | Måste läsas ur ett riktigt arbetsflöde (fliken Diagnostik) |
| **`PATCH` via `makeApiRequest`** | ❓ README nämner bara GET, POST, PUT och DELETE | Verifieras i Test 1 innan skrivning slås på |
| Steg per arbetsflöde | ❌ finns inte | StreamBIM:s arbetsflöden har inga egna steg. Status är gemensam för projektet och behörigheter gäller hela flödet |
| Behörighet per handling: se, skapa, redigera | ⚠️ inte separat | StreamBIM har en rättighet, *Allmän åtkomst*, som omfattar se, skapa och redigera |
| Ändra gruppmedlemskap | – | Ingår inte i widgeten, eftersom det inte efterfrågades |
| Delad ändringslogg | ❌ ingen lämplig plats i API:t | Loggen sparas i adminens webbläsare och följer med i exporten (vald lösning) |

Behörigheterna i StreamBIM ([Creating workflows – step by step](https://guide.streambim.com/hc/en-us/articles/115004446874)) och hur de heter i widgeten:

| StreamBIM | Widgeten | Kort |
|---|---|---|
| General access | Allmän åtkomst (se, skapa, redigera) | Allm |
| Can set assignee and deadline | Tilldela | Tilld |
| Can be set as assignee | Kan bli ansvarig (ger läsrätt) | Ansv |
| Can comment | Kommentera (ger läsrätt) | Komm |
| Can set as done | Godkänna (klar) | Klar |
| Can close | Stänga (ger inte rätt att markera klar) | Stäng |
| The workflow can be edited by | Redigera flödet | Red |

Sökvägarna kommer från [n8n-nodes-streambim](https://github.com/byggstyrning/n8n-nodes-streambim) och från [streambim-widget-api](https://github.com/streambim/streambim-widget-api), som använder prefixet `/pgw`. Båda varianterna står i `config/api.json` och widgeten använder den som svarar.

## Säkerhetsspärrar för skrivning

Widgeten skriver till StreamBIM bara när **alla** följande villkor är uppfyllda:

1. `config/settings.json` → `write.enabled` är `true`. Standard är `false`.
2. Projektet finns i `write.allowedProjectIds`. Bara `5364` (Test 1, Sweco) står där.
3. Alla behörighetsfält är verifierade i `config/api.json` → `permissionFields`. Fält som widgeten gissat räcker inte.
4. Användaren är projektadmin eller högre (`editMinLevel`: 20).
5. Användaren har granskat före/efter och kryssat i bekräftelsen.

Efter varje sparning läses arbetsflödet tillbaka och jämförs med utkastet. Om StreamBIM visar något annat loggas det, och ändringen räknas inte som sparad.

## Filstruktur

```
index.html                  sidan som StreamBIM laddar (ingen vidarebefordran, då fastnar anslutningen)
css/app.css                 mörkt tema i smal panel, ljust i helskärm
js/app.js                   UI: flikar, matris, granskning, logg, export, diagnostik
js/model.js                 datamodell och regler (utkast, före/efter, matris), rena funktioner
js/jsonapi.js               JSON:API ↔ datamodell, hittar behörighetsfält, bygger PATCH-kroppen
js/api/streambim.js         API-lagret: alla anrop, spärrar och diagnostik
js/api/transport.js         live: StreamBIM.API.makeApiRequest
js/api/mock.js              demo: låtsas-StreamBIM med samma adresser och påhittade data
js/log.js                   ändringslogg (localStorage)
js/xlsx.js                  egen .xlsx-export utan beroenden (från Filter-widgeten)
config/api.json             endpoints och behörighetsfält, byts här utan att röra koden
config/settings.json        version, skrivspärrar, testprojekt, rollgräns
lib/                        streambim-widget-api v3.0.0 (MIT)
tests/                      tester med node
```

## Datamodell

```
Arbetsflöde  { id, name, description, type, defaultAssignee, permissions: { [behörighet]: Principal[] } }
Grupp        { id, name, memberIds: e-post[] }
Användare    { email, name, level }            level = privilege-level (10 användare, 15 workflows admin, 20 projektadmin …)
Principal    'g:<grupp-id>' | 'u:<e-post>'     StreamBIM kan ge rättigheter till grupper och enskilda användare
Behörighet   general | assign | assignee | comment | done | close | edit
Utkast       { [arbetsflödes-id]: { [behörighet]: Principal[] } }   bara ändrade, med önskat läge
Ändring      { arbetsflöde, behörighet, före, efter, tillagda, borttagna }
Loggrad      { tid, av, projekt, arbetsflöde, behörighet, grupp/användare, ändring, resultat }
```

## Prova och testa

Demoläge: `index.html?mock=1`, eller `?mock=1&roll=anvandare` för den skrivskyddade vyn. Demoläget startar också automatiskt när sidan inte är inbäddad i StreamBIM. Det använder samma API-lager som live, mot en låtsas-server med påhittade personer (`example.com`).

```
python -m http.server 8000      → http://localhost:8000/?mock=1
npm test                        (eller: node tests/model.test.mjs, node tests/api.test.mjs, node tests/xlsx.test.mjs)
```

## Första körning i Test 1, Sweco

1. Öppna widgeten i Test 1, Sweco och gå till fliken **Diagnostik**. Klicka på **Kör diagnostik**. Den läser bara.
2. Kontrollera:
   - vilken bassökväg som svarar (`/pgw/...` eller `/project-...`);
   - att grupper, medlemmar, din roll och ärenden läses;
   - tabellen **Fält i arbetsflödet**: vilka relationer som finns och vad widgeten föreslår.
3. Klicka på **Ladda ner rapport** och skicka den för analys. Lägg den inte publikt, eftersom den innehåller namn och e-postadresser.
4. Jämför med samma arbetsflöde i StreamBIM:s inställningar. Fyll sedan i `permissionFields` i `config/api.json` med de riktiga fältnamnen.
5. Skrivning testas först efter ditt uttryckliga godkännande: `write.enabled: true`, bara i Test 1. Gör en ändring och kontrollera den i StreamBIM:s inställningar.

Fram till dess fungerar widgeten som en skrivskyddad överblick. Ett utkast kan exporteras till CSV och läggas in för hand i StreamBIM.

## Publicering

Widgeten ligger kvar i samma repo och på samma adress som Mitt område, så StreamBIM behöver ingen ny adress:

1. Pusha till `main`. GitHub Pages (Settings → Pages → Deploy from branch → `main` / root) publicerar på 1–2 minuter.
2. Adressen är `https://darvid9916.github.io/streambim-mitt-omrade/`.
3. Be StreamBIM:s support (support@rendra.io) byta widgetens **visningsnamn** från "Mitt område" till "Arbetsflöde-admin". Namn och adress registreras av dem, inte i projektet.
4. Ladda om StreamBIM med Ctrl+F5. GitHub Pages låter webbläsaren cacha i 10 minuter.

Lägg aldrig lösenord, token eller riktiga e-postadresser i repot, eftersom GitHub Pages är publikt. Widgeten behöver inga sådana: alla anrop görs med användarens egen inloggning i StreamBIM.

## Licenser

- streambim-widget-api: MIT (Rendra AS)
- Övrig kod: skriven för det här projektet
