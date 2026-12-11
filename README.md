# Arbetsflöde Admin – StreamBIM-widget

Adminverktyg för projektets arbetsflöden i StreamBIM:

- **Överblick:** alla arbetsflöden med förvald ansvarig, antal ärenden, ärenden per status, grupper med behörighet och personer som kan redigera flödet.
- **Gruppbehörigheter:** en matris med grupper och arbetsflöden för de sju ärendebehörigheterna (Allmän, Tilldela, Ansvarig, Kommentera, Stänga, Prioritet, Kostnad). **De ges bara till grupper.** Filtrera på grupp ("vad får grupp X göra?"), person (vad hen får via sina grupper) eller arbetsflöde ("vilka grupper får göra vad i flöde Y?").
- **Redigera flöde:** vilka personer som får redigera varje arbetsflöde (mall och behörigheter). **Den rätten ges bara till enskilda personer**, aldrig till grupper.
- **Checklistor:** för varje checklista vilka grupper som **Kan se checklistans status** och **Kan fylla i checklistan**, och vilka personer som är **checklistans redaktörer**, som under Redigera checklista i StreamBIM. Ändras här på samma sätt.
- **Sök genom att skriva:** filtren (grupp/person, arbetsflöde) och fälten för att lägga till grupper och personer är sökbara: skriv en del av namnet och välj i listan eller tryck Enter. Varje flik har ett eget sökfält, och fältet behåller markören medan man skriver.
- **Grupper:** medlemmar, deras roll i projektet och gruppens behörigheter. Projektadmin kan **skapa grupper** och **lägga till och ta bort personer** i grupper.
- **Åtkomst:** bara projektadmin och högre kan öppna widgeten, om inte en projektadmin släppt in fler via två StreamBIM-grupper (se nedan). Andra ser bara ett meddelande om att de saknar åtkomst.
- **Redigering:** projektadmin och högre kan ändra behörigheter och gruppmedlemmar. Medlemmar i gruppen "Arbetsflöde_Admin_redigera" kan ändra behörigheter men inte gruppmedlemmar. Ändringarna samlas i ett utkast och visas före/efter. De skrivs till StreamBIM först efter en bekräftelse.
- **Logg och export:** loggen visar ändringar av arbetsflödena, både de som sparats i widgeten (vem, när, vad, resultat) och de som gjorts **direkt i StreamBIM** (upptäckta genom jämförelse, se nedan). Gruppmedlemskap som ändrats i widgeten loggas också. Loggen filtreras med ett sökfält (alla ord måste finnas i raden), knappar för källa (Ändrat i StreamBIM, Sparat i widgeten, Gruppmedlemmar, med antal) och tid (Idag, 7 dagar, 30 dagar). Klick på ett arbetsflöde, en behörighet eller ett namn i tabellen söker på det. Allt kan exporteras till Excel (behörigheter, arbetsflöden, medlemmar, logg) eller CSV.

Widgeten är statisk (HTML och JavaScript, inget byggsteg, inga beroenden) och körs på GitHub Pages.

## Vad StreamBIM:s API stödjer

Verifierat i Test 1, Sweco, 2026-12-01 (bara läsning, med en diagnostikflik som togs bort 2026-12-08):

