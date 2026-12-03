# Supply Chain Hub 1.7.0 - lokal udvikling

Oprettet: 2026-11-30. Ingen build, release eller push uden godkendelse.

## Udgangspunkt

- Baseline: `develop/1.6.9` ved commit `9dc38cd` (1.6.9 er udgivet på GitHub, tag `v1.6.9` på `29d7369`).
- Git: repo `C:\Supply Chain Tools\Supply Chain Hub\supply-chain-hub-github` (klon af `nexi-intra/supply-chain-hub`). Denne mappe er worktree på `develop/1.7.0`. `Supply-Chain-Hub 1.6.9` er worktree på `develop/1.6.9` og forbliver uændret.
- Ikke-versionerede dele kopieret fra 1.6.9: `node_modules`, `dist/translation` (neural oversættelse i dev) og `.superpowers`. Ikke kopieret: `release/` og resten af `dist/`.
- Appens konfiguration (`supply-chan-hub.config`) peger på de rigtige fælles data på M:.
  Lokal udvikling er IKKE et isoleret datamiljø. Brug lokale kopier af M:-data til tests (se `plans/arbejdsvaerktoejer-gennemgang.md`).
- Kun én instans pr. brugerprofil. Brug `TCD_HUB_USER_DATA_DIR` til en separat dev-profil, fx `%APPDATA%\tcd-hub-dev-170`.
- Intet nyt dataformat på M: uden en plan for, at 1.6.9 og 1.7.0 kører side om side på de samme filer. Det gælder især Optælling, hvor flere PC'er skriver til de samme dokumenter.
- Diagnose: `%APPDATA%\tcd-hub\logs\main.log` (+ `main.1.log`) og lokale crash-dumps i `%APPDATA%\tcd-hub\Crashpad`.
- Tip: `npm.ps1` er blokeret af execution policy. Brug `npm.cmd` (fx `npm.cmd test`).

## Fase 1 - klargøring

- [x] Worktree `Supply-Chain-Hub 1.7.0` på ny gren `develop/1.7.0` fra `develop/1.6.9`.
- [x] Kopiér `node_modules`, `dist/translation` og `.superpowers` fra 1.6.9 (filantal kontrolleret: 62.478 / 3 / 420).
- [x] Opdater package.json og begge rodversioner i package-lock.json til 1.7.0 (`npm.cmd version 1.7.0 --no-git-tag-version`).
- [x] Verifikation af den nye mappe: tsc 0 fejl, test:warehouse 1117 bestået (1 skip), vitest 1883 bestået (1 skip).
- [x] Commit "Prepare development for version 1.7.0" (lokalt).

## Fase 2 - vigtig rettelse i Optælling: "Fortryd bogført" gør ingenting

Christian trykkede "Bogført i SAP" ved en fejl, og "Fortryd bogført" reagerede ikke.

- [x] Beskriv fejlen: en manager trykker "Fortryd bogført" i Godkendelse, og intet sker. Ingen besked, ingen ændring.
- [x] Find årsagen: knappen spørger om årsagen med `window.prompt`, og Electron understøtter ikke `prompt()`. Bekræftet med en probe i Electron 44.11.5: kaldet kaster "prompt() is not supported.", så klikket stopper, før noget sendes til M:. Backenden (`undoPosted`) er i orden og har sine tests. Funktionen kom i 1.6.9 (`317d5d7`) og har aldrig virket i appen.
- [x] Samme fejl to andre steder: "Tilbage" i Godkendelse og "Ret antal" (blyanten) på en tællelinje.
- [x] Test der fejler uden rettelsen: `src/views/warehouse/count/ApprovalPanel.test.tsx` (prompt kaster som i Electron).
- [x] Rettelse: ny dialog `TextPromptDialog` i `src/views/warehouse/count/TextPrompt.tsx`, brugt i `ApprovalPanel.tsx` og `LinesPanel.tsx`. Der er ingen `window.prompt` tilbage i `src/`.
- [x] Intet nyt dataformat på M:. Samme kald (`counts.unpost`, `counts.approval`, `counts.saveLine`) som 1.6.9.
- [x] Verifikation: tsc 0 fejl, vitest 1886 bestået (1 skip).
- [ ] Afprøv i dev-vinduet på en lokal kopi af M:-data: Fortryd bogført, Tilbage og Ret antal.
- [x] Registreret i `src/lib/changelog.ts` under en ny 1.7.0-post.
- [ ] Christians materiale i den igangværende optælling: kan først fortrydes i appen, når 1.7.0 er udgivet.

