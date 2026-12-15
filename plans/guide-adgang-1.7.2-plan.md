# Guide-adgang på tværs af teams (1.7.2) - implementeringsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Mål:** En godkendt adgang til en guide i et andet team virker, indtil den fjernes. Managere og ansøgere får notifikationer, og et helt team kan søge om læseadgang.

**Arkitektur:** Udvid de eksisterende rækker i `guide-access-requests`/`knowledge-access-requests` hos det ejende team med `scope` og status `revoked` (vej A). Én adgangsregel bor i `electron/guideGrants.cjs` (server og Hubert) og spejles i `src/lib/libraryAccess.ts` (app) med samme testcases. Notifikationer går gennem `buildHubNotificationItems`, så klokke og Windows følger med.

**Teknik:** Electron (main i CommonJS, `node:test`), React + TypeScript (Vitest), KV-store på M:.

**Spec:** [guide-adgang-1.7.2-design.md](./guide-adgang-1.7.2-design.md)

## Globale krav

- Arbejd i `C:\Supply Chain Tools\Supply Chain Hub\Supply-Chain-Hub 1.7.2` på grenen `develop/1.7.2`. Commit lokalt efter hver opgave. Ingen push, build eller release.
- `npm.ps1` er blokeret: brug `npm.cmd`/`npx.cmd`.
- Intet nyt dataformat: kun valgfrie felter `scope?: 'user' | 'team'`, `revokedBy?: string`, `revokedAt?: string` og statusværdien `'revoked'`. Ingen ny KV-nøgle.
- En godkendelse fra 1.7.2 skriver ingen `expiresAt`. Eksisterende `expiresAt` respekteres fortsat.
- Personligt spor og team-spor afgøres hver for sig (nyeste række pr. spor vinder). Adgang = mindst ét spor er `approved` og ikke udløbet.
- Nye id'er: `newId`/`randomSuffix` (`src/lib/utils.ts`) eller `crypto.randomUUID()` i main. Aldrig `Math.random()`.
- Alle nye tekster på da, en, fi og sv. Brugerrettede tekster bruger ikke tankestreger som bindeled.
- Notifikations-id'er: `access-request-${kind}-${request.id}` (manager) og `access-decided-${request.id}-${status}` (ansøger). `kind` er `'guides' | 'knowledge'`.
- Hent egne afgørelser hvert 5. minut: `ACCESS_POLL_MS = 5 * 60 * 1000`.
- Testdata er syntetiske (`@example.test`). Ingen rigtige navne eller M:-data i tests.

## Review-fokus

1. **1.7.0 og 1.7.2 på samme fil:** en `revoked`- eller `rejected`-række må aldrig give adgang i nogen af de to versioner, og en team-række uden `scope` hos en 1.7.0-læser giver kun afsenderen adgang. Testes i opgave 1.
2. **Personlig anmodning efter team-godkendelse (og omvendt):** en ny `pending` personlig række må ikke ophæve teamets godkendelse. Testes i opgave 1 og 3.
3. **E-mail med store bogstaver:** `USER@example.test` skal matche `user@example.test` i alle tjek, også i appens statusvisning (i dag sammenligner `getMyRequestForGuide` uden normalisering). Testes i opgave 3.
4. **Første opstart af 1.7.2:** gamle udløbne godkendelser giver ingen "du har fået adgang"-notifikation, og en afgørelse ældre end 14 dage vises ikke. Testes i opgave 4.
5. **Guide fjernet eller omdøbt efter anmodningen:** rækker for en guide, der ikke længere findes, vises ikke under "Har adgang" og giver ingen fejl. Testes i opgave 7.

---

## Fase 1 - adgangsregel og server

### Opgave 1: Én adgangsregel med personligt spor og team-spor

**Filer:**
- Ændr: `electron/guideGrants.cjs`
- Test: `electron/guideGrants.test.cjs`

**Grænseflader:**
- Producerer: `guideAccessIds(rows, email, homeFolder, now = Date.now()): Set<string>` (samme signatur, ny regel), `isActiveGrant(row, now): boolean` (status `approved` og ikke udløbet, ugyldig `expiresAt` = udløbet), `countWaitingAccessRequests(rows, dismissedIds: Set<string>, kind): number` (rækker med `status === 'pending'`, hvis `access-request-${kind}-${id}` ikke er i `dismissedIds`).

