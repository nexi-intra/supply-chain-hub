# Fejlmeldinger og forslag i guides (1.7.2) - implementeringsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Mål:** Alle, der kan læse en guide, kan melde en fejl eller foreslå en ændring. Den ansvarlige (eller Guide Admins og managere) får besked og kan rette via normalt review eller afvise. Afsenderen får svar.

**Arkitektur:** En ny tjeneste `electron/guideFeedback.cjs` efter samme mønster som `electron/links.cjs`. Den bruger én nøgle `guide-feedback` i `_shared`-storen, `operationId` på hver kommando, compare-and-set og en `guide-feedback:changed`-udsendelse. Appen får en bro (`window.electronGuideFeedback`), en hook, notifikationer, et flag pr. trin i fremviseren, en sektion i "Review og kladder" og en kobling til review-flowet via `feedbackIds`.

**Teknik:** Electron (main i CommonJS, `node:test`), React + TypeScript (Vitest).

**Spec:** [guide-fejlmeldinger-1.7.2-design.md](./guide-fejlmeldinger-1.7.2-design.md)

## Globale krav

- Arbejd i `C:\Supply Chain Tools\Supply Chain Hub\Supply-Chain-Hub 1.7.2` på `develop/1.7.2`. Commit lokalt efter hver opgave. Ingen push, build eller release.
- `npm.ps1` er blokeret: brug `npm.cmd`/`npx.cmd`.
- Nøgle: `guide-feedback` i `_shared`. IPC: `guide-feedback:snapshot`, `guide-feedback:command`, udsendelse `guide-feedback:changed`. Bro: `window.electronGuideFeedback`.
- Typer (spec "Datamodel"): `FeedbackType = 'wrong' | 'unclear' | 'suggestion'`, `FeedbackStatus = 'open' | 'in-review' | 'fixed' | 'rejected'`, `library: 'guides' | 'knowledge'`, felter præcis som i spec plus `reviewTeamCode?`.
- Grænser: `comment`, `proposedText`, `quote` og `stepText` højst 2.000 tegn. Mindst én af `comment`/`proposedText`. `rejectReason` 1 til 500 tegn. Højst 5 åbne sager pr. person pr. guide. Lukkede sager slettes 180 dage efter `resolvedAt`.
- Fejlkoder: `FEEDBACK_INVALID`, `FEEDBACK_FORBIDDEN`, `FEEDBACK_NOT_FOUND`, `FEEDBACK_LIMIT`, `FEEDBACK_STATE`, `FEEDBACK_CONFLICT`, `FEEDBACK_OPERATION_CONFLICT`, `FEEDBACK_UNAVAILABLE`.
- Notifikations-id'er: `feedback-${id}` (modtager) og `feedback-decided-${id}-${status}` (afsender). Ny `HubNotificationKind`: `'feedback'`.
- 1.7.0 må ikke påvirkes: kun den nye nøgle og det valgfrie felt `feedbackIds?: string[]` på `GuideReviewRequest`.
- Nye id'er: `crypto.randomUUID()` i main, `newId` i appen. Aldrig `Math.random()`.
- Tekster på da, en, fi og sv. Ingen tankestreger (– eller —) som bindeled i brugerrettet tekst.
- Testdata er syntetiske (`@example.test`).

## Review-fokus

1. **Læseadgang ved oprettelse:** en bruger uden adgang til guiden (ikke eget team, ikke i `sharedWithTeamCodes`, ingen aktiv grant) får `FEEDBACK_FORBIDDEN`, også når den rigtige `guideId` er kendt. Testes i opgave 1.
2. **Hvem må behandle:** en almindelig kollega i det ejende team, der hverken er ansvarlig, Guide Admin eller manager, kan ikke afvise, starte eller lukke en sag. Testes i opgave 2.
3. **Guiden ændret efter fejlmeldingen:** trinnet er slettet, eller titlen er ændret. Sagen vises stadig med det gemte `stepText`/`guideTitle`, og "Ret guiden" virker uden fejl. Testes i opgave 2 og 6.
4. **Review trukket tilbage til kladde og sendt igen:** sagen forbliver `in-review` og bliver `fixed` ved godkendelse. Testes i opgave 2.
5. **Sletning af en bruger:** `reporterEmail`, `reporterName` og `resolvedBy` bliver pseudonymiseret. Testes i opgave 3.