## Fase 2b - "Læg antal på" stopper med SAP's Check-fejl (TRR)

Fejl i appen (30.11): `SAP's Check fandt 1 fejl på INT4100-7820-0-R – intet er opdateret. 0000000049 : 0000000049`.

- [x] Fejlen kommer fra serienummertrinnet (`pidoc-serials.vbs`, ZMS_COUNT_SERIAL), ikke fra MI04. MI04 nås aldrig, fordi Check stopper først. Intet er gemt i SAP.
- [x] Teksten er `SERIAL24 : ERROR_MSG` fra SAP's gitter efter Check. `0000000049` er IKKE et serienummer: det findes ikke i IQ03 og er ikke scannet. Materialets 62 serienumre har alle 18 cifre. Appen har altså ikke sendt det. Det står i SAP's gitter på den række, scriptet læser.
- [x] Ingen af SAP-dokumentfilerne er ændret siden 1.6.8. 24-cifret-ændringen i 1.6.9 rammer kun scannede numre på præcis 24 cifre.
- [x] Hypotesen om rækker over 50 holder ikke. Diagnose i PS4 (30.11, dokument 100001034, kun Check, lukket uden Update Count): gitteret har 1000 rækker fra start, 31 synlige. De 62 numre lægges korrekt i række 0 til 61, og Check går igennem uden fejl (SERNR udfyldt, ESTO/TBSC, ingen ERROR).
- [x] IQ09 i dag (fri og spærret, D301): INT4100-7820-0-R har præcis de 62 numre på D001 fri, ingen på spærret, og `0000000049` findes ingen steder.
- [ ] Det, Christians app sendte, var altså ikke de 62 numre, eller SAP svarede anderledes på det tidspunkt. 1.6.9 gemmer ikke listen eller fejlene, så det kan ikke ses bagefter.
- [ ] Næste skridt: Christian prøver "Læg antal på" igen. Går det igennem, var fejlen forbigående. Kommer den igen, skal listen findes frem.
- [ ] 1.7.0: skriv SAP's Check-fejl (række, SERIAL24, SERNR, ERROR_MSG) og antal sendte numre i main.log, så næste fejl kan forklares.

## Fase 2d - "Læg antal på" giver `serial-screen-changed` (TRR, 100001099)

Oliver, 02.12: `ZMS_COUNT_SERIAL fejlede: serial-screen-changed` på INT4100-7883-0-R, dokument 100001099.