- [x] **Step 1: Skriv de fejlende tests** i `guideGrants.test.cjs` (bevar de eksisterende):
  - `team grant gives every member of the home team access`: række `{ ...grant, scope: 'team', requestingUserEmail: 'colleague@example.test' }` → `read(...)` er `['g']`.
  - `team grant for another team gives nothing`: samme med `requestingTeamCode: 'B'` → `[]`.
  - `a newer personal pending request does not cancel a team approval`: `[teamApproved, { ...grant, status: 'pending', requestedAt: '2026-09-03T00:00:00Z' }]` → `['g']`.
  - `a revoked row ends access on its own track only`: personlig `revoked` nyere end personlig `approved` → `[]`. Team `revoked` + personlig `approved` → `['g']`.
  - `an approval without expiresAt is permanent`: `{ ...grant, expiresAt: undefined }` med `now` år 2030 → `['g']`.
  - `countWaitingAccessRequests skips dismissed and decided rows`: 3 rækker (pending, pending dismissed, approved) → `1`.
- [x] **Step 2: Kør** `node --test electron/guideGrants.test.cjs`. Forventet: de nye tests FEJLER.
- [x] **Step 3: Implementér** i `guideGrants.cjs`. Spor-nøgle pr. række: `team` når `row.scope === 'team'` og `requestingTeamCode === homeFolder`; `user` når `scope` er undefined/`'user'`, e-mailen matcher (normaliseret) og `requestingTeamCode === homeFolder`. Nyeste `requestedAt` pr. (guideId, spor) vinder, lige tider afgøres af den sidste i arrayet (som i dag). Eksportér de tre funktioner.
- [x] **Step 4: Kør** `node --test electron/guideGrants.test.cjs electron/teamReadPolicy.test.cjs electron/assistantKnowledge.test.cjs electron/assistantWorker.test.cjs`. Forventet: PASS.
- [x] **Step 5: Commit** `Support team scope and revocation in guide access rule`.

### Opgave 2: Server tager imod team-anmodninger og viser teamets rækker

**Filer:**
- Ændr: `electron/teamReadPolicy.cjs` (`requests`, `submitRequest`)
- Test: `electron/teamReadPolicy.test.cjs`

**Grænseflader:**
- Forbruger: `guideAccessIds`, `isActiveGrant` fra opgave 1.
- Producerer: `submitRequest(actor, folder, input: { guideId: string; scope?: 'user' | 'team' }, kind)` returnerer brugerens synlige rækker (egne personlige + hjemmeteamets team-rækker). `readTeam(actor, folder, '<kind>-access-requests')` returnerer det samme udsnit.

- [x] **Step 1: Skriv de fejlende tests:**
  - Erstat `request lists disclose only the authenticated account and home team` med `request lists show my own rows and my home team's team rows, but no one else's personal rows`: rækker `[f.request, foreign personal (other@example.test, A), teamRow (scope team, other@example.test, A), teamRowOtherTeam (scope team, B)]` → `[f.request, teamRow]`.
  - `team request is stored with scope team and is not duplicated while pending`: `submitRequest(f.actor, 'B', { guideId: 'g1', scope: 'team' })` to gange → én række med `scope: 'team'`, `requestingTeamCode: 'A'`, `requestingUserEmail: f.actor.email`.
  - `a pending team request from a colleague blocks a duplicate team request`: forudsæt team-række fra `other@example.test` (A, pending), kald med `scope: 'team'` → stadig én team-række.
  - `scope other than user or team is refused`: `{ guideId: 'g1', scope: 'admin' }` → kaster `AUTH_FORBIDDEN`.
  - `no new request when the same track already has access`: personlig `approved` uden `expiresAt` + ny personlig anmodning → ingen ny række. Personlig `approved` + team-anmodning → ny team-række oprettes.
  - `team grant unlocks content and files for a colleague`: `f.other.set('guide-access-requests', [{ ...f.request, scope: 'team', requestingUserEmail: 'colleague@example.test' }])` → `content === 'SECRET BODY'` og `file_image_chunk_0` kan læses.
