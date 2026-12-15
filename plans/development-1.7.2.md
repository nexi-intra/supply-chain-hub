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

### Blocked stock i MI04 (lokal afprøvning)

**Mål:** Når en admin vælger "Læg antal på", skal blocked stock bruge MI04 til både antal og korte serienumre. Det gælder også allerede printede dokumenter. Ingen ændring af roller, unrestricted stock eller delte data under udvikling.

**Valg:** Lokal afprøvning før en admin tester i QS4, frem for at vente på en SAP GUI-optagelse. Et rent transaktionsskift ville smide serienumrene væk. Bevar derfor serienummerstyring som en separat regel og stop ved ukendte SAP-felter. Kun brugeren må gemme.

**Fase 1. Regler og data** (`electron/warehouse/core/piDocs.cjs`, `piDocService.cjs`)

- [x] Vis med test at `transactionFor({stockType:'blocked', serialManaged:true})` skal give `MI04`. Bevar `PIDOC_MIXED` for tilbehør med og uden serienumre.
- [x] Test et printet dokument med gammelt transaktionsnavn. Send `entries: [{material, qty, serials}]` til `enterCounts` med dagens korte liste. Bevar nulbekræftelse, afvis forkert SAP-system og hold serienumrene ude af journalen. PS4 beholder den gamle transaktion under forsøget.

**Fase 2. MI04** (`electron/warehouse/sapPiDocs.cjs`, `sap/pidoc-count.vbs`)

- [x] Test at ugyldige eller dublerede numre afvises før SAP, at listen når MI04-scriptet intakt og at manglende verifikation ikke giver status talt.
- [x] Afgræns serienummerfunktionen til QS4 klient 100. Kontrollér materialet og serienummerfelterne, også når SAP allerede har udfyldt numre. Stop før overdragelse ved afvigelser. Kontrollér efter Gem at SAP viser materialet, antal og antal serienumre. Ingen automatisk Gem.
- [x] Lokalt: `node --test electron\warehouse\core\piDocs.test.cjs electron\warehouse\piDocService.test.cjs electron\warehouse\sapPiDocs.test.cjs electron\warehouse\sapScripts.test.cjs`. 108 bestået. Testen kontrollerer også VBScript og sammenligning af lister, men åbner ikke SAP.

**Fase 3. Manuel test før produktion**

- [x] 15.12.2026: Hent fra SAP i managerens 1.7.2 med separat lokal datamappe og profil, QS4 klient 100, uden simulerede svar. Forhåndsvisningen for D000, Terminaler, Blocked viste 11 materialer, 285 stk. og 285 serienumre. Dette er en læsetest, ikke en MI04-test.
- [x] Lokal testadmin (admin.qs4@example.test) i samme lokale testmappe. Rollen er givet med appens egen rollefunktion. Testbrugeren findes kun lokalt.
- [x] 15.12.2026, dokument 105000917 (INT4100-3841-0, 12 stk.): MI04 viste serienummervinduet (SAPLIPW1 0300, felterne RIPW0-MATNR og RIPW0-SERNR i tabellen SAPLIPW1TC_SERIAL_NUMBERS). Appen udfyldte de 12 korte serienumre, og admin gemte. SAP har antal 12 og præcis de 12 serienumre fra dagens liste (kontrolleret i MI05, Change Serial Numbers Entered).
- [x] Fejl fundet: appens efterkontrol krævede SERNR_COUNT i ZMS_COUNT_SERIAL, men den tæller ikke serienumre fra MI04. Dokumentet endte derfor som ukendt. Rettet: efterkontrollen læser serienumrene i MI05 (vinduet lukkes med Continue, sessionen lukkes uden Gem). Afvigende serienumre giver `serials-differ` og PIDOC_NOT_COUNTED. Afprøvet mod 105000917 i QS4 med den rigtige liste (ingen forskel) og en forkert liste (afvigelse fundet).
- [x] Rulning: tabellen viser 16 linjer, cellernes linjenumre tæller fra første viste linje, og SAP ignorerer en rulleposition over maksimum. Indtastning og kontrol går nu side for side, så lister over 16 serienumre virker. Testet med en simuleret tabel med samme opførsel.
- [x] F12 i serienummervinduet giver et bekræftelsesvindue, der ikke tager F12, så `/i` ikke når sessionen. `CloseOwnSession` lukker nu sessionen fra forbindelsen, når det sker, så der ikke efterlades en låst MI04- eller MI05-session.
- [x] Dokumentlinjen i appen viser nu antal serienumre lagt på, når dokumentet er talt.
- [x] 105000917 afklaret med Tjek i SAP (gemt) og bogført af manageren 15.12 kl. 9.14.
- [x] 105000918 (R092-0038, blocked tilbehør med serienumre): MI04 fik 328 serienumre (21 sider med rulning), efterkontrollen i MI05 godkendte dem, og bogføringen gav difference 0 (book 328, talt 328).
- [x] Blocked bruger altid de korte serienumre, uanset serienummerregler: `copySerials` bruger `serialFormat`, og Kopiér-knappen viser aldrig "Lange" for blocked. TCD's regler på M: har i dag ingen regel for blocked (12 regler, alle unrestricted).
- [x] Ventebeskeden under Læg antal på siger nu, hvad der faktisk åbner (`countIn` fra piDocService): MI04 med antal og serienumre for blocked, ZMS_COUNT_SERIAL ellers.
- [ ] Nultælling og flere materialer på samme dokument (brugte terminaler). Ikke testet i QS4. Jacob har valgt at aktivere i PS4 alligevel (15.12.2026).
- [x] Spærringen for PS4 er fjernet tre steder (`transactionFor`, `enterCounts` og `pidoc-count.vbs`) efter Jacobs godkendelse 15.12.2026. Tests: blocked serienumre går til MI04 i både QS4 og PS4, og det rigtige `pidoc-count.vbs` tager serienummerlinjer for ethvert system (kørt mod et system, ingen SAP GUI har, så det aldrig når SAP). Kontrollen "Dokumentet mangler SAP-system" er fjernet. Et dokument fra et andet system afvises stadig.
- [x] Side om side med 1.7.0 (fundet i kodegennemgangen 15.12): 1.7.0 tæller en linje i ZMS_COUNT_SERIAL, når den gemte transaktion siger det, og ellers i MI04 uden serienumre. Linjerne på et spærret dokument med serienumre gemmes derfor stadig med `ZMS_COUNT_SERIAL` (`storedTransaction`), så en 1.7.0-admin bruger sin gamle vej. 1.7.2 vælger MI04 ud fra lagertypen, når der tælles.
- [x] Efter en timeout annullerer `pidoc-count.vbs` åbne popups med højst 5 tryk på F12 (`CancelPopups`, som `CloseOwnSession` også bruger). Før kunne bekræftelsen fra serienummervinduet holde scriptet kørende for evigt.