---

## Fase 1 - tjenesten

### Opgave 1: Oprettelse, læseadgang og snapshot

**Filer:**
- Opret: `electron/guideFeedback.cjs`
- Test: `electron/guideFeedback.test.cjs`

**Grænseflader:**
- Producerer: `createGuideFeedbackService({ getStore, readTeamKey, readSharedKey, listTeams, now = Date.now, makeId = crypto.randomUUID, onChanged })` returnerer `{ snapshot(actor), command(actor, input) }`, samt `module.exports = { createGuideFeedbackService, KEY }`.
  - `getStore()` giver `_shared`-storen (`getAsync`, `updateAsync` med `compareAndSet`).
  - `readTeamKey(folderName, key)` og `readSharedKey(key)` læser uden cache.
  - `actor` er auth-aktøren: `{ email, userId, home: { folderName }, homeRole, teams: Array<{ folderName }> }`.
- Data i nøglen: `{ items: GuideFeedback[], operations: Array<{ id, actorEmail, fingerprint, at, feedbackId }> }`, ligesom `links.cjs`.
- I denne opgave: `command` med `type: 'create'` og `snapshot`, hvor `toHandle` er en tom liste. Opgave 2 tilføjer resten.

- [x] **Step 1: Skriv de fejlende tests** (fixture med midlertidig mappe og `createStore`, som i `teamReadPolicy.test.cjs`; teams `A` og `B`; guide `g1` med sektion/trin `s1`/`t1` hos `B`):
  - `a colleague in the owning team can report a step; identity, title, version and step text come from the guide`. Input forsøger at forfalske `reporterEmail`, `guideTitle` og `stepText`, men de gemte værdier kommer fra aktøren og guiden.
  - `a reader with an approved grant can report; a reader without access gets FEEDBACK_FORBIDDEN` (Review-fokus 1). Grant via `guide-access-requests` hos `B`.
  - `a shared guide can be reported by a member of a participating team` (`readSharedKey('shared-guides')`, `ownerTeamCode: '_shared'`).
  - `a Word guide report needs a quote and no step` (`preserveWordLayout: true`). `stepId` afvises med `FEEDBACK_INVALID`.
  - `limits: comment/proposedText 2000, one of them required, proposedText only for suggestion, at most 5 open per person per guide` (den 6. giver `FEEDBACK_LIMIT`).
  - `the same operationId twice returns the same item and stores one row` og `a reused operationId with other content gives FEEDBACK_OPERATION_CONFLICT`.
  - `snapshot.mine lists only my own items` (en andens sag i samme guide vises ikke).
- [x] **Step 2: Kør** `node --test electron/guideFeedback.test.cjs`. Forventet: FAIL (modulet findes ikke).
- [x] **Step 3: Implementér** efter mønstret i `links.cjs`: `normalizeCommand`, `readData`, retry-løkke med `compareAndSet`, operations-log (højst 500) og `onChanged([KEY])` efter skrivning. Læseadgang:
  - `ownerTeamCode` er i `actor.teams`, eller
  - delt guide hvor `sharedWithTeamCodes` overlapper `actor.teams`, eller
  - `guideAccessIds(rows, actor.email, actor.home.folderName, now()).has(guideId)` fra `./guideGrants.cjs`.
- [x] **Step 4: Kør** samme kommando. Forventet: PASS.
- [x] **Step 5: Commit** `Add the guide feedback service with reporting and read access`.

### Opgave 2: Behandling, tilstande, afstemning og oprydning

**Filer:**
- Ændr: `electron/guideFeedback.cjs`
- Test: `electron/guideFeedback.test.cjs`