- [x] Diagnose i PS4 (kun visning, intet indtastet): ZMS_COUNT_SERIAL viser materialet som talt (`XZAEL=X`, `MENGE=57`, `SERNR_COUNT=57`). Serienummerknappen giver vinduet "Error: Inventory count document item has been counted." i stedet for serienummerskærmen, og det melder scriptet som `serial-screen-changed`.
- [x] IQ09 i dag: 57 serienumre på D001 fri lager, 0 på spærret. SAP's optælling ser rigtig ud.
- [x] Årsag i appen: dokumentet står stadig som Udskrevet uden materialet under `entered`, så "Læg antal på" prøver serienumrene igen. Der er ingen vej i appen ud af det: Afklar kræver status Ukendt, og Slet giver ikke mening for et talt dokument.
- [x] Hvorfor blev første forsøg ikke husket? Ukendt. Oliver har ikke beskrevet det første forsøg, og 1.6.9 logger det ikke.
- [x] Rettelse: `pidoc-serials.vbs` læser `XZAEL` før serienummerknappen og svarer `already-counted` med SAP's MENGE og SERNR_COUNT. `enterSerials` giver `alreadyCounted: true`, og `piDocs.count` husker materialet, når SAP's antal er listens. Ellers PIDOC_NOT_COUNTED "SAP har allerede talt X på M, men listen har Y serienumre. Tjek dokumentet i SAP (MI03)". `serial-screen-changed` siger nu også, hvad SAP viste.
- [x] Verifikation: tsc 0 fejl, test:warehouse 1122 bestået (1 skip), vitest 1887 bestået (1 skip). Det rettede script kørt mod 100001099 i PS4 svarer `{"ok":false,"error":"already-counted","counted":"57","serials":"57"}` uden at åbne serienummerskærmen.
- [x] 02.12: 100001099 sat til Talt med et engangsscript (appens egen `store.cjs` og `countRepository`, under filens lås), efter Jacobs valg. Kontrolleret før: Udskrevet, kun INT4100-7883-0-R, godkendt 57/57 uden manglende serienumre, dagens SAP-tal 57. Noten `repairedBy` står på dokumentet.
- [ ] En manager trykker Bogfør på 100001099 (MI20), så materialet bliver "Bogført i SAP".
- [ ] Senere: MI04-scriptet har formentlig samme problem for antalsmaterialer, der allerede er talt. Ikke undersøgt.

## Fase 2e - Finlandsforsendelser: Comment udfyldes ikke af sig selv

Klaus (30.11): når han går kollierne igennem i Opfølgning, sættes en grund som "1 ekstra day in Køge" på af sig selv, og han skal trykke den væk. Besluttet 02.12 (Jacob): ingen grund må være udfyldt på forhånd.

- [x] Årsag: `applySuggestions` (Enter, "Næste") fyldte et tomt Comment med nShifts forslag. Det samme gjorde "Brug forslagene for alle leverede kolli på dagen" (`suggestionList` og `applySuggestions` i `electron/warehouse/finland/service.cjs`).
- [x] Comment er taget ud af alle automatiske forslag. Received, SLA, Expected og Terminal virker som før.
- [x] nShifts forslag til Comment står først blandt knapperne ved Comment med teksten "forslag fra nShift, tryk på det for at bruge det". Det er ikke længere pladsholder i feltet.
- [x] Changelog. Tests: tsc 0 fejl, test:warehouse 1122 bestået (1 skip), vitest 1887 bestået (1 skip).
- [ ] Klaus afprøver i 1.7.0.

## Fase 2c - "Bogført i SAP" kun fra SAP-dokumenter

Knappen "Bogført i SAP" i Godkendelse er fra før SAP-dokumenterne. Et forkert tryk blokerer materialet: det kan ikke komme på et SAP-dokument (kun Godkendt), og står det allerede på et dokument, kan det ikke fortrydes. Besluttet 02.12 (Jacob): knappen fjernes, og bogførte dokumenter retter selv manglende markeringer. "Fortryd bogført" bliver til gamle fejltryk.

- [x] Backend: `setApproval` afviser `status: 'posted'` (APPROVAL_INVALID, "Bogført i SAP sættes, når SAP-dokumentet bogføres (Bogfør)"). Tests, der brugte den vej, bruger `markPosted`.
- [x] Automatisk rettelse: når en manager åbner SAP-dokumenterne (`pidocs:list`), markeres materialer på bogførte dokumenter, der stadig står som Godkendt, med `markPosted`. Fejler det, vises listen alligevel. Ikke ved de interne opslag efter Bogfør og afklaring, som selv markerer.
- [x] Godkendelse: knappen er fjernet, og teksten over tabellen siger, at "Bogført i SAP" kommer fra SAP-dokumenter.
- [x] SAP-dokumenter: beskeden ved en mislykket markering siger, at den sættes af sig selv næste gang.
- [x] Changelog og tests: tsc 0 fejl, test:warehouse 1118 bestået (1 skip), vitest 1887 bestået (1 skip).
- [ ] Afprøv i dev-vinduet (kræver genstart af Electron for backend-delen).

