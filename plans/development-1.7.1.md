# Supply Chain Hub 1.7.1 - lokal udvikling

Oprettet: 2026-12-03. Ingen build til udgivelse, release eller push uden godkendelse.

## Udgangspunkt

- Baseline: `develop/1.7.0` ved commit `eb114ec` (1.7.0 er udgivet på GitHub, tag `v1.7.0` på `66d7dcb`, og lagt ud til kollegerne på M: den 03.12.2026).
- Git: repo `C:\Supply Chain Tools\Supply Chain Hub\supply-chain-hub-github` (klon af `nexi-intra/supply-chain-hub`). Denne mappe er worktree på `develop/1.7.1`. `Supply-Chain-Hub 1.7.0` er worktree på `develop/1.7.0` og forbliver uændret.
- Ikke-versionerede dele kopieret fra 1.7.0: `node_modules`, `dist/translation` (neural oversættelse i dev) og `.superpowers`. Ikke kopieret: `release/` og resten af `dist/`.
- Appens konfiguration (`supply-chan-hub.config`) peger på de rigtige fælles data på M:.
  Lokal udvikling er IKKE et isoleret datamiljø. Brug lokale kopier af M:-data til tests (se `plans/arbejdsvaerktoejer-gennemgang.md`).
- Kun én instans pr. brugerprofil. Brug `TCD_HUB_USER_DATA_DIR` til en separat dev-profil, fx `%APPDATA%\tcd-hub-dev-171`.
- Intet nyt dataformat på M: uden en plan for, at 1.7.0 og 1.7.1 kører side om side på de samme filer.
- Diagnose: `%APPDATA%\tcd-hub\logs\main.log` (+ `main.1.log`) og lokale crash-dumps i `%APPDATA%\tcd-hub\Crashpad`.
- Tip: `npm.ps1` er blokeret af execution policy. Brug `npm.cmd` (fx `npm.cmd test`).
- Tip: `electron-builder` overskrev `package.json` med en afklippet udgave under 1.7.0-buildet (ikke under kontrolbuildet af 1.7.1). Commit før et build, og tjek `git status` bagefter.

## Fase 1 - klargøring

- [x] Worktree `Supply-Chain-Hub 1.7.1` på ny gren `develop/1.7.1` fra `develop/1.7.0`.
- [x] Kopiér `node_modules`, `dist/translation` og `.superpowers` fra 1.7.0 (filantal kontrolleret: 62.478 / 3 / 420).
- [x] Opdater package.json og begge rodversioner i package-lock.json til 1.7.1 (`npm.cmd version 1.7.1 --no-git-tag-version`).
- [x] Commit "Prepare development for version 1.7.1" (lokalt).

## Fase 2 - sikkerhedsadvarsler (Dependabot)

To forskellige ting giver advarsler (og en tredje viste sig undervejs, se C):

**A. Den kode vi udgiver (`develop/1.7.1`).** `npm audit` 03.12: 2 nye fund siden 1.6.9 (1 kritisk, 1 høj). Begge ligger kun i udviklings- og byggeværktøjer (cross-env, eslint, electron-builder), ikke i den app kollegerne kører (`npm ls --omit=dev` er tom for dem).

- [x] `cross-spawn` 7.0.6 → 7.1.2 (kritisk: kommandoinjektion på Windows ved start af batch-filer). `npm audit fix` uden `--force`.
- [x] `tar` 7.5.22 → 8.1.0 (høj: en række fund i node-tar). Der findes ingen rettet 7-udgave, og selv nyeste electron-builder (26.18.0) og node-gyp (13.1.0) kræver `^7.5.7`. Løst med override `"tar": "8.1.0"`: har stadig CommonJS-udgaven, og byggeværktøjerne bruger kun `create` og `extract`.
- [x] Verifikation: `npm audit` 2 (1 kritisk, 1 høj) → 0. `tar` 8.1.0 prøvet med byggeværktøjernes kald (`create` og `extract` med `strip`). tsc 0 fejl, test:warehouse 1122 bestået (1 skip), vitest 1887 bestået (1 skip). Kontrolbuild med `npm.cmd run electron:build` bestået (zip 242.811.240 bytes, app.asar version 1.7.1, 40.588 filer), og kontrolbuildet er slettet igen. Det er ikke en udgivelse.
- Ingen linje i "Hvad er nyt": ændringen rører kun byggeværktøjer, ikke appen.

