# Guide-adgang på tværs af teams (1.7.2) - design

Oprettet: 2026-12-07. Gælder Guide Bibliotek og Knowledge Base, som deler samme adgangsmodel (`LIBRARIES` i `electron/libraryKeys.cjs`, `LIBRARY_KEYS` i `src/lib/libraryConfig.ts`).

## Hvorfor

Jacob oplever, at adgang til en guide i et andet team "ikke virker". De rigtige data på M: (læst 07.12) viser, hvad der sker:

- Flemming (SCT) søgte 03.12 om adgang til guides hos TCD, TRR og TSS. De blev godkendt 04.12 og udløb 06.12, fordi en godkendelse i dag kun gælder 2 døgn (`ACCESS_DAYS` i `src/lib/libraryAccess.ts`).
- 07.12 søgte han igen om "N950" og "Change password" hos TRR. Det samme mønster skete i oktober.
- Godkendelserne matcher ham korrekt (hjemmeteam SCT, rigtig e-mail). Backend-tjekket (`guideAccessIds` i `electron/guideGrants.cjs`) virker altså i de 2 døgn.

Derudover:

- Managere får ingen notifikation, når nogen søger om adgang. `buildHubNotificationItems` i `src/lib/hubNotifications.ts` kender slet ikke adgangsanmodninger, og det gælder både klokken og Windows-notifikationerne. Man ser kun anmodningen ved selv at åbne fanen "Guide-adgang" i Manager Panel.
- Den, der har søgt, får ingen besked om godkendelse eller afvisning. Listen i det andet teams fane i Guide Bibliotek opdaterer sig ikke, før man skifter fane.
- Når en godkendt guide åbnes, er `fileLoader` til `GuideViewer` udefineret, indtil `foreignLinkTargets` er hentet (effekten i `src/views/GuideLibrary.tsx` starter først, når fremviseren er åben). Billeder og Word-filer hentes derfor først fra brugerens eget team og fejler.
- Appen tjekker adgang ud fra det aktive team (`currentTeamCode`), mens serveren bruger hjemmeteamet (`actor.home.folderName`). For en manager, der står i en anden hub end sin egen, passer de to ikke sammen.

Jacob ønsker desuden, at et helt team kan søge om adgang til en guide i et andet team.

## Mål

1. En godkendt adgang virker, indtil en manager i det ejende team fjerner den.
2. Managere i det ejende team får en notifikation i klokken og i Windows, når nogen søger om adgang. Et klik åbner fanen "Guide-adgang".
3. Den, der har søgt, får en notifikation, når anmodningen er godkendt, afvist eller adgangen er fjernet.
4. Et team kan søge om læseadgang til en guide i et andet team. Alle i teamet kan sende anmodningen. Når den er godkendt, kan alle nuværende og fremtidige medlemmer af teamet læse guiden.
5. Guides, man har adgang til fra andre teams (personligt eller via teamet), vises i en sektion "Fra andre teams" i ens eget Guide Bibliotek og Knowledge Base. Hubert kan også svare ud fra dem.
6. Managere kan se, hvem der har adgang til deres teams guides, og fjerne adgangen.
7. En godkendt guide åbner med billeder og filer fra det rigtige team med det samme.
8. Appens adgangstjek bruger hjemmeteamet ligesom serveren.

## Ikke-mål

- Redigeringsadgang for andre teams. Det findes allerede som "delte guides" (`sharedWithTeamCodes`) og røres ikke.
- At guiden flyttes eller kopieres. Den bliver hos det ejende team.
- Forslag til ændringer og fejlrapporter i guides. Det er et separat emne, der brainstormes bagefter.
- Guide Admins som godkendere. Det er fortsat managere i det ejende team, der godkender (som i dag).

## Anti-mål

Det er en fiasko, selvom det teknisk virker, hvis:

- 1.7.0-klienter, der kører side om side med 1.7.2 på de samme filer, giver adgang til noget, der er afvist eller fjernet, eller går i stykker på de nye felter.
- En bruger kan læse indholdet af en guide, der ikke er givet adgang til (serverens allowlist i `teamReadPolicy.cjs` skal stadig være den eneste kilde til fuldt indhold).
- Managere får en byge af notifikationer for gamle anmodninger ved første opstart af 1.7.2.

