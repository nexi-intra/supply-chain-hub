# TRR: tilbehørsoptællinger (1.7.3) - plan

> **Til den, der bygger:** brug superpowers:executing-plans eller superpowers:subagent-driven-development og tag én fase ad gangen. Testdrevet: testen skrives og ses fejle, før koden skrives. Afkryds `[ ]` undervejs.

**Mål:** TRR kan oprette en optælling af tilbehør i D001, D002 og D003. TCD er uændret med tilbehør og blocked kun i D000.

**Opbygning:** Reglen "kun D000" for tilbehør gøres TCD-specifik tre steder: Hub'ens baggrundsdel (`newCountScope` og `accessoriesOutsideD000` i `countService.cjs`), skærmen "Ny optælling" (`NewCount.tsx`, via en ny lille regel-funktion) og Huberts vejledning. Dataformat og lagerregler er uændrede.

**Teknik:** Node `node:test` til Electron-koden, vitest med `renderToStaticMarkup` til skærmen (miljø `node`), TypeScript.

**Design:** `plans/trr-tilbehoer-1.7.3-design.md` (godkendt af Jacob 15.12.2026, fremgangsmåde A).

## Faste krav

- TCD's fejl er uændrede: "Tilbehør tælles kun i D000" og "Blocked lager tælles kun i D000" (`SCOPE_INVALID`).
- TRR's lokationer er `D001`, `D002`, `D003` (`electron/warehouse/teams.cjs`).
- En optælling af tilbehør gemmes som i dag: `scope.kinds` er `['accessory']`. Intet nyt felt på M:.
- Danske tekster er almindelige sætninger uden tankestreger (– eller —).
- Testkommandoer (fra `Supply-Chain-Hub 1.7.3`): `node --test electron\warehouse\countService.test.cjs`, `npx.cmd vitest run <filer>`, `npx.cmd tsc -b`.

## Det, en anmelder skal se efter

1. TRR skifter mellem "Terminaler" og "Tilbehør" med D001 og D003 valgt: valget må ikke blive tømt. I dag filtreres alt andet end D000 væk ved skiftet. Dækkes af testen af `slocAllowed` (fase 2) og af, at klikket bruger den.
2. En tilbehørsoptælling i D003 ved siden af TRR's åbne terminaloptælling i D003: ingen af dem må blokere den anden. Dækkes i fase 1.
3. Printeren `R179-0001-0-R` har serienummer, så den tælles ved at scanne i tilbehørsoptællingen. Dækkes i fase 1.
4. TRR's blocked tilbehør og flere lokationer i samme optælling. Dækkes i fase 1.
5. TCD uændret: tilbehør uden for D000 afvises og vises som fejl i forhåndsvisningen. Den eksisterende test "a new count is terminals or accessories; accessories only in D000…" skal forblive grøn.

---

## Fase 1: Hub'ens baggrundsdel tager imod tilbehør fra TRR

**Filer:**
- Ret: `electron/warehouse/countService.cjs` (`newCountScope` og `accessoriesOutsideD000`, cirka linje 321 til 347)
- Test: `electron/warehouse/countService.test.cjs` (ny test lige efter "TRR counts blocked stock on D001, D002 and D003")

**Snitflader:** ingen nye. `preview` og `createCount` har samme form som i dag.

