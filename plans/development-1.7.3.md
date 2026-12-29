# Supply Chain Hub 1.7.3 - lokal udvikling

Oprettet: 2026-12-15. Ingen build til udgivelse, release eller push uden godkendelse.

## Udgangspunkt

- Baseline: `develop/1.7.2` ved commit `5471b20`. 1.7.2 er udgivet på GitHub (tag `v1.7.2` på `ac39a0e`) og flettet ind i `main` (`9de75f6`).
- Kollegerne kører 1.7.0, indtil Jacob lægger 1.7.2 ud på opdateringsdrevet på M:. "Side om side" gælder derfor 1.7.0, 1.7.2 og 1.7.3 på de samme filer.
- Git: repo `C:\Supply Chain Tools\Supply Chain Hub\supply-chain-hub-github`. Denne mappe er worktree på `develop/1.7.3`. `Supply-Chain-Hub 1.7.2` er worktree på `develop/1.7.2` og forbliver uændret.
- Ikke-versionerede dele kopieret fra 1.7.2: `node_modules`, `dist/translation` og `.superpowers`. Ikke kopieret: `release/` og resten af `dist/`.
- Appens konfiguration peger på de rigtige fælles data på M:. Lokal udvikling er IKKE et isoleret datamiljø. Brug lokale kopier af M:-data og en lokal datamappe til tests.
- Kun én instans pr. brugerprofil. Brug `TCD_HUB_USER_DATA_DIR` til en separat dev-profil, fx `%APPDATA%\tcd-hub-dev-173`.
- Intet nyt dataformat på M: uden en plan for, at 1.7.0, 1.7.2 og 1.7.3 kører side om side på de samme filer.
- Tip: `npm.ps1` er blokeret af execution policy. Brug `npm.cmd`.

## Fase 1 - klargøring

- [x] Worktree `Supply-Chain-Hub 1.7.3` på ny gren `develop/1.7.3` fra `develop/1.7.2` (`5471b20`).
- [x] Kopiér `node_modules`, `dist/translation` og `.superpowers` fra 1.7.2 (filantal kontrolleret: 62.494 / 3 / 377).
- [x] Opdater package.json og begge rodversioner i package-lock.json til 1.7.3 (`npm.cmd version 1.7.3 --no-git-tag-version`).
- [x] Verifikation af den nye mappe: tsc, node-tests og vitest (resultat i commit-beskeden for klargøringen).
- [x] Commit "Prepare development for version 1.7.3" (lokalt).

## Fase 2 - forslag og rettelser

### TRR: tilbehørsoptællinger

TRR kan ikke oprette en optælling af tilbehør, fordi appen bygger på TCD's opsætning med alt tilbehør i D000. Skærmen skjuler valget for teams uden D000, og Hub'ens baggrundsdel afviser tilbehør uden for D000. I dag har TRR ét stykke tilbehør i SAP: `R179-0001-0-R` (SmartStation DP70 Printer Used), 1 stk. i D003 med serienummer. En TRR-manager har sat lagerreglen for D003 til at tillade tilbehør (15.12.2026).