| Behov | Stöd | Status |
|---|---|---|
| Anropa REST-API:t som inloggad användare | ✅ `makeApiRequest({ url, method, body })` | Fungerar. Sökvägen är `/project-{id}/api/v1/v2`; `/pgw/...` ger en HTML-sida |
| Lista arbetsflöden | ✅ `GET /workflows?filter[accessible]=true` | Verifierat (11 i Test 1) |
| Läsa ett arbetsflöde med behörigheter | ✅ `GET /workflows/{id}` | Verifierat, fälten i tabellen nedan |
| **Ändra behörigheter** | ❓ `PATCH /workflows/{id}` | **Inte provat.** README för widget-API:t nämner bara GET, POST, PUT och DELETE. Provas i Test 1 först efter godkännande |
| Grupper | ✅ `GET /groups` | Verifierat (11 i Test 1). Varje grupp har relationen `group-members`, och attributen `is-read-only` och `is-imported` |
| Användare i en grupp | ✅ `GET /users?filter[groups]=["id"]` | Anropet fungerar; används nu bara som reserv |
| Alla användare och gruppmedlemskap | ❓ `GET /users`, `GET /group-members` | Så läser StreamBIM:s egen app (`store.findAll`). Ett medlemskap = `{ group, user, is-admin }`. **Inte provat i Test 1 ännu** |
| **Skapa grupp** | ✅ `POST /groups` med `name`, `description`, `organization` | Verifierat i Test 1 2026-12-08: svarar 200 med den nya gruppen, och StreamBIM sätter @ före namnet (`Arbetsflöde_Admin_se` → `@Arbetsflöde_Admin_se`). Gruppen får inga medlemmar, så widgeten lägger sedan till den som skapade den som gruppadmin (`POST /group-members` med `is-admin: true`, svarade också 200). Namn med mellanslag ger 400 `groupNameIllegal`, så mellanslag görs om till understreck. Widgeten läser ändå om grupplistan och kontrollerar |
| **Lägga till / ta bort person i grupp** | ❓ `POST /group-members`, `DELETE /group-members/{id}` | Som StreamBIM:s app (`rendrao/components/edit-group`). Svaren är 201/204, som `makeApiRequest` inte släpper igenom, så widgeten läser alltid tillbaka och kontrollerar. **Inte provat** |
| Min roll i projektet | ✅ `GET /project-members/{projekt}-{e-post}` → `privilege-level` | Verifierat (20 = projektadmin) |
| Ärendestatusar | ✅ `GET /topic-statuses` | Verifierat: 4 statusar med engelska namn (t.ex. `open`), visas på svenska |
| Ärenden per arbetsflöde | ✅ `GET /topics?filter[workflow]=…` → `meta.total` | Anropet fungerar; provat på ett flöde utan ärenden |
| Steg per arbetsflöde | ❌ finns inte | Status är gemensam för projektet och behörigheter gäller hela flödet |
| Se, skapa, redigera var för sig | ⚠️ inte separat | Ingår alla i `general-access` |
| **Godkänna (sätta som klar)** | ❌ **ingen egen lista i API:t** | StreamBIM:s guide nämner "Can set as done", men arbetsflödet har inget sådant fält i API:t. Visas därför inte i matrisen |
| Historik för arbetsflöden | ❌ finns inte i StreamBIM:s app | Ingen audit-/historikresurs används av appen (`rendrao-*.js`, 2026-12-02). Några gissade historikadresser provades utan träff |
| Delad ändringslogg | ❌ ingen lämplig plats i API:t | Loggen sparas i adminens webbläsare och följer med i exporten |

Behörighetsfälten i ett arbetsflöde (`config/api.json` → `permissionFields`). I StreamBIM:s datamodell (`rendrao/models/workflow`) är de sju ärendebehörigheterna listor med **grupper** och `editors` en lista med **användare**. Widgeten följer samma uppdelning: den ger aldrig en grupp rätt att redigera flödet eller en person en ärendebehörighet. En äldre post av fel slag (om API:t någon gång har fått en) visas i rött och kan bara tas bort.

| StreamBIM-fält | Widgeten | Kort | Ges till |
|---|---|---|---|
| `general-access` | Allmän åtkomst (se, skapa, redigera) | Allm | grupper |
| `can-edit-assigned-to-and-due-date` | Tilldela (ansvarig och tidsfrist) | Tilld | grupper |
| `can-be-assigned` | Kan bli ansvarig | Ansv | grupper |
| `can-comment` | Kommentera | Komm | grupper |
| `can-close` | Stänga | Stäng | grupper |
| `can-set-priority` | Sätta prioritet | Prio | grupper |
| `can-set-cost` | Sätta kostnad | Kost | grupper |
| `editors` | Redigera flödet | Red | personer |

## Checklistor