## Fase 3 - åbne Optælling-punkter fra 1.6.9

- [ ] TRR-tilføjelser (blocked for TRR, eksport af serienumre, fælles import af materialedokument, 24-cifrede serienumre): afprøvning med QS4. Se Step 5 i `plans/optaelling-trr-tilfoejelser-plan.md`.
- [ ] Start dev-vinduet og kontroller login, forsiden og et Optælling-dokument på en lokal kopi (åbent siden 1.6.9).

## Fase 4 - senere, kun efter godkendelse

- [x] Releasebuild 1.7.0 (02.12.2026, godkendt af Jacob): `develop/1.7.0` ved `45fb6c4`, `npm.cmd run electron:build`, `release/Supply Chain Hub-1.7.0-win.zip` (242.811.235 bytes, SHA-256 `538EB3D4FE1B0F05F489F129C0EA5AD28EDF17ECF033964F4B5991EB3D4D846C`). Tests før build: tsc 0 fejl, test:warehouse 1122 bestået (1 skip), vitest 1887 bestået (1 skip). app.asar kontrolleret for version 1.7.0 og alle rettelser (pidoc-serials.vbs i app.asar.unpacked). `verify-packaged-release` ikke kørt, fordi 1.6.9 kørte på PC'en.
- [x] GitHub-release og push af `develop/1.7.0`, `release/1.7.0` og tag `v1.7.0` (03.12.2026): releasen står som "Latest" med `Supply.Chain.Hub-1.7.0-win.zip` (242.811.235 bytes), SHA-256 `538eb3d4fe1b0f05f489f129c0ea5ad28edf17ecf033964f4b5991eb3d4d846c`, samme som lokalt. Tagget og `release/1.7.0` peger på `66d7dcb`. Før push blev de 6 nye commits gennemsøgt for nøgler uden fund.
- [ ] Udgiv zip'en på opdateringsdrevet på M: (brugerens trin).

## Backlog

- Overtaget fra 1.6.9:
  - Optælling: værdi ud fra indkøbsværdi (mangler et eksempel på et materiale med forkert værdi).
  - Optælling: åbne samtidighedsscenarier i `plans/optaelling-e2e-test.md`.
  - 3.11/3.12 og fase 6 småting i `plans/arbejdsvaerktoejer-gennemgang.md`.
  - Notifikationsklokken ved "anmod om at være med" er ikke prøvet live.
  - Evt. vise `onWaiting` fra SAP-køen som hint i UI'et.
- IT-sag (ikke kode): filserveren `\\VM-MSDK-2` er periodisk 5 til 9 s om at OPRETTE nye filer. Se `plans/responsiv-app.md`.
- `npm run lint` virker ikke, fordi der ikke er nogen `eslint.config.js`.
- Ældre backlog: `plans/development-1.6.9.md`.

## Lokal opstart

Fra denne mappe i første PowerShell-terminal (brug en anden port end 1.6.9):

```powershell
npm.cmd run dev -- --host 127.0.0.1 --port 5071 --strictPort
```

Fra denne mappe i anden PowerShell-terminal:

```powershell
$env:ELECTRON_START_URL = 'http://127.0.0.1:5071'
$env:TCD_HUB_USER_DATA_DIR = "$env:APPDATA\tcd-hub-dev-170"
& '.\node_modules\electron\dist\electron.exe' .
```

Brug Electron-vinduet til normal Hub-login. Browseren har ikke samme auth-bridge.
Luk dev-vinduet via X-knappen (aldrig force-kill), så der ikke efterlades en forladt lås på M:.
