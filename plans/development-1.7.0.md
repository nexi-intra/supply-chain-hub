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

## Fase 2 - vigtig rettelse i Optælling

- [ ] Beskriv fejlen: hvad sker der, hvem oplever det (TCD/TRR), og hvordan genskabes den.
- [ ] Find årsagen i koden (`electron/warehouse/` og `src/views/warehouse/`) før der rettes noget.
- [ ] Skriv en test, der fejler på grund af fejlen, og ret den derefter.
- [ ] Kontroller at rettelsen virker side om side med 1.6.9 på de samme M:-filer.
- [ ] Afprøv i dev-vinduet på en lokal kopi af M:-data.
- [ ] Registrer rettelsen i `src/lib/changelog.ts` under en ny 1.7.0-post.

## Fase 3 - åbne Optælling-punkter fra 1.6.9

- [ ] TRR-tilføjelser (blocked for TRR, eksport af serienumre, fælles import af materialedokument, 24-cifrede serienumre): afprøvning med QS4. Se Step 5 i `plans/optaelling-trr-tilfoejelser-plan.md`.
- [ ] Start dev-vinduet og kontroller login, forsiden og et Optælling-dokument på en lokal kopi (åbent siden 1.6.9).

## Fase 4 - senere, kun efter godkendelse

- [ ] Releasebuild 1.7.0 (`npm.cmd run electron:build`).
- [ ] GitHub-release og push af `develop/1.7.0`, `release/1.7.0` og tag `v1.7.0`.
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