- [x] **Step 2: Kør** `node --test electron/teamReadPolicy.test.cjs`. Forventet: de nye tests FEJLER.
- [x] **Step 3: Implementér.** `scope` normaliseres til `'user'` når undefined, ellers kun `'user' | 'team'`. Team-rækker gemmes med `scope: 'team'`; personlige rækker får `scope: 'user'`. Dublet-tjek pr. spor: pending eller aktiv adgang (via `isActiveGrant`) på samme spor → ingen ny række.
- [x] **Step 4: Kør** `node --test electron/teamReadPolicy.test.cjs electron/guideGrants.test.cjs`. Forventet: PASS.
- [x] **Step 5: Commit** `Accept team access requests and show the team's rows`.

### Opgave 3: Appens typer og regel følger serveren

**Filer:**
- Ændr: `src/lib/types.ts` (`ApprovalStatus` for adgang, `GuideAccessRequest`, kommentaren om 2 dage), `src/lib/libraryAccess.ts`, `src/lib/guideLinks.ts` (`hasGuideLinkAccess`)
- Test: `src/lib/libraryAccess.test.ts`, `src/lib/guideLinks.test.ts`

**Grænseflader:**
- Producerer i `libraryAccess.ts`:
  - `type AccessScope = 'user' | 'team'`, `type AccessRequestStatus = ApprovalStatus | 'revoked'` (`GuideAccessRequest.status` får typen `AccessRequestStatus`; `ApprovalStatus` til ferie ændres ikke).
  - `isActiveAccessRow(row, now = Date.now()): boolean` (samme som `isActiveGrant` i opgave 1)
  - `hasLibraryAccess(rows, guideId, userEmail, homeTeamCode, now = Date.now()): boolean`
  - `libraryAccessState(rows, guideId, userEmail, homeTeamCode, now = Date.now()): { hasAccess: boolean; personal?: GuideAccessRequest; team?: GuideAccessRequest }` (nyeste række pr. spor, udløbne godkendelser tæller som ingen række)
  - `activeAccessGrants(rows, now = Date.now()): GuideAccessRequest[]` (seneste række pr. (guideId, spor, team, e-mail ved personligt spor), kun aktive)
  - `reviewAccessRequest(kind, request, status, reviewerEmail, now)` uden `expiresAt`
  - `revokeAccess(kind, request, reviewerEmail, now = Date.now()): Promise<void>` skriver `status: 'revoked'`, `revokedBy`, `revokedAt`
  - `submitAccessRequest`-input får `scope`
- `hasGuideLinkAccess` kalder `hasLibraryAccess`.

- [x] **Step 1: Skriv de fejlende tests:**
  - `libraryAccess.test.ts`: omdøb `approves a knowledge request for two days...` til `approves a knowledge request without an expiry` og forvent `expiresAt` undefined. Ny `revokes access with who and when`: `revokeAccess('guides', approved, 'manager@example.test', now)` → række `{ status: 'revoked', revokedBy: 'manager@example.test', revokedAt: '2026-10-06T10:00:00.000Z' }`.
  - `libraryAccess.test.ts` `describe('access rule')`: samme seks cases som opgave 1 Step 1 mod `hasLibraryAccess`, plus `libraryAccessState matches e-mail case-insensitively` (`USER@example.test`) og `libraryAccessState reports personal pending and team approved separately`.
  - `activeAccessGrants drops revoked, expired and superseded rows`.
  - `guideLinks.test.ts`: `team approval grants link access` med `scope: 'team'` og en kollegas e-mail.
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/libraryAccess.test.ts src/lib/guideLinks.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér** reglen identisk med opgave 1 og fjern `ACCESS_DAYS`.
- [x] **Step 4: Kør** samme kommando og `npx.cmd tsc -b`. Forventet: PASS og 0 fejl.
- [x] **Step 5: Commit** `Mirror the access rule in the app and make approvals permanent`.

## Fase 2 - notifikationer

### Opgave 4: Notifikationer i klokken og Windows

**Filer:**
- Ændr: `src/lib/hubNotifications.ts`, `src/components/NotificationCenter.tsx` (ikon `LockKey` for `'access'`)
- Test: `src/lib/hubNotifications.test.ts`