## Begrænsninger

- Kollegerne kører 1.7.0 på de samme filer på M:, indtil 1.7.2 bliver lagt ud. Intet nyt dataformat uden en plan for side om side (`plans/development-1.7.2.md`).
- Krydsteam-skrivning er bevidst snævert afgrænset: en bruger kan kun oprette en anmodning i et andet teams `*-access-requests` via `submitRequest` i `teamReadPolicy.cjs`.
- Nye id'er laves med `newId`/`randomSuffix` fra `src/lib/utils.ts` eller `crypto.randomUUID()` i main, aldrig `Math.random()`.
- Tekster findes på da, en, fi og sv.

## Valgte løsning (A): udvid de eksisterende anmodninger

### Overvejede veje

| Vej | Hvad | Fordel | Ulempe |
|-----|------|--------|--------|
| **A (valgt)** | Anmodningerne bliver i `guide-access-requests`/`knowledge-access-requests` hos det ejende team. Hver række får et felt `scope`. En godkendelse får ingen `expiresAt`. "Fjern adgang" er en ny status `revoked`. | 1.7.0 forstår det allerede: en godkendelse uden `expiresAt` tæller som permanent, og `revoked` tæller som ingen adgang. Server, Hubert og filadgang genbruges. | I 1.7.0 får kun den, der søgte, adgang ved en team-godkendelse. Resten af teamet får adgang, når de kører 1.7.2. |
| B | En ny separat fil til team-adgang hos det ejende team. | Tydelig adskillelse. | Nyt dataformat på M:, flere steder i koden der skal kende det, og 1.7.0 ser slet ikke team-adgang. |
| C | Genbrug "delte guides" (`sharedWithTeamCodes`). | Findes allerede. | Giver redigeringsadgang og flytter guiden til `_shared`. Det er netop det, Jacob ikke ønsker. Droppet. |

Jacob valgte A.

### Datamodel

`GuideAccessRequest` (`src/lib/types.ts`) får disse valgfrie felter:

```ts
scope?: 'user' | 'team'        // undefined = 'user' (alle eksisterende rækker)
revokedBy?: string
revokedAt?: string
```

`ApprovalStatus` for adgangsanmodninger udvides med `'revoked'`.

- `requestingUserEmail` og `requestingUserName` udfyldes også på en team-anmodning: det er den person, der sendte den. Det er det, der gør, at 1.7.0 giver netop den person adgang.
- En godkendelse fra 1.7.2 skriver ingen `expiresAt`.
- Eksisterende rækker med `expiresAt` beholder deres udløb. En gammel 2-døgns godkendelse bliver ikke permanent med tilbagevirkende kraft. (Min beslutning: en manager godkendte dengang med 2 døgn for øje.)

### Hvem har adgang (én regel, delt af server, Hubert og app)

For en bruger med hjemmeteam H og en guide G i team T (T ≠ H):

- **Personlig adgang:** nyeste række for (G, brugerens e-mail, H) med `scope` `user` eller undefined er `approved` og ikke udløbet.
- **Team-adgang:** nyeste række for (G, H) med `scope: 'team'` er `approved` og ikke udløbet.
- Brugeren har adgang, hvis mindst én af de to gælder.

Personlige rækker og team-rækker afgør hver deres spor, så en ny personlig anmodning ikke ophæver en team-godkendelse og omvendt. Et team-afslag eller en fjernet team-adgang fjerner ikke en personlig godkendelse.

Reglen implementeres i `guideAccessIds` (`electron/guideGrants.cjs`) og spejles i `hasGuideLinkAccess` (`src/lib/guideLinks.ts`). Begge får de samme testcases, så de ikke glider fra hinanden.

### Server (`electron/teamReadPolicy.cjs`)

- `submitRequest` modtager `scope` fra input (`'user'` som standard, kun `'user' | 'team'` tilladt). Den sætter selv `requestingTeamCode`, e-mail, navn og tidspunkt som i dag.
  - Dublet-tjek for team: findes der allerede en `pending` team-række for (G, H), oprettes der ikke en ny.
  - Ingen ny anmodning, hvis der allerede er gyldig adgang af samme slags.
