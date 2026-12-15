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

Udført 03.12.2026. Konklusion: ingen reel svaghed og ingen kodeændring. Fundet skal afvises på GitHub med begrundelse (fase 3).

- [x] Hvad CodeQL ser: `sessionKey` (sha256) får `user.password` i `actorFrom` og ved login, og gemmer resultatet som `credentialHash` i sessionen.
- [x] Hvad `user.password` er: den GEMTE værdi, ikke den indtastede adgangskode. Alle steder, der skriver en adgangskode, hasher den først med PBKDF2 (150.000 gennemløb, tilfældigt salt): `hashPassword` i `electron/authService.cjs` og `src/lib/passwords.ts`, brugt ved oprettelse, ændring og nulstilling. Hovedprocessen håndhæver det: `electron/userPolicy.cjs` afviser enhver adgangskode i en brugeropdatering, der ikke har formen `pbkdf2$150000$<salt>$<hash>`, så klartekst kan ikke skrives til M: gennem appen.
- [x] Hvad `credentialHash` bruges til: et fingeraftryk af den gemte hash, så en ændret eller nulstillet adgangskode afslutter alle sessioner. Det er ikke lagring af adgangskoder. Den, der kan læse `active-sessions`, får ingen fordel: for at prøve et gæt skal man stadig bruge saltet fra `users` og lave PBKDF2-arbejdet.
- [x] Kan klartekst nå frem? Kun for en gammel konto uden `pbkdf2$`, og kun hvis den logger ind, mens en kontomigrering ikke er afsluttet (`recovering`, kun creator-kontoen). Ellers opgraderer login den gamle adgangskode, før sessionen laves.
- [x] De rigtige data (kun antal, ingen navne eller værdier): 52 konti i 7 hubs (BPO, PIM, SCN, SCT, TCD, TRR, TSS). Alle 52 er `pbkdf2$150000$…`. 0 i klartekst og 0 uden adgangskode.
- [x] Dækket af eksisterende tests i `electron/authService.test.cjs`: login opgraderer en gammel adgangskode og gemmer kun en signeret token-hash, nulstilling tilbagekalder adgang, og ændring af adgangskode afslutter sessioner.
- [x] Fravalgt: HMAC med enhedens hemmelighed eller en langsom hash i stedet for sha256. Det giver ingen sikkerhedsgevinst, CodeQL ville formentlig stadig pege på det (reglen accepterer kun en langsom hash, når værdien kommer fra et felt, der hedder `password`), og det ville logge alle ud ved opdatering, fordi 1.7.0 og 1.7.1 deler sessioner.
- [x] Eneste ændring: en kommentar ved `credentialHash` i `actorFrom`, der forklarer hvad værdien er.
- Bemærkning: støtten til gamle adgangskoder i klartekst (`verifyPassword`) findes stadig i koden. Den er ikke fjernet, fordi en gendannet gammel backup ellers kunne låse en konto ude.

## Fase 3 - fund, der ikke er reelle svagheder (fund 1, 4, 14 og 15)

Udført 03.12.2026 (godkendt af Jacob). De fire fund er afvist på GitHub med begrundelse på engelsk ved hvert fund. En afvisning kan åbnes igen under Security.

- [x] #10 (fund 1, `authService.cjs`, `credentialHash`): afvist som falsk positiv med begrundelsen fra fase 2.
- [x] #12 (fund 4, `GuideViewer.tsx`, download af en fil): afvist som falsk positiv. Filen gemmes fra en `blob:`-adresse med `download`; intet vises som HTML.
- [x] #3 (fund 14, `three.module.js`): afvist som falsk positiv. Tredjepartskode; `Math.random` laver id'er til 3D-objekter i spillet.
- [x] #1 (fund 15, `opentype.module.js`): afvist som "won't fix". Tredjepartskode, som appen aldrig indlæser (bruges kun af `TTFLoader`).
- [x] At opdatere three.js er fravalgt: nyere versioner laver stadig id'er med `Math.random` i `generateUUID` og har stadig `opentype.module.js` med (min viden om three.js, ikke kontrolleret mod en ny download), så fundene ville blive.
- [x] Kontrolleret på GitHub bagefter: `main` har 7 åbne fund (#2, #5 til #9 og #11), 4 afviste og 1 rettet. De 7 åbne og de 4 nye i PR #20 (#13 til #16) er alle rettet i fase 1 og lukker, når rettelserne når `main`.
- Fundet undervejs: Cube Basher indlæser kun 13 af de 556 filer i three.js-kopien (1,3 af 22,0 MB). Resten er ubrugt. Står i backloggen i `development-1.7.1.md`.

## Fase 4 - verifikation og fletning (kun efter godkendelse)

- [x] Push `develop/1.7.1` og `release/1.7.1`, PR #21 mod `main` (03.12). CodeQL grøn på `144b9b2`: scanningen fandt kun de fire afviste fund (#1, #3, #10 og #12). De 11 rettelser fra fase 1 er dermed bekræftet.
- [x] Releasebuild af 1.7.1 (se fase 4 i `development-1.7.1.md`).
- [x] GitHub-release `v1.7.1` (03.12), kun på GitHub og ikke på opdateringsdrevet.
- [x] PR #21 fra `release/1.7.1` til `main`: grønt CodeQL-tjek, flettet med `node scripts/github-ops.cjs merge-pr 21 <head-sha>` (`19991a9`).
- [x] De overhalede PR'er #16 til #20 lukkede af sig selv som flettet, da deres commits kom med ind i `main`.
- [x] Kontrolleret på GitHub efter scanningen af den nye `main`: kodescanning 0 åbne (4 afviste, 8 rettede) og Dependabot 0 åbne.
- Tilbage på GitHub: fem gamle Dependabot-PR'er med versionsopdateringer (#2 til #6: sonner, octokit, cross-env, react-select og react-menubar). De er ikke sikkerhedsadvarsler og er ikke rørt.