**Grænseflader:**
- Forbruger: `GuideAccessRequest`, `AccessRequestStatus` og `isActiveAccessRow` fra opgave 3 (en godkendt afgørelse giver kun notifikation, når `isActiveAccessRow(request, now)` er sand).
- Producerer: `HubNotificationKind` får `'access'`. `HubNotificationInput` får:
  - `accessRequests?: { guides: readonly GuideAccessRequest[]; knowledge: readonly GuideAccessRequest[] }` (aktivt teams rækker, kun brugt når `isAdminOrManager`)
  - `myAccessDecisions?: ReadonlyArray<{ kind: LibraryKind; teamCode: string; request: GuideAccessRequest }>`

- [x] **Step 1: Skriv de fejlende tests:**
  - `managers get one item per pending access request`: 2 pending + 1 approved i `guides`, 1 pending i `knowledge` → 3 items, id `access-request-guides-<id>` osv., `target` `{ view: 'manager', params: { tab: 'guide-access' } }`. Undertekst for team-række indeholder `requestingTeamCode`.
  - `non-managers never see access requests`: samme input med `isAdminOrManager: false` → 0 items af kind `access`.
  - `the requester is told about approval, rejection and revocation`: tre egne rækker med `reviewedAt`/`revokedAt` inden for 14 dage → ids `access-decided-<id>-approved|rejected|revoked`.
  - `an approval whose access has since expired gives no notification` (Review-fokus 4): `approved` med `expiresAt` før `NOW` → intet item.
  - `decisions older than 14 days are not shown`.
  - `decisions on a colleague's team request are not shown to me`: team-række med en anden `requestingUserEmail` → intet item.
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/hubNotifications.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér** item-bygning. Godkendt-item: mål `{ view: kind === 'knowledge' ? 'knowledge' : 'guides', params: { itemId: request.guideId } }`. Afvist/fjernet: samme view uden `itemId`. Tekster fra designet på fire sprog.
- [x] **Step 4: Kør** samme kommando og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Notify managers and requesters about guide access`.

### Opgave 5: Hent anmodninger og afgørelser til notifikationerne

**Filer:**
- Opret: `src/hooks/useLibraryAccessFeed.ts`
- Ændr: `src/hooks/useHubNotificationItems.ts`, `src/contexts/HubNotificationsContext.tsx` (`EMPTY`)
- Test: `src/hooks/useLibraryAccessFeed.test.ts`

**Grænseflader:**
- Forbruger: `HubNotificationInput.accessRequests`/`myAccessDecisions` fra opgave 4, `window.electronRegistry.readTeamsKeys`, `listMyHubs`, `listTeams`.
- Producerer: `useLibraryAccessFeed(userEmail: string, isManager: boolean): { accessRequests: HubNotificationInput['accessRequests']; myAccessDecisions: HubNotificationInput['myAccessDecisions']; revision: number; refresh(): void }`. `isManager` er hookens eksisterende `isAdminOrManager`. `HubNotificationsValue` får `access: { revision: number; refresh(): void }`, så Guide Bibliotek og Manager Panel kan reagere på og udløse en ny hentning.

- [x] **Step 1: Skriv de fejlende tests** (renderHook med stubbet `window.kv` og `window.electronRegistry`):
  - `reads the active team's requests without writing a default` (ingen `kv.set`/`kv.update`).
  - `reads my rows from every team except my home team in one readTeamsKeys call` (stub `listMyHubs` med `home: true` for `A`; forvent ét kald med alle andre teams og nøglerne `['guide-access-requests', 'knowledge-access-requests']`).
  - `polls again after ACCESS_POLL_MS and bumps revision only when rows change` (fake timers).
- [x] **Step 2: Kør** `npx.cmd vitest run src/hooks/useLibraryAccessFeed.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér.** Managerrækker hentes med `window.kv.get` (aldrig `useKV`, se kommentaren i `ManagerPanel.tsx`), egne rækker med ét `readTeamsKeys`-kald. Begge ved mount, hvert `ACCESS_POLL_MS` og ved `refresh()`. `myAccessDecisions` er de rækker, hvor `requestingUserEmail` (normaliseret) er brugerens. Fejl ved læsning beholder sidste svar og logges med `console.error`.
- [x] **Step 4: Kør** samme test, `npx.cmd vitest run src/lib/hubNotifications.test.ts` og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Load access requests and decisions for notifications`.

### Opgave 6: Ventende adgangsanmodninger tæller med i hub-oversigten

**Filer:**
- Ændr: `electron/main.cjs` (`registry:list-my-hubs`, omkring linje 1433)