- `requests()` (det, en bruger må se af et andet teams anmodninger) returnerer egne personlige rækker plus alle team-rækker for brugerens hjemmeteam. Andre personers personlige rækker vises fortsat ikke.
- `guides()` bruger den nye regel, så fuldt indhold kun leveres, når adgang gælder. Allowlisten for katalogfelter er uændret.

### Hubert (`electron/assistantContext.cjs`)

`guidesFor` bruger allerede `guideAccessIds` med hjemmeteamet. Den får team-adgang gratis gennem den nye regel. `assistantKnowledge.cjs` linje 331 viser status for anmodninger og skal kunne vise `revoked` og team.

### Manager Panel, fanen "Guide-adgang" (`src/views/ManagerPanel.tsx`)

- Ventende anmodninger viser, om det er en person eller et helt team ("Hele SCT, sendt af Flemming Arlund").
- Ny sektion "Har adgang" pr. bibliotek: godkendte, ikke-udløbne rækker grupperet pr. guide, med person eller team og en knap "Fjern adgang". Fjern skriver `status: 'revoked'`, `revokedBy`, `revokedAt` via `upsertInKvArray` som i `reviewAccessRequest`.
- `reviewAccessRequest` (`src/lib/libraryAccess.ts`) skriver ikke længere `expiresAt`. `ACCESS_DAYS` fjernes.

### Guide Bibliotek og Knowledge Base (`src/views/GuideLibrary.tsx`)

- **Andet teams fane:** hver guide viser status for både personlig adgang og team-adgang:
  - Har adgang (personligt eller via teamet): knappen "Vis guide".
  - Har kun personlig adgang, og teamet har hverken adgang eller en ventende team-anmodning: "Vis guide" plus en sekundær knap "Anmod for hele teamet". (Min beslutning: ellers kan den, der allerede har adgang, aldrig søge på teamets vegne.)
  - Ingen adgang: "Anmod om adgang" med valget "Kun mig" eller "Hele mit team".
  - Ventende personlig eller team-anmodning vises som "Afventer" (med "Team" når det er en team-anmodning).
- **Hvilke teams er "andre":** både det aktive team og hjemmeteamet udelades fra fanerne for andre teams og fra "Fra andre teams". En manager, der står i en anden hub, skifter til sin egen hub for at se sit hjemmeteams guides. Serverens allowlist ændres ikke for dette. (Min beslutning: i dag vises hjemmeteamet som et fremmed team for en manager i en anden hub, hvor indholdet er skjult og en anmodning afvises af serveren.)
- **Sektion "Fra andre teams"** i eget bibliotek: alle guides fra andre teams, som brugeren har adgang til, med teamets navn som mærkat. Kun læsning. Hentes med `readTeamsKeys` (items + requests) for alle andre teams, ligesom `foreignLinkTargets` gør i dag, og deler gerne den hentning.
- **Åbning af en guide fra et andet team:** `fileLoader` bygges direkte ud fra teamets `folderName` i det øjeblik, guiden åbnes (`fileStorage.downloadFile(url, key => api.readTeamKey(folderName, key))`). Den må ikke afhænge af, at `foreignLinkTargets` er færdig.
- **Hjemmeteam:** adgangstjek i appen bruger hjemmeteamet. Det aktive team bruges fortsat til at vise "mit eget bibliotek". Hjemmeteamet kan findes via `listMyHubs()` (`home: true`) eller `lookupTeam(userEmail)`.
- Listen i det andet teams fane genindlæses, når anmodningsstatus ændres (se notifikationer nedenfor), så man ikke skal skifte fane.

### Notifikationer (`src/lib/hubNotifications.ts`, `src/hooks/useHubNotificationItems.ts`)

Ny `HubNotificationKind`: `'access'` (ikon fx `LockKey` i `NotificationCenter.tsx`).

**Til managere i det ejende team** (`isAdminOrManager` i det aktive team):