StreamBIM lagrar en checklistas åtkomst i ett eget arbetsflöde (`workflow-type: checklist`) som checklistan pekar på (`relationships.workflow`). I StreamBIM:s datamodell (`rendrao/models/checklist`) är redaktörerna `workflow.editors`, Kan se checklistans status `workflow.generalAccess` och Kan fylla i checklistan `workflow.canBeAssigned`. StreamBIM:s egen app sparar dem med `workflow.save()`, så widgeten skriver dem med samma PATCH som för arbetsflöden, med samma utkast, granskning, omläsning och logg. Checklistorna läses som appen gör (`/checklists?filter[isDraft]=false&filter[onWagon]=false&filter[skipStatuses]=true`) och deras arbetsflöden med `/workflows/{id}`. Checklistornas arbetsflöden har tomt namn; widgeten visar checklistans namn.

## Du själv som redigerare

StreamBIM lägger alltid till den inloggade sist i listan över redigerare (och checklistans redaktörer), även om personen inte har rätten (Test 1, 2026-12-07: en redigerare som tagits bort av en annan användare syntes fortfarande för sig själv, men inte för andra). Därför:

- ändringar som gäller din egen redigerarrätt kan aldrig upptäckas från ditt konto, men andra användare ser dem;
- widgeten märker din egen post "(du · visas alltid)" när du bara står en gång och sist. Står du två gånger, eller inte sist, har du rätten på riktigt och posten märks "(du)";
- när widgeten sparar skickas bara de redigerare som verkligen är sparade, aldrig den inloggade som StreamBIM lagt till sist. Annars blev man redigerare på riktigt bara av att spara något annat (upptäckt vid provsparning i Test 1, 2026-12-07; StreamBIM:s egen app gör likadant). Kontrollen efter sparningen jämför också med de sparade redigerarna;
- där du har rätten på riktigt ("(du)") kan du ta bort dig själv. Där du bara visas finns inget att ta bort.

## Gruppmedlemmar

Under fliken Grupper kan projektadmin skapa grupper (**+ Ny grupp**) och lägga till och ta bort personer. En ny grupp skapas direkt i StreamBIM, utan utkastet, eftersom en tom grupp utan behörigheter inte ändrar något för någon. Den som skapar gruppen blir gruppadmin, som i StreamBIM, och gruppen loggas. Namn som redan finns stoppas (jämförs utan hänsyn till versaler, @, mellanslag, understreck och bindestreck).

Personer läggs till och tas bort via samma utkast som behörigheterna och sparas efter granskning. Regler, som i StreamBIM:s egen app:

- skrivskyddade och importerade grupper (`is-read-only`, `is-imported`) kan inte ändras här;
- en grupp måste ha minst en gruppadmin kvar;
- nya medlemmar läggs till som vanliga medlemmar (`is-admin: false`).

Efter varje tillägg eller borttagning läses gruppens medlemmar om, och bara det StreamBIM visar räknas som sparat.

## Logg: ändringar gjorda direkt i StreamBIM

StreamBIM har ingen historik för arbetsflöden som widgeten kan läsa. Widgeten sparar därför en ögonblicksbild av alla arbetsflöden (behörigheter, redigerare, namn, beskrivning, förvald ansvarig, titelmall, tidsfrist, kostnad, etiketter, prioritet, klassificeringar, logotyp, utan position, avisering) i webbläsaren, och jämför när den startar, automatiskt var 60:e sekund medan den är öppen (`watchSeconds` i `config/settings.json`), när fliken blir synlig igen och när man klickar **Leta efter ändringar i StreamBIM nu**. En ruta överst talar om när någon annan har ändrat något. Har man ett osparat utkast läses flödena inte om förrän utkastet sparats eller ångrats, så att utkastet inte skriver över den andras ändring. Fliken Logg visar när den senast kontrollerade, om kontrollen misslyckades och om webbläsarens lagring fungerar. Skillnader loggas med källan "StreamBIM":

- vem som gjorde ändringen syns inte;
- tiden är ett intervall: ändrat efter förra kontrollen, upptäckt vid den här;
- widgetens egna sparningar tas in i ögonblicksbilden direkt, så de loggas inte två gånger;
- ett arbetsflöde som inte kunde läsas helt jämförs inte, för att undvika falska ändringar;
- arbetsflöden och checklistornas åtkomst bevakas, inte ärenden, gruppmedlemskap som ändrats i StreamBIM eller annat;
- ändringar av din egen redigerarrätt syns inte (se Du själv som redigerare).