**Grænseflader:**
- Forbruger: `countWaitingAccessRequests` fra opgave 1 (testet der).

- [x] **Step 1: Implementér:** for hver hub, hvor brugeren er manager, læs `guide-access-requests` og `knowledge-access-requests` i samme `Promise.all` og læg `countWaitingAccessRequests(rows, dismissedIds, kind)` til `pending`.
- [x] **Step 2: Kør** `node --test electron/guideGrants.test.cjs` og `node --check electron/main.cjs`. Forventet: PASS.
- [x] **Step 3: Commit** `Count waiting access requests in the hub overview`.

## Fase 3 - skærmene

### Opgave 7: Manager Panel viser team-anmodninger og hvem der har adgang

**Filer:**
- Ændr: `src/views/ManagerPanel.tsx` (fanen `guide-access`), `src/lib/translations.ts` (`managerPanel.guideAccessRequests`, `managerPanel.knowledgeAccessRequests`)
- Test: `src/lib/libraryAccess.test.ts`

**Grænseflader:**
- Forbruger: `activeAccessGrants`, `revokeAccess` fra opgave 3 og `useHubNotifications().access.refresh()` fra opgave 5 (kaldes efter godkend, afvis og fjern, så klokken følger med med det samme).
- Producerer: `groupGrantsByGuide(grants, guides: readonly { id: string; title: string }[]): Array<{ guideId: string; title: string; grants: GuideAccessRequest[] }>` i `libraryAccess.ts` (springer rækker over, hvis guiden ikke findes).

