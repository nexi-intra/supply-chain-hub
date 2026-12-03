# Kodescanning (CodeQL) - plan for 1.7.1

Oprettet: 2026-12-03. Hører til fase 2 i [development-1.7.1.md](./development-1.7.1.md).

## Baggrund

GitHub viser tre slags advarsler for `nexi-intra/supply-chain-hub`:

1. **Dependabot (pakker): 53 på `main`.** `main` står på 1.5.7. Vores udgivne kode har 2, og de er rettet på `develop/1.7.1` (`npm audit` 0).
2. **Kodescanning (CodeQL): 11 åbne på `main`**, og 15 fund i den nuværende kode (PR #20, `release/1.7.0`).
3. De to hænger sammen: `scripts/github-ops.cjs merge-pr` nægter at flette en PR, når et tjek fejler. CodeQL-tjekket fejler på alle PR'er siden 1.6.7 (#16 til #20), og derfor er `main` blevet stående på 1.5.7, så Dependabot bliver ved med at vise de gamle pakker.

Vejen til nul advarsler er altså: ret CodeQL-fundene, udgiv 1.7.1, og flet `release/1.7.1` ind i `main` med grønt tjek.

## De 15 fund (CodeQL på `release/1.7.0`, 03.12.2026)

| # | Sted | Fund | Vurdering |
|---|------|------|-----------|
| 1 | `electron/authService.cjs:13` | Adgangskode hashet med for lille indsats | `sessionKey` (sha256) bruges også på `user.password` til `credentialHash` i sessionen. Selve adgangskoden hashes med PBKDF2 (150.000). Kræver vurdering, se fase 2 |
| 2 | `electron/docxText.cjs:44` | Ufuldstændig fjernelse af tags | Tekst fra Word renses med ét gennemløb. Nem at rette |
| 3 | `src/lib/sanitizeHtml.ts:20` | Tjek af link-typer mangler `data:` og `vbscript:` | Kun `javascript:` fjernes. Nem at rette, men billeder fra Word bruger `data:image` og skal stadig virke |
| 4 | `src/components/GuideViewer.tsx:34` | Tekst fra siden brugt som HTML/adresse | `downloadBlob` sætter `anchor.href`. Skal spores tilbage til kilden |
| 5 til 13 | `src/App.tsx:351`, `AnnouncementsBoard.tsx:34` (2), `SickLeaveDialog.tsx:35`, `UserProfile.tsx:68`, `src/lib/sickLeave.ts:22` (3), `src/views/Hub.tsx:147` | Usikker tilfældighed | `Math.random()` bruges til id'er (session-id i `App.tsx:93`, `sick-…` og `email-…` i `sickLeave.ts`, `assignment_…` i `Hub.tsx:568` m.fl.), som ender i brugerens session og i gemte poster |
| 14 | `public/games/cube-basher/vendor/three/build/three.module.js:324` | Usikker tilfældighed | Indkøbt kode (three.js) til et spil. Ikke vores kode |
| 15 | `public/games/cube-basher/vendor/three/examples/jsm/libs/opentype.module.js:12086` | For bredt tegninterval i regulært udtryk (mellem) | Indkøbt kode. Ikke vores kode |

## Fase 1 - de sikre rettelser i egen kode (ingen ændring af dataformat)

Udført 03.12.2026.

- [x] Fælles hjælpere i `src/lib/utils.ts`: `randomSuffix(længde)` (0-9a-z) og `randomHex(bytes)` fra `crypto.getRandomValues`, uden skævhed (bytes over 251 springes over). `newId` bruger `randomSuffix`. Ingen kode læser den tilfældige del af id'erne (kontrolleret: kun præfikserne `file_` og `session_` bliver tjekket), og formen er uændret, så 1.7.0 og 1.7.1 læser hinandens poster.
- [x] Fund 5 til 13 rettet ved kilden: `newId` (ca. 60 kald), `sick-…` og `email-…` i `src/lib/sickLeave.ts`, `file_…` i `src/lib/fileStorage.ts` (2 steder), `assignment_…` i `src/views/Hub.tsx`, mail-id i `src/components/EmailNotifications.tsx` og reserve-tokenet `session_…` i `src/App.tsx` (bruges kun uden for Electron; i appen kommer tokenet fra hovedprocessen). Animationer, spil, ventetid med tilfældigt udsving og den døde reserve i `newActionId` (`crypto.randomUUID` findes altid i Electron) er ikke rørt.
- [x] `sanitizeHtml.ts` (fund 3): ny ren funktion `isSafeAttribute`. Adresser (`href`, `src`, `xlink:href`, `action`, `formaction`) beholdes kun uden link-type (relative og `#`) eller med `http`, `https`, `mailto` og `tel`. `data:image/` kun i `src` på `<img>`. Blanke og kontroltegn tæller ikke med i link-typen. Den gamle regel slap 8 af testens 13 farlige tilfælde igennem, bl.a. `vbscript:`, `data:text/html` og `javascript:` skjult med tabulator. `file:` fjernes også; hovedprocessen åbnede dem ikke i forvejen (`setWindowOpenHandler` tillader kun `http`, `https` og `mailto`).
- [x] `docxText.cjs` (fund 2): teksten tages nu direkte ud af `<w:t>` med en fangstgruppe i stedet for at fjerne tags bagefter. Samtidig rettet en fejl, som den nye test afslørede: tabulator og linjeskift mellem tekststykker blev ikke til mellemrum, så ord blev skrevet sammen i Huberts guideindeks ("pallenog").
- [x] `GuideViewer.tsx:34` (fund 4): sporet. `downloadBlob` får en fil, brugeren selv har valgt eller hentet fra M:, laver en `blob:`-adresse og gemmer filen med `download`. Der vises ingen HTML, og adressen kan ikke være andet end `blob:`. Ingen reel svaghed og ingen kodeændring. Flyttet til fase 3 som et fund, der skal afvises med begrundelse.
- [x] Tests først: `src/lib/utils.test.ts` (4), `src/lib/sickLeave.test.ts` (1), ny test i `src/lib/fileStorage.test.ts` (1), `src/lib/sanitizeHtml.test.ts` (23) og `electron/docxText.test.cjs` (2). Alle set fejle før rettelsen. De tre én-linjes kald i `App.tsx`, `Hub.tsx` og `EmailNotifications.tsx` har ingen egen test (ren videresendelse til den testede hjælper).
- [x] Verifikation: tsc 0 fejl, `npm.cmd test`: node-tests 2561 bestået (1 skip), vitest 1916 bestået (1 skip). I de to første fulde kørsler fik den kendte `assistantWorker`-test timeout (30 s under fuld belastning). Den bestod 18 af 18 alene og i to fulde kørsler bagefter; uændret 1.7.0 bestod også.
- [x] "Hvad er nyt" har en 1.7.1-post (Huberts Word-tekst og sikkerhed).
- [ ] Ikke afprøvet i hånden: en Word-guide med billeder vist med original formatering (billederne skal stadig vises), og et upload af et billede.

## Fase 2 - login-sessionen (fund 1), vurdering før ændring

- [ ] Afklar hvad `user.password` indeholder, når `credentialHash` laves: altid PBKDF2-strengen, eller kan en gammel adgangskode i klartekst stadig nå derhen (`effectiveUpgrade`)?
- [ ] Hvis det altid er PBKDF2-strengen: ingen reel svaghed. Afvis fundet på GitHub med begrundelse.
- [ ] Hvis klartekst kan forekomme: design en rettelse (fx HMAC med enhedens hemmelighed), hvor 1.7.0 og 1.7.1 stadig kan bruge de samme sessioner på M:. Ingen ændring af sessionformatet uden en plan for side om side.

## Fase 3 - fund, der ikke er reelle svagheder (fund 4, 14 og 15)

- [ ] Fund 4 (`GuideViewer.tsx:34`, download af en fil): afvis på GitHub med begrundelsen fra fase 1. Kræver Jacobs godkendelse.
- [ ] Fund 14 og 15 (three.js i Cube Basher): vælg at opdatere den medfølgende three.js, eller afvis de to fund på GitHub som tredjepartskode, der ikke bruges i sikkerhedssammenhæng. Afvisning på GitHub kræver Jacobs godkendelse.

## Fase 4 - verifikation og fletning (kun efter godkendelse)

- [ ] Push `develop/1.7.1`, og lad CodeQL scanne en PR. Alle fund skal være væk eller afvist med begrundelse.
- [ ] Releasebuild og GitHub-release af 1.7.1 (se fase 4 i `development-1.7.1.md`).
- [ ] PR fra `release/1.7.1` til `main`, grønt CodeQL-tjek, flet med `node scripts/github-ops.cjs merge-pr <nr> <head-sha>`.
- [ ] Luk de overhalede PR'er #16 til #20.
- [ ] Kontroller på GitHub: Dependabot 0 og kodescanning 0 åbne på `main`.