**Grænseflader:**
- Forbruger: opgave 1.
- Producerer: kommandoerne `start-fix { feedbackId, reviewRequestId, reviewTeamCode }`, `reject { feedbackId, reason }`, `mark-fixed { feedbackId }` og `reopen { feedbackId }`. `snapshot.toHandle: Array<GuideFeedback & { notify: boolean }>`.
- **Regler (spec "Hvem får notifikationen, og hvem må behandle sagen"):**
  - `canHandle(actor, item)`: sand, hvis aktøren er
    - guidens nuværende `responsibleEmail`,
    - på listen `guide-admin-emails` i et team, der ejer guiden (for delte guides: et deltagende team),
    - manager i det team, eller
    - creator.
  - Manager i team X: `homeRole === 'creator'`, eller X er hjemmeteamet og aktøren er manager/admin der (samme regel som `homeManager` i `registry:list-my-hubs` i `electron/main.cjs`), eller X er i `actor.teams` og ikke hjemmeteamet.
  - `notify` er sand for den ansvarlige. Hvis der ikke er nogen ansvarlig, eller den ansvarlige ikke findes i ejerteamets `users`, er `notify` sand for Guide Admins og managere i stedet.
  - `mark-fixed` er også tilladt for den, der må godkende den tilknyttede review-anmodning. Det er Guide Admins og managere i `reviewTeamCode`, og den, der godkender, må ikke være indsenderen (`canReviewGuideRequest`-reglen i `src/lib/guideReview.ts`).

- [x] **Step 1: Skriv de fejlende tests:**
  - `a plain colleague cannot reject, start-fix, mark-fixed or reopen` (Review-fokus 2): alle fire giver `FEEDBACK_FORBIDDEN`.
  - `the responsible person, a Guide Admin and a manager can handle; only the responsible is notified when set`.
  - `without a responsible person (or with one who left), Guide Admins and managers are notified`.
  - `reject needs a 1-500 character reason and stores rejectReason, resolvedBy, resolvedAt`.
  - `start-fix checks that the review request exists in reviewTeamCode for the same guide` (forkert guide eller manglende anmodning giver `FEEDBACK_INVALID`).
  - **Tilstande:**
    - `open→in-review→fixed`
    - `open→fixed` (`mark-fixed`)
    - `rejected` og `fixed` kan ikke ændres (`FEEDBACK_STATE`).
  - **Afstemning i `snapshot`:**
    - anmodning `approved` (også `action: 'delete'`) giver `fixed`.
    - anmodning `draft` eller `changes_requested` forbliver `in-review` (Review-fokus 4).
    - anmodning slettet giver `open`.
    - Ændringen skrives med compare-and-set.
  - `a deleted step or renamed guide keeps the stored stepText and guideTitle in toHandle` (Review-fokus 3).
  - `closed items older than 180 days are pruned on the next write`.
  - `a concurrent write is retried via compareAndSet` (stub `updateAsync`, så første kald kaster `KV_CONFLICT`).
- [x] **Step 2: Kør** `node --test electron/guideFeedback.test.cjs`. Forventet: FAIL.
- [x] **Step 3: Implementér.**
- [x] **Step 4: Kør** samme kommando. Forventet: PASS.
- [x] **Step 5: Commit** `Handle guide feedback: fix, reject, states and reconciliation`.

### Opgave 3: Kobling i main, sikkerhed og sletning af brugerdata

**Filer:**
- Ændr: `electron/main.cjs` (ved siden af `createLinksService` omkring linje 1046, broadcast omkring linje 336 og 1213, `kv:keys`-filteret omkring linje 1178, `QUIT_WRITE_CHANNEL_PREFIXES` omkring linje 1748)
- Ændr: `electron/preload.cjs` (ved siden af `links`)
- Ændr: `electron/securedIpc.cjs` (nøgle-afvisning linje 25, `assertReferences` for `guide-feedback:command`)
- Ændr: `electron/accountReferences.cjs` (`KEY_EMAIL_FIELDS['guide-feedback'] = ['reporterEmail', 'resolvedBy', 'actorEmail']`)
- Ændr: `electron/sharedErasure.cjs` (`result.feedback`, pseudonymisering ligesom `link-library`)
- Test: `electron/securedIpc.test.cjs`, `electron/sharedErasure.test.cjs`, `electron/accountReferences.test.cjs`