- [x] **Step 1: Skriv den fejlende test** `groupGrantsByGuide skips grants for guides that no longer exist` (Review-fokus 5) og `uses the current guide title, not the title stored on the request`.
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/libraryAccess.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér** `groupGrantsByGuide` og UI: ventende rækker viser "Hele <team>, sendt af <navn>" for `scope: 'team'`. Ny sektion "Har adgang" pr. bibliotek med "Fjern adgang" (optimistisk som `handleReviewLibraryAccessRequest`, rul tilbage ved fejl). Guidelisten læses fra `guides`/`knowledge-articles` i det aktive team. Tekster på fire sprog.
- [x] **Step 4: Kør** samme test og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Show team requests and current access in Manager Panel`.

### Opgave 8: Andet teams fane i Guide Bibliotek og Knowledge Base

**Filer:**
- Ændr: `src/views/GuideLibrary.tsx` (teamliste, `loadOtherTeamGuides`, `handleRequestAccess`, `getMyRequestForGuide`, knapper, `GuideViewer`-`fileLoader`), `src/lib/translations.ts` (`guideLibrary.accessRequest`), `src/lib/electronRegistryBridge.ts` (input-typen til `submit*AccessRequest`)

**Grænseflader:**
- Forbruger: `libraryAccessState` fra opgave 3, `useHubNotifications().access` fra opgave 5.

- [x] **Step 1: Implementér hjemmeteamet:** hent `listMyHubs()` sammen med `listTeams()`/`getCurrentTeam()`. `homeTeamCode` bruges i alle adgangstjek (`foreignLinkTargets`, statusvisning). Fanerne for andre teams udelader både det aktive team og hjemmeteamet.
- [x] **Step 2: Implementér status og knapper** ud fra `libraryAccessState(otherTeamRequests, guide.id, userEmail, homeTeamCode)`: "Vis guide" ved adgang; "Anmod for hele teamet" som ekstra knap, når kun personlig adgang findes og teamet hverken har adgang eller en ventende anmodning; ellers en knap med valget "Kun mig" / "Hele mit team" (dropdown-menu fra `@/components/ui`); "Afventer" eller "Afventer (team)". `handleRequestAccess(guide, scope)` sender `scope`. Fjern `getMyRequestForGuide`.
- [x] **Step 3: Implementér genindlæsning:** `loadOtherTeamGuides` kører også, når `access.revision` ændres.
- [x] **Step 4: Ret fileLoader:** gem `viewTeamCode` når en guide åbnes fra et andet team, og giv `GuideViewer` `fileLoader={url => fileStorage.downloadFile(url, key => api.readTeamKey(viewTeamCode, key))}` direkte (memoiseret pr. team), uden at slå op i `linkTargets`.
- [x] **Step 5: Kør** `npx.cmd tsc -b` og `npx.cmd vitest run src/lib src/views`. Forventet: PASS.
- [x] **Step 6: Commit** `Fix other-team guide access and add team requests`.

### Opgave 9: Sektionen "Fra andre teams" i eget bibliotek

**Filer:**
- Ændr: `src/views/GuideLibrary.tsx`, `src/lib/translations.ts` (`guideLibrary.fromOtherTeams`)

**Grænseflader:**
- Forbruger: hentningen i `foreignLinkTargets`-effekten. Den flyttes ud af betingelsen `dialogOpen || viewerOpen`, så den også kører, når biblioteket vises, og genbruges af sektionen og link-mål (én `readTeamsKeys` for alle andre teams, items + requests).

- [x] **Step 1: Implementér** sektionen under egne guides: kort med titel, kategori og teamets navn som mærkat, kun "Vis guide". Åbning bruger fileLoaderen fra opgave 8 Step 4. Søgefeltet filtrerer også denne sektion. Sektionen vises ikke, når den er tom.
- [x] **Step 2: Kør** `npx.cmd tsc -b` og `npx.cmd vitest run src/lib src/views`. Forventet: PASS.
- [x] **Step 3: Commit** `Show guides from other teams in the own library`.

### Opgave 10: Hubert kender team-adgang og fjernet adgang

**Filer:**
- Ændr: `electron/assistantKnowledge.cjs` (linje 331: vis `scope` og `revoked`)
- Test: `electron/assistantKnowledge.test.cjs`

- [x] **Step 1: Skriv den fejlende test** `a team grant lets every home-team member use the guide, and revocation removes it` ved siden af `expired external guide grants...`: `stores.TWO['guide-access-requests'] = [{ id: 'team', guideId: 'outside', requestingUserEmail: 'colleague@test', requestingTeamCode: 'ONE', scope: 'team', status: 'approved', requestedAt: '2026-12-01T00:00:00Z' }]` → kilden `outside` findes. Tilføj en nyere `revoked` team-række → `api.getGuide` kaster `/ikke adgang/`.
- [x] **Step 2: Kør** `node --test electron/assistantKnowledge.test.cjs`. Forventet: den nye test PASSER allerede for adgangen via opgave 1. Fejler den, ret `assistantContext.cjs`.
- [x] **Step 3: Implementér** visning af team og `revoked` i statusteksten på linje 331.
- [x] **Step 4: Kør** `node --test electron/assistant*.test.cjs`. Forventet: PASS.
- [x] **Step 5: Commit** `Let Hubert use team grants and show revoked access`.

## Fase 4 - samlet kontrol

- [x] **Fuld test:** `npx.cmd tsc -b`, `node --test --test-concurrency=4 electron/*.test.cjs`, `npx.cmd vitest run`. Forventet: 0 fejl. Den kendte `assistantWorker`-timeout ved første kørsel køres igen, før den regnes som fejl.
  - Resultat 07.12: tsc 0 fejl, node 1341/1341, vitest 1961 bestået (1 sprunget over).
- [ ] **Afprøvning i hånden** med dev-profilen (`TCD_HUB_USER_DATA_DIR`) mod en lokal kopi af M:-data, to brugere i to teams: anmod (person og team), notifikation hos manager i klokke og Windows, godkend, notifikation hos ansøger, listen opdaterer sig, guiden åbner med billeder og Word-fil, "Fra andre teams" viser den, fjern adgang, notifikation om fjernet adgang.
- [ ] **Side om side:** åbn de samme testdata i 1.7.0 og bekræft tabellen i designet (permanent personlig adgang, team-række giver kun afsenderen adgang, `revoked` giver ingen adgang og vises ikke som ventende).
- [x] **Changelog** for 1.7.2 i `src/lib/changelog.ts` (changelogen er kun på dansk, så fire danske linjer).
- [x] **Opdater** `plans/development-1.7.2.md` fase 2 med resultatet.
- [ ] **Rest fra den samlede review:** Huberts vejledning `guide-access` (`electron/assistantAppGuide.cjs:232` og `electron/assistantAppGuideI18n.cjs:47, 240, 421`) siger stadig, at en guide-administrator behandler anmodningen, og nævner ikke "Kun mig"/"Hele mit team" eller "Fra andre teams".
