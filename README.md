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

Verifierat med fliken Diagnostik i Test 1, Sweco, 2026-12-01 (bara läsning):

| Behov | Stöd | Status |
|---|---|---|
| Anropa REST-API:t som inloggad användare | ✅ `makeApiRequest({ url, method, body })` | Fungerar. Sökvägen är `/project-{id}/api/v1/v2`; `/pgw/...` ger en HTML-sida |
| Lista arbetsflöden | ✅ `GET /workflows?filter[accessible]=true` | Verifierat (11 i Test 1) |
| Läsa ett arbetsflöde med behörigheter | ✅ `GET /workflows/{id}` | Verifierat, fälten i tabellen nedan |
| **Ändra behörigheter** | ❓ `PATCH /workflows/{id}` | **Inte provat.** README för widget-API:t nämner bara GET, POST, PUT och DELETE. Provas i Test 1 först efter godkännande |
| Grupper | ✅ `GET /groups` | Verifierat (11 i Test 1). Varje grupp har relationen `group-members` |
| Användare i en grupp | ✅ `GET /users?filter[groups]=["id"]` | Anropet fungerar; ännu bara provat på en tom grupp |
| Min roll i projektet | ✅ `GET /project-members/{projekt}-{e-post}` → `privilege-level` | Verifierat (20 = projektadmin) |
| Ärendestatusar | ✅ `GET /topic-statuses` | Verifierat: 4 statusar med engelska namn (t.ex. `open`), visas på svenska |
| Ärenden per arbetsflöde | ✅ `GET /topics?filter[workflow]=…` → `meta.total` | Anropet fungerar; provat på ett flöde utan ärenden |
| Steg per arbetsflöde | ❌ finns inte | Status är gemensam för projektet och behörigheter gäller hela flödet |
| Se, skapa, redigera var för sig | ⚠️ inte separat | Ingår alla i `general-access` |
| **Godkänna (sätta som klar)** | ❌ **ingen egen lista i API:t** | StreamBIM:s guide nämner "Can set as done", men arbetsflödet har inget sådant fält i API:t. Visas därför inte i matrisen |
| Delad ändringslogg | ❌ ingen lämplig plats i API:t | Loggen sparas i adminens webbläsare och följer med i exporten |

Behörighetsfälten i ett arbetsflöde (`config/api.json` → `permissionFields`). Varje fält kan innehålla både grupper (`groups`) och användare (`users`):

| StreamBIM-fält | Widgeten | Kort |
|---|---|---|
| `general-access` | Allmän åtkomst (se, skapa, redigera) | Allm |
| `can-edit-assigned-to-and-due-date` | Tilldela (ansvarig och tidsfrist) | Tilld |
| `can-be-assigned` | Kan bli ansvarig | Ansv |
| `can-comment` | Kommentera | Komm |
| `can-close` | Stänga | Stäng |
| `can-set-priority` | Sätta prioritet | Prio |
| `can-set-cost` | Sätta kostnad | Kost |
| `editors` | Redigera flödet | Red |

## Säkerhetsspärrar för skrivning

Widgeten skriver till StreamBIM bara när **alla** följande villkor är uppfyllda:

1. `config/settings.json` → `write.enabled` är `true`. Standard är `false`.
2. Projektet finns i `write.allowedProjectIds`. Bara `5364` (Test 1, Sweco) står där.
3. Alla behörighetsfält är verifierade i `config/api.json` → `permissionFields` (klart 2026-12-01). Fält som widgeten gissat räcker inte.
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
Behörighet   general | assign | assignee | comment | close | priority | cost | edit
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