- Én notifikation pr. ventende række i det aktive teams `guide-access-requests` og `knowledge-access-requests`.
- Id: `access-request-${kind}-${request.id}`. Titel: "Anmodning om adgang til en guide" (og tilsvarende for Knowledge Base). Undertekst: guidens titel og hvem (person eller team).
- Mål: `{ view: 'manager', params: { tab: 'guide-access' } }`.
- Manager Panel læser anmodningerne med almindelig load (ikke `useKV`, se kommentaren i `ManagerPanel.tsx` om kapløb). Notifikationskilden må heller ikke skrive en standardværdi til nøglen.
- Ventende anmodninger vises i klokken, også dem der fandtes før 1.7.2, fordi de reelt venter på en afgørelse (07.12 er der 2 ventende i alt på M:). Windows-notifikationer vises kun for nye, fordi `diffNotifications` lægger en baseline ved login. (Min beslutning.)
- Managere med ekstra hubs: tæl ventende adgangsanmodninger med i `pending` i `listMyHubs` (`electron/main.cjs` omkring linje 1433), så de kan se, at der venter noget i en anden hub.

**Til den, der har søgt:**

- Appen henter jævnligt egne rækker fra alle andre teams via `readTeamsKeys` med requests-nøglerne. Forslag: ved opstart og hvert 5. minut, plus når Guide Bibliotek eller Knowledge Base åbnes.
- Én notifikation pr. række med `reviewedAt` eller `revokedAt` inden for de seneste 14 dage (samme vindue som links), hvor brugeren selv er afsender:
  - godkendt: "Du har fået adgang til «titel»" (team: "Dit team har fået adgang til «titel»"), mål: åbn guiden.
  - afvist: "Din anmodning om «titel» blev afvist".
  - fjernet: "Adgangen til «titel» er fjernet".
- En godkendelse, hvis adgang er udløbet siden (gamle 2-døgns godkendelser), giver ingen notifikation. (Min beslutning: ellers ville Flemming ved første opstart få "Du har fået adgang" for godkendelser fra 04.12, der ikke længere gælder.)
- Id: `access-decided-${request.id}-${status}`, så hver afgørelse giver én notifikation.
- `diffNotifications` sørger allerede for, at det, der findes ved login, ikke vises som nyt i Windows. Klokken viser dem, til de ryddes.
- Øvrige medlemmer af et team, der har fået team-adgang, får ingen notifikation. De ser guiden i "Fra andre teams". (Min beslutning: undgår støj hos folk, der ikke har bedt om noget.)

### Side om side med 1.7.0

| Situation | 1.7.0 | 1.7.2 |
|-----------|-------|-------|
| 1.7.2 godkender en personlig anmodning (ingen `expiresAt`) | Permanent adgang | Permanent adgang |
| 1.7.2 godkender en team-anmodning | Kun afsenderen får adgang | Hele teamet |
| 1.7.2 fjerner adgang (`revoked`) | Ingen adgang, rækken vises ikke som ventende | Ingen adgang |
| 1.7.0 godkender | 2 døgn | 2 døgn (rækken har `expiresAt`) |
| 1.7.0 Manager Panel ser en team-anmodning | Vises som en almindelig anmodning fra afsenderen | Vises som team-anmodning |

Ingen ny fil og ingen ændring af eksisterende felter. Kun nye valgfrie felter og en ny statusværdi.

## Overladt til den, der bygger

- Præcis placering og udseende af "Fra andre teams" og "Har adgang", inden for appens eksisterende komponenter.
- Om hentningen til "Fra andre teams", link-mål og notifikationer deles i én hook eller holdes adskilt, så længe der ikke laves unødige ekstra læsninger mod M:.
- Præcist interval for at hente egne afgørelser (omkring 5 minutter).
- Tekster på alle fire sprog.

## Test

- Node-tests for `guideAccessIds` og `teamReadPolicy` (personlig, team, begge, `revoked`, udløbet, nyeste række vinder pr. spor, dublet-tjek for team, `requests()` viser team-rækker men ikke andres personlige rækker).
- Vitest for `hasGuideLinkAccess` med samme cases, `reviewAccessRequest` uden `expiresAt`, en ny funktion til at fjerne adgang og `buildHubNotificationItems` for de nye notifikationer.
- Afprøvning i hånden med to brugere i to teams på en lokal kopi af M:-data: anmod, notifikation hos manager, godkend, notifikation hos afsender, åbn guide med billeder, fjern adgang.