- Design (godkendt af Jacob, fremgangsmåde A): `plans/trr-tilbehoer-1.7.3-design.md`.
- Plan: `plans/trr-tilbehoer-1.7.3-plan.md`.
- [x] Side om side kontrolleret før bygning (15.12.2026, lokal testmappe): en TRR-tilbehørsoptælling i D003 virker i 1.7.2 og i 1.7.1 (samme optællingskode som 1.7.0). Kontrolleret: optællingen ses i statussen, en TRR-bruger kan være med, printeren scannes som fundet (talt 1, difference 0 på begge PC'er), en terminal afvises som uden for optællingen, godkendelse, "Hent fra SAP igen", SAP-dokumenter og dokumentlinjen til MI31. Kun oprettelsen kræver 1.7.3.
- [x] Fase 1 til 3 i planen (29.12.2026). TRR kan oprette tilbehørsoptællinger i D001, D002 og D003. Det er afprøvet i QS4 og side om side med 1.7.1 og 1.7.2, og kodegennemgangens to fund er rettet (commit `9c3706a`). Resultaterne står under fase 3 i planen.
- [ ] Afprøv i QS4, før TRR selv gør det i PS4: "Læg antal på" (ZMS_COUNT_SERIAL) for tilbehør med serienumre i D003 fra en TRR-optælling. Den kombination er ikke prøvet.
- [ ] Forhåndsvisningen kalder stadig nye terminaler "(uventet for TRR)", selvom TRR's lagerregel for D003 tillader nye terminaler siden 15.12.2026. Mærket bør følge lagerreglerne. Spørg Jacob, om det skal med i 1.7.3.

### Pakke-advarsler fra Dependabot (besluttet 15.12.2026 ved udgivelsen af 1.7.2)

Ikke med i 1.7.3: Jacob godkendte udgivelsen 29.12.2026 uden dem. De flyttes til næste version. 1.7.2 har de samme pakkeversioner.

- [ ] Start med `mammoth` 1.12.0 til 1.12.3 (ny 21.12.2026, høj). Appen er berørt: `GuideViewer.tsx` og `docxImporter.ts` læser også stilregler, der er gemt i Word-filen, så en ondsindet Word-fil kan få vinduet til at hænge. Afprøv import af Word-guides og "Original formatering".
- [ ] `semver` 7.7.3 til 7.8.6 (ny 27.12.2026, middel, via electron-updater).
- [ ] `http-cache-semantics` 4.2.0 til 4.3.0 (ny 24.12.2026, høj, kun byggeværktøjer).
- [ ] Override `unzipper` til 0.12.5 for exceljs, og afprøv Excel-import og rapporter.
- [ ] Ret `minimatch`-overriden fra 11.0.9 til 11.0.10.
- [ ] Glob 7.2.3 via exceljs (advarslen er ikke længere åben på GitHub 29.12.2026, så tjek først, om punktet kan lukkes) har ingen rettelse: afvis advarslen på GitHub med begrundelsen, at appen ikke bruger den sårbare funktion, eller find en anden løsning. Spørg Jacob først.

## Fase 3 - åbne punkter fra 1.7.2

- [ ] Tjek i SAP: efterkontrollen efter Gem i MI04 venter op til et minut på MI05, men et Tjek i SAP fra en anden PC kan holde MI05 i op til 240 sekunder.
- [ ] Tjek i SAP: dialogen genindlæser ikke listen efter en fejlet rettelse, knappen tjekker ikke først, om SAP er klar, og Tjek i SAP vises også på dokumenter fra et andet system. Ingen vitest af selve rettelsen.
- [ ] De engelske fejltekster til PIDOC_INVALID er generelle.
- [ ] Afprøv i QS4: et dokument på ubegrænset lager talt i ZMS_COUNT_SERIAL (viser MI05 serienumrene?), et spærret dokument talt i ZMS_COUNT_SERIAL af en 1.7.0-admin, et dokument uden serienumre talt over 0 og en nultælling.
- [ ] Nultælling og flere materialer på samme spærrede MI04-dokument i PS4 (ikke testet i QS4).
- [ ] Journalrettelsen fra 1.7.2 flettes ind i 2.0.0.
- [ ] Følg TRR efter opdateringen til 1.7.2: ingen "Ikke gemt på M:", der bliver hængende. Hvem der holder filerne åbne på `\\VM-MSDK-2`, kan IT se med `Get-SmbOpenFile`.
- [ ] Øvrige åbne punkter: se Fase 3 i `plans/development-1.7.2.md`.

## Fase 4 - senere, kun efter godkendelse

- [x] Lokalt build af 1.7.3 til Jacobs afprøvning (29.12.2026): `develop/1.7.3` ved `8b6fdc7`, `npm.cmd run electron:build`, `release/Supply Chain Hub-1.7.3-win.zip` (242.865.060 bytes, SHA-256 `229DF3741737A267E1265A4EEF61742F7D523DEEC07FB1A374BB835B7D0DF77A`). Version, rettelser og alle 19 SAP-scripts er kontrolleret mod kilden, og app.asar i zip'en er den samme som i win-unpacked. `verify-packaged-release` bestod med Hub'en lukket: login åbner, og Word til PDF virker. Jacob valgte at prøve buildet, før det udgives på GitHub.
- [ ] Jacob har prøvet buildet lokalt: "Ny optælling" med tilbehør i D003 for TRR.
- [x] Udgivelsen er godkendt af Jacob 29.12.2026. Koden er den samme som i buildet, så der er ikke bygget igen. En kollegas navn blev fjernet fra planerne før push, og derfor fik de lokale commits nye id'er.
- [x] Push `develop/1.7.3` og `release/1.7.3`, PR #25 mod `main` (29.12.2026). CodeQL grøn på `56acdb4` (JavaScript/TypeScript og Python). De nye commits blev gennemsøgt for nøgler uden fund.
- [x] GitHub-release og tag `v1.7.3` på `56acdb4` (fuld commit-id): `Supply.Chain.Hub-1.7.3-win.zip` (242.865.060 bytes), SHA-256 `229df3741737a267e1265a4eef61742f7d523deec07fb1a374bb835b7d0df77a`, samme som lokalt.
- [x] PR #25 flettet med `github-ops.cjs merge-pr` og grønne tjek: `main` står på 1.7.3 (`1cb33c2`).
- [x] Udgiv zip'en på opdateringsdrevet på M: (Jacobs trin). Lagt op 29.12.2026 kl. 08:50 med samme SHA-256 som GitHub-releasen.

## Backlog

Se Backlog i `plans/development-1.7.2.md`.

## Lokal opstart

Fra denne mappe i første PowerShell-terminal (brug en anden port end 1.7.2):

```powershell
npm.cmd run dev -- --host 127.0.0.1 --port 5074 --strictPort
```

Fra denne mappe i anden PowerShell-terminal:

```powershell
$env:ELECTRON_START_URL = 'http://127.0.0.1:5074'
$env:TCD_HUB_USER_DATA_DIR = "$env:APPDATA\tcd-hub-dev-173"
& '.\node_modules\electron\dist\electron.exe' .
```

Brug Electron-vinduet til normal Hub-login. Luk dev-vinduet via X-knappen (aldrig force-kill), så der ikke efterlades en forladt lås på M:.