**Grænseflader:**
- Forbruger: `createGuideFeedbackService` fra opgave 1-2.
- Producerer: `window.electronGuideFeedback = { snapshot(): Promise<GuideFeedbackSnapshot>, command(command): Promise<GuideFeedback>, onChanged(callback): () => void }`.

- [x] **Step 1: Skriv de fejlende tests:**
  - `securedIpc denies kv access to guide-feedback`.
  - `eraseSharedUserData pseudonymises reporter and resolver in guide-feedback` (Review-fokus 5).
  - `accountReferences knows the guide-feedback email fields`.
- [x] **Step 2: Kør** `node --test electron/securedIpc.test.cjs electron/accountReferences.test.cjs electron/sharedErasure.test.cjs`. Forventet: FAIL.
- [x] **Step 3: Implementér** koblingen:
  - `getStore` for `_shared` som `linksStore`, med `FEEDBACK_UNAVAILABLE` når drevet er væk.
  - `readTeamKey` via `storeFor(registeredTeamDir(...).directory).getAsync(key, { skipCache: true })`.
  - `readSharedKey` via den delte store.
  - IPC-handlere bruger `await authService.currentAsync(event.sender.id)` som aktør.
  - Broadcast af `guide-feedback:changed`, når nøglen ændres på disken, og i listen ved genforbindelse (linje 1213).
- [x] **Step 4: Kør** samme kommandoer og `node --check electron/main.cjs electron/preload.cjs`. Forventet: PASS.
- [x] **Step 5: Commit** `Wire the guide feedback service into main, preload and erasure`.

## Fase 2 - appen

### Opgave 4: Typer, hook og notifikationer

**Filer:**
- Opret: `src/lib/guideFeedback.ts` (typer, `GuideFeedbackApi` på `window`, `validateFeedbackInput`)
- Opret: `src/hooks/useGuideFeedback.ts`
- Ændr: `src/lib/hubNotifications.ts`, `src/hooks/useHubNotificationItems.ts`, `src/contexts/HubNotificationsContext.tsx` (`EMPTY`), `src/components/NotificationCenter.tsx` (ikon for `feedback`)
- Ændr: `src/lib/guideTypes.ts` (`GuideReviewRequest.feedbackIds?: string[]`)
- Test: `src/lib/guideFeedback.test.ts`, `src/hooks/useGuideFeedback.test.ts`, `src/lib/hubNotifications.test.ts`

**Grænseflader:**
- Producerer:
  - `validateFeedbackInput(input): { ok: true } | { ok: false; field: 'comment' | 'proposedText' | 'quote' | 'step' }` (samme grænser som main).
  - `useGuideFeedback(userEmail): { toHandle; mine; loaded: boolean; command(input): Promise<GuideFeedback> }`. Den lytter på `onChanged` og læser `snapshot()` igen. Fejl beholder de sidste data og logges. `loaded` bliver sand efter første færdige læsning (også ved fejl).
  - `HubNotificationInput.guideFeedback?: { toHandle; mine }`.
  - `HubNotificationsValue.feedback: { toHandle; mine; loaded; command }`, så skærmene genbruger samme data.
- `settled` i `useHubNotificationItems` venter også på `feedback.loaded`.