### Journalen på M: (TRR 15.12.2026)

- [x] To scanneres journalfiler kunne ikke erstattes på M: i 78 minutter (EPERM fra alle PC'er), og badget sagde fejlagtigt Offline. Rettet: en blokeret journalfil flyttes til side, og den nye sættes på plads. Badget skelner mellem Offline og "Ikke gemt på M:", og et klik viser de ventende scanninger. Plan og forløb: `plans/hotfix-journal-upload-1.7.1.md`.

### Tjek i SAP for alle SAP-dokumenter

- [x] Fase 1 til 4: læsescript, sammenligning, "Ret Optælling til SAP" for managers og skærmen. Plan: `plans/sap-dokumentstatus-1.7.2-plan.md`.
- [x] Fase 5: afprøvet i QS4 15.12 (sletning, antal og bogføring uden om appen) og side om side med 1.7.1. Fund: MI02 fjerner et dokument, der slettes før optælling, så "findes ikke" foreslås nu som slettet (Jacobs valg). Rettelserne logges i `sapChecks`, så 1.7.0 og 1.7.1 ikke viser dem forkert.
- [x] Fase 6: kodegennemgang før udgivelse. Fem vigtige og fem mindre fund er rettet med tests. Fire åbne punkter står i planen.

### Øvrige rettelser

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
- [x] `verify-packaged-release` er ikke kørt for 1.7.0 og 1.7.1, fordi Supply Chain Hub kørte på PC'en. Kørt for 1.7.2 med Hub'en lukket (15.12.2026): login åbner i den pakkede 1.7.2 (40.590 ASAR-filer), og Word til PDF virker.

## Fase 4 - senere, kun efter godkendelse

- [x] Releasebuild 1.7.2 (15.12.2026, godkendt af Jacob): `develop/1.7.2` ved `89e3516`, `npm.cmd run electron:build`, `release/Supply Chain Hub-1.7.2-win.zip` (242.864.107 bytes, SHA-256 `5583E2BEDD7A8C90E6DE6C23376C5F15D83C890690854AA9C9EB3E55A216D802`). Tests før build: tsc 0 fejl, node 2659 bestået (den kendte assistantWorker-timeout består alene), vitest 2020 bestået. app.asar kontrolleret for version 1.7.2 og rettelserne, `pidoc-status.vbs` og `pidoc-count.vbs` udpakket og ens med kilden, app.asar i zip'en er den samme som i win-unpacked. `git status` var rent efter buildet.
- [x] Push `develop/1.7.2` og `release/1.7.2`, PR #24 mod `main` (15.12.2026). CodeQL grøn på `ac39a0e` (JavaScript/TypeScript og Python), 0 åbne kodescanningsfund på PR'en og på `main`. Før push blev alle 46 nye commits gennemsøgt for nøgler og kollegers navne uden fund.
- [x] GitHub-release og tag `v1.7.2` på `ac39a0e` (fuld commit-id): `Supply.Chain.Hub-1.7.2-win.zip` (242.864.107 bytes), SHA-256 `5583e2bedd7a8c90e6de6c23376c5f15d83c890690854aa9c9eb3e55a216d802`, samme som lokalt.
- [x] PR #24 flettet med `github-ops.cjs merge-pr` og grønne tjek: `main` står på 1.7.2 (`9de75f6`).
- [ ] Udgiv zip'en på opdateringsdrevet på M: (brugerens trin). "Hvad er nyt" viser så både 1.7.1 og 1.7.2 for kollegerne.
- [ ] Dependabot: tre fund offentliggjort efter 1.7.1 (unzipper 0.10.14 og glob 7.2.3 via exceljs, minimatch 11.0.9 i udviklingsværktøjer). Appen bruger ikke de berørte funktioner. Jacob valgte at udgive 1.7.2 og rette pakkerne i næste version: override `unzipper` til 0.12.5 for exceljs og test Excel-import og rapporter, ret `minimatch`-overriden til 11.0.10, og afvis eller løs glob-fundet (ingen rettelse til glob 7).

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