**B. Hovedgrenen `main` på GitHub.** GitHub viser 53 advarsler (32 høje, 17 mellem, 4 lave), fordi Dependabot kun ser på `main`, og `main` står på version 1.5.7 (PR #15). Advarslerne handler altså om en gammel pakkeliste, ikke om 1.7.0.

- [x] PR #20 fra `release/1.7.0` til `main` oprettet 03.12 (godkendt af Jacob). Fletter rent (kontrolleret med `git merge-tree`, ingen konflikter; `main` har kun 5 flettecommits ud over udgivelserne).
- [x] Flet PR #20: overhalet af PR #21 (`release/1.7.1`), som blev flettet 03.12 med grønt CodeQL-tjek. #20 lukkede af sig selv som flettet. Baggrund: CodeQL-tjekket fejlede på #16 til #20 med 15 fund i koden, og `github-ops.cjs merge-pr` nægter at flette, når et tjek fejler.
- [x] De to fund under A er væk fra GitHub: Dependabot viser 0 åbne efter fletningen af 1.7.1.

**C. Kodescanning (CodeQL).** 11 åbne fund på `main` og 15 i den nuværende kode. Se [kodescanning-codeql-plan.md](./kodescanning-codeql-plan.md), som er vejen til at få både B og C i mål.

- [x] Fase 1 (de sikre rettelser i egen kode) udført 03.12: 11 af de 15 fund er rettet ved kilden, og ét er vurderet til ikke at være en svaghed.
- [x] Fase 2 (login-sessionen) udført 03.12: ingen reel svaghed og ingen kodeændring. Alle 52 konti har PBKDF2-hash.
- [x] Fase 3 (fire fund, der ikke er svagheder) udført 03.12: #1, #3, #10 og #12 er afvist på GitHub med begrundelse.
- [x] Fase 4 udført 03.12: CodeQL grøn på PR #21, 1.7.1 udgivet på GitHub og flettet ind i `main`. Kodescanning 0 åbne og Dependabot 0 åbne.

## Fase 3 - åbne punkter fra 1.7.0

- [ ] Optælling: MI04-scriptet (`pidoc-count.vbs`) har formentlig samme svaghed som serienummerscriptet havde, når et dokument allerede er talt i SAP. Ikke undersøgt.
- [ ] Optælling: skriv SAP's Check-fejl (række, SERIAL24, SERNR, ERROR_MSG) og antal sendte numre i main.log. Fejlen `0000000049` på INT4100-7820-0-R (100001034) er stadig uforklaret, se fase 2b i `plans/development-1.7.0.md`.
- [ ] Afprøv i hånden i 1.7.0: Fortryd bogført, Tilbage og Ret antal (dialogerne), og Finland-ændringen ved Comment (Klaus).
- [ ] En manager trykker Bogfør på 100001099 (MI20), hvis det ikke er gjort.
- [ ] TRR-tilføjelserne fra 1.6.9: afprøvning med QS4. Se Step 5 i `plans/optaelling-trr-tilfoejelser-plan.md`.
- [ ] `verify-packaged-release` blev ikke kørt for 1.7.0, fordi 1.6.9 kørte på PC'en.

## Fase 4 - senere, kun efter godkendelse

- [x] Releasebuild 1.7.1 (03.12.2026, godkendt af Jacob): `develop/1.7.1` ved `144b9b2`, `npm.cmd run electron:build`, `release/Supply Chain Hub-1.7.1-win.zip` (242.810.916 bytes, SHA-256 `c823715bf8255979555dd8e6cacc36c6df13689e870b2e2ba12241d00eb5f3a3`). Tests før build: tsc 0 fejl, node-tests 2561 bestået (1 skip), vitest 1916 bestået (1 skip). CodeQL på PR #21 (`144b9b2`) grøn: kun de fire afviste fund. app.asar kontrolleret for version 1.7.1 og rettelserne. `verify-packaged-release` ikke kørt, fordi Supply Chain Hub 1.7.0 kørte på PC'en.
- 1.7.1 udgives KUN på GitHub. Den lægges ikke ud på opdateringsdrevet på M: (Jacobs beslutning 03.12). Kollegerne bliver på 1.7.0, til 1.7.2 er klar.
- [x] GitHub-release og push af `develop/1.7.1`, `release/1.7.1` og tag `v1.7.1` (03.12.2026): releasen står som "Latest" med `Supply.Chain.Hub-1.7.1-win.zip` (242.810.916 bytes), SHA-256 `c823715bf8255979555dd8e6cacc36c6df13689e870b2e2ba12241d00eb5f3a3`, samme som lokalt. Tagget og `release/1.7.1` peger på `8ca2441`. Før push blev de nye commits gennemsøgt for nøgler uden fund. Husk den fulde commit-id til `github-ops.cjs release` (den korte gav 422 ved 1.7.0).
- [x] PR #21 (`release/1.7.1` til `main`) flettet 03.12 med `github-ops.cjs merge-pr` og grønne tjek: `main` står på 1.7.1 (`19991a9`). PR #16 til #20 lukkede af sig selv som flettet.
- [x] Kontrolleret på GitHub efter fletningen: kodescanning på `main` 0 åbne (4 afviste, 8 rettede), Dependabot 0 åbne (før 53).
- [ ] Ikke udgivet på opdateringsdrevet på M:, og det skal den heller ikke (se ovenfor).

## Backlog

- Overtaget fra 1.7.0:
  - Optælling: værdi ud fra indkøbsværdi (mangler et eksempel på et materiale med forkert værdi).
  - Optælling: åbne samtidighedsscenarier i `plans/optaelling-e2e-test.md`.
  - 3.11/3.12 og fase 6 småting i `plans/arbejdsvaerktoejer-gennemgang.md`.
  - Notifikationsklokken ved "anmod om at være med" er ikke prøvet live.
  - Evt. vise `onWaiting` fra SAP-køen som hint i UI'et.
- IT-sag (ikke kode): filserveren `\\VM-MSDK-2` er periodisk 5 til 9 s om at OPRETTE nye filer. Se `plans/responsiv-app.md`.
- `npm run lint` virker ikke, fordi der ikke er nogen `eslint.config.js`.
- Cube Basher: three.js-kopien i `public/games/cube-basher/vendor/three` har 556 filer (22,0 MB), men spillet indlæser kun 13 (1,3 MB): `build/three.module.js` og syv tilføjelser med deres egne importer. De 543 ubrugte filer kan fjernes, så appen bliver mindre og kodescanningen får mindre støj. Afprøv med `scripts/verify-cube-basher.cjs` bagefter.
- Ældre backlog: `plans/development-1.7.0.md`.

## Lokal opstart

Fra denne mappe i første PowerShell-terminal (brug en anden port end 1.7.0):

```powershell
npm.cmd run dev -- --host 127.0.0.1 --port 5072 --strictPort
```

Fra denne mappe i anden PowerShell-terminal:

```powershell
$env:ELECTRON_START_URL = 'http://127.0.0.1:5072'
$env:TCD_HUB_USER_DATA_DIR = "$env:APPDATA\tcd-hub-dev-171"
& '.\node_modules\electron\dist\electron.exe' .
```

Brug Electron-vinduet til normal Hub-login. Browseren har ikke samme auth-bridge.
Luk dev-vinduet via X-knappen (aldrig force-kill), så der ikke efterlades en forladt lås på M:.