- [x] **Step 1: Skriv de fejlende tests:**
  - `validateFeedbackInput enforces the shared limits`.
  - `useGuideFeedback reloads on change, keeps last data on error, sets loaded after a failed first read` (samme React-mock som `useLibraryAccessFeed.test.ts`).
  - **`buildHubNotificationItems`:**
    - én `feedback-${id}` pr. åben sag med `notify: true`, og ingen ved `notify: false` eller `in-review`.
    - `feedback-decided-${id}-fixed|rejected` for egne sager lukket inden for 14 dage, med begrundelsen i teksten ved afvisning.
    - Målet er `{ view: 'guides' | 'knowledge', params: { tab: 'review' } }` for modtager og `{ view, params: { itemId: guideId } }` for afsender.
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/guideFeedback.test.ts src/hooks/useGuideFeedback.test.ts src/lib/hubNotifications.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér.** Tekster på fire sprog med `pick`-mønstret i `hubNotifications.ts`.
- [x] **Step 4: Kør** samme kommando og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Load guide feedback and notify recipients and reporters`.

### Opgave 5: Meld fejl i fremviseren

**Filer:**
- Opret: `src/components/GuideFeedbackDialog.tsx`
- Ændr: `src/components/GuideViewer.tsx`, `src/views/GuideLibrary.tsx` (send `ownerTeamCode`/`library` og en `onReport`-funktion til fremviseren), `src/lib/translations.ts` (+ fi/sv json, hvis teksterne bor dér)

**Grænseflader:**
- Forbruger: `useHubNotifications().feedback.command` og `validateFeedbackInput` fra opgave 4.
- Producerer: `GuideViewer`-props `feedbackTarget?: { library: 'guides' | 'knowledge'; ownerTeamCode: string; recipientLabel: string }`. Uden den vises intet flag (fx i browser-dev).

- [x] **Step 1: Implementér flag og knap.**
  - Ved guides med trin vises et lille flag ved hvert trin, når man holder musen over det, eller når trinnet har fokus med tastaturet (`data-guide-step-id`). Klik åbner dialogen med trinnet valgt.
  - Ved Word-guides vises knappen "Meld fejl eller foreslå ændring" i toppen ved siden af de andre knapper.
  - Begge vises også for guides fra andre teams (`viewTeamCode`) og delte guides (`ownerTeamCode: '_shared'`).
- [x] **Step 2: Implementér dialogen** som i skitsen:
  - de tre typer,
  - trin (vist, ikke redigerbart) eller "Citér sætningen",
  - kommentar,
  - "Ny tekst" kun ved forslag,
  - "Sendes til <modtager>".

  `Send` er deaktiveret, til `validateFeedbackInput` er ok. Ved `FEEDBACK_LIMIT` vises en venlig besked.
- [x] **Step 3: Kør** `npx.cmd tsc -b` og `npx.cmd vitest run src/lib src/components`. Forventet: PASS.
- [x] **Step 4: Commit** `Let readers report a guide step or quote from the viewer`.

### Opgave 6: "Fejl og forslag til dine guides" i Review og kladder

**Filer:**
- Opret: `src/components/GuideFeedbackQueue.tsx`
- Ændr: `src/views/GuideLibrary.tsx` (øverst i `workflowView === 'workflow'`, før review-køen, filtreret på `kind`), `src/lib/translations.ts`
- Test: `src/lib/guideFeedback.test.ts`

**Grænseflader:**
- Forbruger: `useHubNotifications().feedback` fra opgave 4.
- Producerer:
  - `groupFeedbackForQueue(items, library): Array<{ guideId: string; guideTitle: string; items: GuideFeedback[] }>` i `src/lib/guideFeedback.ts`. Nyeste først, og `in-review` efter `open`.
  - `onFixGuide(guideId: string, items: GuideFeedback[])`, som opgave 7 bruger.

- [x] **Step 1: Skriv den fejlende test** `groupFeedbackForQueue groups by guide, filters by library and keeps the stored title for a renamed guide` (Review-fokus 3).
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/guideFeedback.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér.**
  - Sektionen viser antal i overskriften. Hvert kort har guide, trin eller citat, type, kommentar, ny tekst, afsender med team og tid, samt "Ret guiden" og "Afvis".
  - Sager i `in-review` viser "Under rettelse".
  - "Afvis" åbner en dialog med et begrundelsesfelt, der skal udfyldes (1 til 500 tegn).
  - Sektionen er skjult, når listen er tom.
  - Knappen "Review og kladder" viser et tal, når der er åbne sager.
- [x] **Step 4: Kør** samme test og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Show guide feedback to the people who handle it`.

### Opgave 7: "Ret guiden" via normalt review

**Filer:**
- Ændr: `src/components/GuideEditor.tsx` (ny valgfri prop og sidepanel), `src/views/GuideLibrary.tsx` (`handleEditGuide`, `handleSave` → `submitReviewInBackground`, `approveInBackground`/`closeApprovedReview`)
- Test: `src/lib/guideFeedback.test.ts`