- [x] **Trin 1: Skriv den fejlende test** `TRR counts accessories on D001, D002 and D003 next to its terminal count`. Opsæt TRR's status som i blocked-testen (`ctx.storeFor('TRR').set('statusser', …)`), og læg ind i SAP-data:
  - `stock('R179-0001-0-R', 'D003', 1, 0, 100)`, `stock('R162-0717', 'D001', 2, 0, 10)`, `stock('INT4300-4921-0-R', 'D003', 1)`;
  - `serial('P1', 'R179-0001-0-R', 'D003')`, `serial('T1', 'INT4300-4921-0-R', 'D003')`.

  Brug `TRINE` (team TRR) på `ctx.service('pc6')` og `scope = (slocs, kinds, stockTypes = ['unrestricted']) => ({ type: 'slocs', slocs, stockTypes, kinds })`. Testen skal vise:
  - `preview(TRINE, { scope: scope(['D003'], ['accessory']) })` giver `summary.groups.accessory.lines === 1` og `accessoryOutside` lig `[]`;
  - `createCount(… 'D003 tilbehør')` giver `meta.scope.slocs` lig `['D003']` og `meta.scope.kinds` lig `['accessory']`;
  - `scan(TRINE, meta.id, { serial: 'P1', place: 'A1.1' })` giver `outcome === 'found'`;
  - en terminaloptælling `scope(['D003'], ['new', 'used'])` kan oprettes bagefter, og `statusOverview(TRINE)` giver `active.taken` som `['D003 terminaler:new+used', 'D003 tilbehør:accessory']` (navn:kinds, sorteret);
  - `preview(TRINE, { scope: scope(['D001', 'D002'], ['accessory'], ['blocked']) })` giver et `token`.
- [x] **Trin 2: Kør testen og se den fejle.** `node --test --test-name-pattern="TRR counts accessories" electron\warehouse\countService.test.cjs`. Forventet: `SCOPE_INVALID` med "Tilbehør tælles kun i D000".
- [x] **Trin 3: Kode.** I `newCountScope` gælder kontrollen af tilbehør kun `team === 'TCD'`, som kontrollen af blocked lige over. `accessoriesOutsideD000(team, snapshot)` returnerer `[]` for andre teams end TCD. Ret JSDoc-kommentarerne over begge, så de siger, at D000 er TCD's lokation for tilbehør.
- [x] **Trin 4: Kør hele filen og se den grøn.** `node --test electron\warehouse\countService.test.cjs`. TCD-testen af tilbehør og blocked skal stadig bestå.
- [x] **Trin 5: Commit** "Let TRR count accessories on its own storage locations" (med Co-authored-by).

## Fase 2: Skærmen "Ny optælling" og Hubert

**Filer:**
- Opret: `src/lib/warehouse/newCountRules.ts` og `src/lib/warehouse/newCountRules.test.ts`
- Opret: `src/views/warehouse/NewCount.test.tsx`
- Ret: `src/views/warehouse/NewCount.tsx` (konstanten `BLOCKED_SLOC`, `onlyD000` og `allowed` cirka linje 71 til 75, klikket på gruppen cirka linje 147 og hjælpeteksten cirka linje 154)
- Ret: `electron/assistantAppGuideWarehouse.cjs` (opslagene `create-count` og `blocked-unblocked`)
- Ret: `src/lib/changelog.ts` (ny post for 1.7.3 øverst)

**Snitflader:**
- Producerer: `export type CountGroup = 'terminals' | 'accessories'` og `export function slocAllowed(sloc: string, team: string, stockType: StockType, group: CountGroup): boolean` i `newCountRules.ts`. TCD: kun `D000` ved blocked eller tilbehør. Andre teams: alle deres egne lokationer.

- [ ] **Trin 1: Skriv de fejlende tests.**
  - `newCountRules.test.ts`, "TCD counts blocked stock and accessories only in D000": `slocAllowed('D000', 'TCD', 'unrestricted', 'accessories')` er `true`, `('D004', 'TCD', 'unrestricted', 'accessories')` er `false`, `('D004', 'TCD', 'blocked', 'terminals')` er `false` og `('D004', 'TCD', 'unrestricted', 'terminals')` er `true`.
  - Samme fil, "TRR counts accessories and blocked stock on all its storage locations": for `D001`, `D002` og `D003` er både `('…', 'TRR', 'unrestricted', 'accessories')` og `('…', 'TRR', 'blocked', 'accessories')` `true`.
  - `NewCount.test.tsx`, "offers accessories to TRR": `renderToStaticMarkup(<NewCount user={{ … team: 'TRR', storageLocations: ['D001', 'D002', 'D003'] }} onCancel={() => {}} onCreated={() => {}} />)` matcher `/role="radio"[^>]*>Tilbehør</`. Stub `window` med `vi.stubGlobal('window', { electronWarehouse: {} })` som i de andre skærmtests, og omslut med SAP-statusens provider, hvis `useSapStatus` kræver det.
