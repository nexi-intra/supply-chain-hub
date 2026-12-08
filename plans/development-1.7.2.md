# Supply Chain Hub 1.7.2 - lokal udvikling

Oprettet: 2026-12-03. Ingen build til udgivelse, release eller push uden godkendelse.

## Udgangspunkt

- Baseline: `develop/1.7.1` ved commit `1086a80` (1.7.1 er udgivet på GitHub, tag `v1.7.1` på `8ca2441`, og flettet ind i `main`).
- Kollegerne kører 1.7.0. 1.7.1 er KUN udgivet på GitHub og er ikke lagt ud på opdateringsdrevet på M:. 1.7.2 bliver derfor den næste version, kollegerne får, og den indeholder også alt fra 1.7.1. "Side om side" gælder altså 1.7.0 og 1.7.2.
- Git: repo `C:\Supply Chain Tools\Supply Chain Hub\supply-chain-hub-github` (klon af `nexi-intra/supply-chain-hub`). Denne mappe er worktree på `develop/1.7.2`. `Supply-Chain-Hub 1.7.1` er worktree på `develop/1.7.1` og forbliver uændret.
- Ikke-versionerede dele kopieret fra 1.7.1: `node_modules`, `dist/translation` (neural oversættelse i dev) og `.superpowers`. Ikke kopieret: `release/` og resten af `dist/`.
- Appens konfiguration (`supply-chan-hub.config`) peger på de rigtige fælles data på M:.
  Lokal udvikling er IKKE et isoleret datamiljø. Brug lokale kopier af M:-data til tests (se `plans/arbejdsvaerktoejer-gennemgang.md`).
- Kun én instans pr. brugerprofil. Brug `TCD_HUB_USER_DATA_DIR` til en separat dev-profil, fx `%APPDATA%\tcd-hub-dev-172`.
- Intet nyt dataformat på M: uden en plan for, at 1.7.0 og 1.7.2 kører side om side på de samme filer.
- Diagnose: `%APPDATA%\tcd-hub\logs\main.log` (+ `main.1.log`) og lokale crash-dumps i `%APPDATA%\tcd-hub\Crashpad`.
- Tip: `npm.ps1` er blokeret af execution policy. Brug `npm.cmd` (fx `npm.cmd test`).
- GitHub er i nul pr. 03.12: Dependabot 0 åbne, og kodescanning (CodeQL) 0 åbne på `main`. CodeQL kører på hver PR mod `main`, og `scripts/github-ops.cjs merge-pr` fletter kun med grønne tjek. Nye id'er laves med `randomSuffix`/`newId` fra `src/lib/utils.ts`, aldrig `Math.random()`. Se `plans/kodescanning-codeql-plan.md`.

## Fase 1 - klargøring

- [x] Worktree `Supply-Chain-Hub 1.7.2` på ny gren `develop/1.7.2` fra `develop/1.7.1`.
- [x] Kopiér `node_modules`, `dist/translation` og `.superpowers` fra 1.7.1 (filantal kontrolleret: 62.489 / 3 / 420).
- [x] Opdater package.json og begge rodversioner i package-lock.json til 1.7.2 (`npm.cmd version 1.7.2 --no-git-tag-version`).
- [x] Verifikation af den nye mappe: tsc 0 fejl, node-tests 2561 bestået (1 skip), vitest 1916 bestået (1 skip). Første fulde kørsel fik den kendte `assistantWorker`-timeout (30 s). Den rammer typisk første kørsel i en nykopieret mappe og bestod i kørslen bagefter.
- [x] Commit "Prepare development for version 1.7.2" (lokalt).

## Fase 2 - forslag og rettelser

Fyldes ud, efterhånden som Jacob kommer med forslag og rettelser.

- [x] Guide-adgang på tværs af teams: permanent adgang til den fjernes, notifikationer til manager og ansøger, team-anmodninger og "Fra andre teams". Design: `plans/guide-adgang-1.7.2-design.md`. Plan: `plans/guide-adgang-1.7.2-plan.md`.
  - Bygget 07.12 i 10 opgaver med review pr. opgave og en samlet review. tsc 0 fejl, node 1341/1341, vitest 1961 bestået.
  - Hovedårsagen til "det virker ikke": i det andet teams fane blev guidefremviseren aldrig vist (den lå efter et tidligt `return`), så "Se guide" gjorde ingenting. Derudover udløb adgangen efter 2 døgn, og ingen fik notifikationer.
  - Mangler: afprøvning i hånden med to brugere, side om side med 1.7.0 og Huberts `guide-access`-vejledning (se planens fase 4).