Loggen och ögonblicksbilden finns i den webbläsare där widgeten öppnas. Bevakningen startar första gången widgeten öppnas i en webbläsare. Om webbläsaren blockerar lagring för inbäddade sidor (vanligt när tredjepartscookies är blockerade) visar fliken Logg en varning: då finns jämförelsebilden bara kvar tills sidan laddas om. Tillåt cookies och webbplatsdata för `darvid9916.github.io` för att det ska fungera mellan besöken.

## Vem får öppna widgeten

| Vem | Åtkomst |
|---|---|
| Projektadmin, kundadmin, ägare (`editMinLevel` = 20) | Alltid full åtkomst |
| Medlem i gruppen **Arbetsflöde_Admin_redigera** | Se allt och ändra behörigheter i arbetsflöden och checklistor. Inte gruppmedlemmar |
| Medlem i gruppen **Arbetsflöde_Admin_se** | Se allt, skrivskyddat |
| Alla andra | Bara ett meddelande om att de saknar åtkomst. Widgeten läser då inte grupper, arbetsflöden eller ärenden |

- Grupperna skapas av en projektadmin, antingen med knapparna **Skapa …** i fliken Grupper eller i StreamBIM:s gruppinställningar. Namnen jämförs utan hänsyn till versaler, inledande @, mellanslag, understreck och bindestreck, så `@Arbetsflöde_Admin_se` och `Arbetsflöde Admin – se` räknas som samma grupp. StreamBIM tillåter inte mellanslag i gruppnamn (400 `groupNameIllegal`, provat i Test 1 2026-12-08), så widgeten gör om mellanslag till understreck när den skapar en grupp. Namnen står under `access` i `config/settings.json`. Saknas grupperna har bara projektadmin åtkomst.
- Medlemmar läggs till och tas bort i fliken **Grupper** (bara projektadmin), där åtkomstgrupperna står först. De visas inte bland grupperna som kan få behörigheter, och de ger ingen behörighet i StreamBIM.
- StreamBIM avgör ändå vad ett konto får spara. Om en medlem i "redigera" saknar rätten i StreamBIM visas sparningen som misslyckad. Det är inte provat i StreamBIM ännu.
- Spärren sitter i widgeten och är ingen säkerhetsgräns: koden är publik, och den som kan anropa StreamBIM:s API själv kan läsa det kontot har rätt till. Widgeten ger aldrig någon mer behörighet än StreamBIM gör. Att dölja widgeten helt i StreamBIM:s meny för vissa roller är en fråga för StreamBIM:s support.

## Säkerhetsspärrar för skrivning

Widgeten skriver till StreamBIM bara när **alla** följande villkor är uppfyllda:

1. `config/settings.json` → `write.enabled` är `true`. Påslagen 2026-12-03 med användarens godkännande, för att prova i Test 1. Sätt `false` för att stänga av.
2. Projektet finns i `write.allowedProjectIds`. Bara `5364` (Test 1, Sweco) står där.
3. Alla behörighetsfält är verifierade i `config/api.json` → `permissionFields` (klart 2026-12-01). Fält som widgeten gissat räcker inte.
4. Användaren är projektadmin eller högre (`editMinLevel`: 20).
5. Användaren har granskat före/efter och kryssat i bekräftelsen.

Samma spärrar gäller gruppmedlemmar och nya grupper (utom villkor 3 och 5: en ny grupp skapas med en egen knapp). Efter varje sparning läses arbetsflödet eller gruppen tillbaka och jämförs med utkastet. Om StreamBIM visar något annat loggas det, och ändringen räknas inte som sparad. `makeApiRequest` släpper bara igenom HTTP 200, så ett fel från själva anropet tolkas inte som misslyckat förrän omläsningen visat det.

## Filstruktur