**Grænseflader:**
- Forbruger: `onFixGuide` (opgave 6) og `feedback.command` (opgave 4).
- Producerer:
  - `GuideEditor`-prop `feedbackPanel?: { items: GuideFeedback[]; selectedIds: string[]; onToggle(id: string): void }`.
  - `fixPlan(guideId, items, reviewRequests, userEmail): { kind: 'new' } | { kind: 'existing'; request: GuideReviewRequest } | { kind: 'blocked' }` i `src/lib/guideFeedback.ts`.

- [x] **Step 1: Skriv de fejlende tests for `fixPlan`:**
  - ingen åben revision giver `new`.
  - egen `draft` eller `changes_requested` giver `existing`.
  - en andens revision eller én i `pending` giver `blocked`.
- [x] **Step 2: Kør** `npx.cmd vitest run src/lib/guideFeedback.test.ts`. Forventet: FAIL.
- [x] **Step 3: Implementér.**
  - "Ret guiden" følger `fixPlan`:
    - `new` åbner editoren for guiden med `feedbackPanel`.
    - `existing` åbner den eksisterende anmodning som `handleEditReviewRequest` gør i dag.
    - `blocked` viser den eksisterende besked "Der findes allerede en åben anmodning for denne guide".
  - Sidepanelet viser alle åbne sager på guiden med afkrydsning (de valgte er forvalgt) og fremhæver de berørte trin.
  - Ved indsendelse til review sættes `feedbackIds` på `GuideReviewRequest`, og der sendes `start-fix { feedbackId, reviewRequestId, reviewTeamCode: <aktivt team> }` for hver valgt sag.
  - Når en anmodning med `feedbackIds` godkendes (`approveInBackground`/`closeApprovedReview`), sendes `mark-fixed` for hver sag. Fejl logges kun, for afstemningen i main lukker sagen senere.
- [x] **Step 4: Kør** `npx.cmd vitest run src/lib src/views` og `npx.cmd tsc -b`. Forventet: PASS.
- [x] **Step 5: Commit** `Fix a guide from feedback through the normal review`.

## Fase 3 - samlet kontrol

- [x] **Fuld test:** `npx.cmd tsc -b`, `node --test --test-concurrency=4 electron/*.test.cjs` og `npx.cmd vitest run`. Den kendte `assistantWorker`-timeout køres igen alene, før den regnes som fejl.
  - Resultat 07.12: tsc 0 fejl, node 1381/1381, vitest 1987 bestået (1 sprunget over).
- [ ] **Afprøvning i hånden** med dev-profilen mod en lokal kopi af M:-data og to brugere i to teams:
  - meld fejl på et trin og på en Word-guide, også fra en guide under "Fra andre teams",
  - modtageren får notifikation, og sagen står i "Review og kladder",
  - "Ret guiden", send til review, og se sagen stå som "Under rettelse",
  - godkend, se sagen blive rettet, og se afsenderen få besked,
  - afvis en anden sag med begrundelse.
- [ ] **Side om side:** godkend en review-anmodning med `feedbackIds` i 1.7.0, og se 1.7.2 lukke sagen ved næste opslag.
- [x] **Changelog** for 1.7.2 i `src/lib/changelog.ts` (dansk).
- [x] **Opdater** `plans/development-1.7.2.md` fase 2 med resultatet.
- [ ] **Rest fra den samlede review (lagt til side):** en review-anmodning gemt offline og godkendt i 1.7.0 lukker ikke sagen; afstemning sker kun ved snapshot; finsk mangler `lt()`-regel for Guide Admin; "Ret guiden" bruger sagens gemte `sharedWithTeamCodes`.
- [x] **Tests af koblingen i Guide Bibliotek** (08.12): de tre trin er flyttet til `src/lib/guideFeedbackFlow.ts` med 17 tests i `guideFeedbackFlow.test.ts`. Fejlmeldinger lægges til en eksisterende review-anmodning uden at erstatte de gamle, `start-fix` sendes først efter anmodningen er gemt, og `mark-fixed` sendes kun efter godkendelsen er skrevet. Kontrolleret ved at indføre hver af de tre fejl med vilje: testene fejlede alle tre gange.