- [x] Forslag til ændringer og fejlrapporter i guides (fx en sætning der ikke giver mening). Design: `plans/guide-fejlmeldinger-1.7.2-design.md`. Plan: `plans/guide-fejlmeldinger-1.7.2-plan.md`.
  - Bygget 07.12 i 7 opgaver med review pr. opgave og en samlet review. tsc 0 fejl, node 1381/1381, vitest 1987 bestået.
  - Fejlmeldinger gemmes i `_shared/guide-feedback` (ny nøgle, 1.7.0 ignorerer den). Folk, der er slettet fra en 1.7.0-klient, bliver pseudonymiseret ved næste skrivning.
  - Mangler: afprøvning i hånden med to brugere og side om side med 1.7.0 (se planens fase 3).

## Fase 3 - åbne punkter fra 1.7.0 og 1.7.1

- [ ] Optælling: MI04-scriptet (`pidoc-count.vbs`) har formentlig samme svaghed som serienummerscriptet havde, når et dokument allerede er talt i SAP. Ikke undersøgt.
- [ ] Optælling: skriv SAP's Check-fejl (række, SERIAL24, SERNR, ERROR_MSG) og antal sendte numre i main.log. Fejlen `0000000049` på INT4100-7820-0-R (100001034) er stadig uforklaret, se fase 2b i `plans/development-1.7.0.md`.
- [ ] Afprøv i hånden: Fortryd bogført, Tilbage og Ret antal (dialogerne fra 1.7.0), Finland-ændringen ved Comment (Klaus), en Word-guide med billeder vist med original formatering og upload af et billede (1.7.1).
- [ ] En manager trykker Bogfør på 100001099 (MI20), hvis det ikke er gjort.
- [ ] TRR-tilføjelserne fra 1.6.9: afprøvning med QS4. Se Step 5 i `plans/optaelling-trr-tilfoejelser-plan.md`.
- [ ] `verify-packaged-release` er ikke kørt for 1.7.0 og 1.7.1, fordi Supply Chain Hub kørte på PC'en. Kør den for 1.7.2 med Hub'en lukket.

## Fase 4 - senere, kun efter godkendelse

- [ ] Releasebuild 1.7.2 (`npm.cmd run electron:build`). Commit før et build, og tjek `git status` bagefter (electron-builder overskrev `package.json` under 1.7.0-buildet).
- [ ] Push `develop/1.7.2` og `release/1.7.2`, PR mod `main`, grønt CodeQL-tjek.
- [ ] GitHub-release og tag `v1.7.2`. Brug den fulde commit-id til `github-ops.cjs release`.
- [ ] Flet PR'en med `node scripts/github-ops.cjs merge-pr <nr> <head-sha>`.
- [ ] Udgiv zip'en på opdateringsdrevet på M: (brugerens trin). "Hvad er nyt" viser så både 1.7.1 og 1.7.2 for kollegerne.

## Backlog

- Cube Basher: three.js-kopien i `public/games/cube-basher/vendor/three` har 556 filer (22,0 MB), men spillet indlæser kun 13 (1,3 MB). De 543 ubrugte filer kan fjernes. Afprøv med `scripts/verify-cube-basher.cjs` bagefter.
- GitHub: fem gamle Dependabot-PR'er med versionsopdateringer står åbne (#2 til #6: sonner, octokit, cross-env, react-select og react-menubar). De er ikke sikkerhedsadvarsler.
- Den lokale gren `main` i `supply-chain-hub-github` har en gammel lokal fletning (`8d83a3b`) og følger ikke `origin/main` (`19991a9`). Brug `origin/main`.
- Optælling: værdi ud fra indkøbsværdi (mangler et eksempel på et materiale med forkert værdi).
- Optælling: åbne samtidighedsscenarier i `plans/optaelling-e2e-test.md`.
- 3.11/3.12 og fase 6 småting i `plans/arbejdsvaerktoejer-gennemgang.md`.
- Notifikationsklokken ved "anmod om at være med" er ikke prøvet live.
- Evt. vise `onWaiting` fra SAP-køen som hint i UI'et.
- IT-sag (ikke kode): filserveren `\\VM-MSDK-2` er periodisk 5 til 9 s om at OPRETTE nye filer. Se `plans/responsiv-app.md`.
- `npm run lint` virker ikke, fordi der ikke er nogen `eslint.config.js`.
- Ældre backlog: `plans/development-1.7.1.md`.

## Lokal opstart

Fra denne mappe i første PowerShell-terminal (brug en anden port end 1.7.1):

```powershell
npm.cmd run dev -- --host 127.0.0.1 --port 5073 --strictPort
```

Fra denne mappe i anden PowerShell-terminal:

```powershell
$env:ELECTRON_START_URL = 'http://127.0.0.1:5073'
$env:TCD_HUB_USER_DATA_DIR = "$env:APPDATA\tcd-hub-dev-172"
& '.\node_modules\electron\dist\electron.exe' .
```

Brug Electron-vinduet til normal Hub-login. Browseren har ikke samme auth-bridge.
Luk dev-vinduet via X-knappen (aldrig force-kill), så der ikke efterlades en forladt lås på M:.