```
index.html                  sidan som StreamBIM laddar (ingen vidarebefordran, då fastnar anslutningen)
css/app.css                 mörkt tema i smal panel, ljust i helskärm
js/app.js                   UI: flikar, matris, granskning, logg, export
js/model.js                 datamodell och regler (utkast, före/efter, matris), rena funktioner
js/jsonapi.js               JSON:API ↔ datamodell, hittar behörighetsfält, bygger PATCH-kroppen
js/api/streambim.js         API-lagret: alla anrop och spärrar
js/api/transport.js         live: StreamBIM.API.makeApiRequest
js/api/mock.js              demo: låtsas-StreamBIM med samma adresser och påhittade data
js/log.js                   ändringslogg och ögonblicksbild för att upptäcka ändringar i StreamBIM (localStorage)
js/xlsx.js                  egen .xlsx-export utan beroenden (från Filter-widgeten)
config/api.json             endpoints och behörighetsfält, byts här utan att röra koden
config/settings.json        version, skrivspärrar, testprojekt, rollgräns
lib/                        streambim-widget-api v3.0.0 (MIT)
tests/                      tester med node
```

## Datamodell

```
Arbetsflöde  { id, name, description, type, defaultAssignee, permissions: { [behörighet]: Principal[] } }
Grupp        { id, name, memberIds: användar-id[], adminIds, memberships: { [användar-id]: group-member-id }, readOnly, imported }
Användare    { id, email, name, level }        id = användarens id i StreamBIM (normalt e-post)
Principal    'g:<grupp-id>' | 'u:<användar-id>'
Behörighet   general | assign | assignee | comment | close | priority | cost   → grupper
             edit                                                              → personer
Utkast       { [arbetsflödes-id]: { [behörighet]: Principal[] } }   bara ändrade, med önskat läge
Medlemsutkast { [grupp-id]: användar-id[] }                         bara ändrade grupper, med önskad medlemslista
Ändring      { arbetsflöde, behörighet, före, efter, tillagda, borttagna }
Ögonblicksbild { at, workflows: { [id]: { name, description, defaultAssignee, permissions } } }
Loggrad      { tid, källa (Widget/StreamBIM), av, projekt, arbetsflöde/grupp, behörighet/fält, grupp/användare, ändring, resultat }
```

## Prova och testa

Demoläge: `index.html?mock=1` (projektadmin). Övriga åtkomstnivåer: `?mock=1&roll=redigerare` (med i "redigera"), `?mock=1&roll=anvandare` (med i "se", skrivskyddat) och `?mock=1&roll=ingen` (ingen åtkomst). `&atkomst=saknas` startar demon utan åtkomstgrupperna, så att de kan skapas där. Under Logg finns en demoknapp som ändrar något i låtsas-StreamBIM, så att man kan se hur en ändring gjord direkt i StreamBIM loggas. Demoläget startar också automatiskt när sidan inte är inbäddad i StreamBIM. Det använder samma API-lager som live, mot en låtsas-server med påhittade personer (`example.com`).

```
python -m http.server 8000      → http://localhost:8000/?mock=1
npm test                        (eller: node tests/model.test.mjs, node tests/api.test.mjs, node tests/xlsx.test.mjs)
```

## Första körning i ett nytt projekt

1. Behörighetsfälten i `config/api.json` (`permissionFields`) är verifierade i Test 1, Sweco. Om StreamBIM byter fältnamn visar widgeten en varning och stänger av skrivning; fyll då i de nya namnen där.
2. Skrivning görs bara i projekten under `allowedProjectIds` i `config/settings.json`, och bara efter bekräftelse i granskningsdialogen.

## Publicering

Widgeten ligger kvar i samma repo och på samma adress som när den hette Arbetsflöde Admin, så StreamBIM behöver ingen ny adress:

1. Pusha till `main`. GitHub Pages (Settings → Pages → Deploy from branch → `main` / root) publicerar på 1–2 minuter.
2. Adressen är `https://darvid9916.github.io/streambim-mitt-omrade/`.
3. Be StreamBIM:s support (support@rendra.io) byta widgetens **visningsnamn** från "Arbetsflöde Admin" till "Arbetsflöde Admin". Namn och adress registreras av dem, inte i projektet.
4. Ladda om StreamBIM med Ctrl+F5. GitHub Pages låter webbläsaren cacha i 10 minuter.

Lägg aldrig lösenord, token eller riktiga e-postadresser i repot, eftersom GitHub Pages är publikt. Widgeten behöver inga sådana: alla anrop görs med användarens egen inloggning i StreamBIM.

## Licenser

- streambim-widget-api: MIT (Rendra AS)
- Övrig kod: skriven för det här projektet