- [ ] **Trin 2: Kør testene og se dem fejle.** `npx.cmd vitest run src/lib/warehouse/newCountRules.test.ts src/views/warehouse/NewCount.test.tsx`. Forventet: modulet findes ikke, og "Tilbehør" mangler for TRR.
- [ ] **Trin 3: Kode.**
  - Lav `newCountRules.ts`.
  - I `NewCount.tsx`: `allowed(sloc)` kalder `slocAllowed(sloc, user.team, stockChoice, group)`.
  - Valget "Tilbehør" vises for alle (filteret på `hasD000` fjernes).
  - Klikket på "Tilbehør" beholder kun de lokationer, `slocAllowed(…, 'accessories')` tillader.
  - Hjælpeteksten under "Tilbehør" er TCD's nuværende tekst for TCD. For TRR står der: "Tilbehør tælles på de storage locations, du vælger. Tilbehør, der ifølge lagerreglerne ikke hører til dér, vises i forhåndsvisningen." (engelsk: "Accessories are counted on the storage locations you choose. Accessories that do not belong there according to the storage rules are shown in the preview.")
- [ ] **Trin 4: Hubert.**
  - `create-count`, trin 2: "Vælg storage locations, Unblocked eller Blocked, og om det er terminaler eller tilbehør. Hos TCD tælles blocked og tilbehør kun i D000. TRR tæller begge dele i D001, D002 og D003."
  - `blocked-unblocked`: trin 1 og 2 siger, at det gælder TCD (D000), og at TRR vælger blandt D001, D002 og D003. `notes` bliver "Hos TCD tælles tilbehør også kun i D000. TRR tæller tilbehør i sine egne storage locations. I oversigten kan du sætte flueben ved \"Vis kun blocked\"."
- [ ] **Trin 5: Hvad er nyt.** Ny post i `changelog.ts` for 1.7.3: "Optælling: TRR kan nu oprette en optælling af tilbehør i D001, D002 og D003. TCD tæller stadig tilbehør i D000".
- [ ] **Trin 6: Kør testene og se dem grønne.** Samme vitest-kommando som trin 2, derefter `npx.cmd tsc -b`.
- [ ] **Trin 7: Commit** "Offer accessory counts to TRR on the new count screen" (med Co-authored-by).

## Fase 3: Kontrol og afprøvning

- [ ] **Trin 1:** Hele testsuiten: node, vitest og tsc (som `npm.cmd test` plus `npx.cmd tsc -b`). Den kendte assistantWorker-timeout må kun fejle i det fulde løb og skal bestå alene.
- [ ] **Trin 2:** Kodegennemgang af fase 1 og 2 med superpowers:requesting-code-review. Ret vigtige fund med tests.
- [ ] **Trin 3:** Afprøv i QS4 med appens egne services, en lokal TRR-testbruger og lokal datamappe, som ved 1.7.2 (`qs4-phase5.cjs` som skabelon). Skriv hvad der blev vist:
  - forhåndsvisning af tilbehør i D003, både unblocked og blocked;
  - opret optællingen;
  - opret en terminaloptælling i D003 ved siden af.
- [ ] **Trin 4:** Side om side: åbn den oprettede tilbehørsoptælling med 1.7.2-koden (`piDocService.list` og `countService` som ved 1.7.2-testen), så ældre klienter kan arbejde i den.
- [ ] **Trin 5:** Opdater `plans/development-1.7.3.md` og denne plan.
