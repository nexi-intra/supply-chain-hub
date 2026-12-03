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

- [ ] Fælles hjælper til id'er med `crypto.randomUUID()` / `crypto.getRandomValues` i `src/lib`. Behold præfiks og tidsstempel i id'erne (`sick-<tid>-<tilfældig>`), så 1.7.0 og 1.7.1 kan læse hinandens poster. Tjek først, at ingen kode læser den tilfældige del.
- [ ] Skift de `Math.random()`, der laver id'er eller nøgler (fund 5 til 13), til hjælperen. Lad animationer og spil være.
- [ ] `sanitizeHtml.ts`: tillad kun kendte link-typer (`http`, `https`, `mailto`, `tel`, relative og `#`), og `data:image/` kun i `src` på billeder. Test med `javascript:`, `vbscript:`, `data:text/html` og et Word-billede.
- [ ] `docxText.cjs`: gentag fjernelsen af tags, til teksten ikke ændrer sig. Test med indlejrede tags.
- [ ] `GuideViewer.tsx:34`: spor, hvilken tekst der når `anchor.href`, og ret ved kilden.
- [ ] Tests først for hver rettelse (skal fejle uden rettelsen). tsc, vitest og node-tests grønne.

## Fase 2 - login-sessionen (fund 1), vurdering før ændring

- [ ] Afklar hvad `user.password` indeholder, når `credentialHash` laves: altid PBKDF2-strengen, eller kan en gammel adgangskode i klartekst stadig nå derhen (`effectiveUpgrade`)?
- [ ] Hvis det altid er PBKDF2-strengen: ingen reel svaghed. Afvis fundet på GitHub med begrundelse.
- [ ] Hvis klartekst kan forekomme: design en rettelse (fx HMAC med enhedens hemmelighed), hvor 1.7.0 og 1.7.1 stadig kan bruge de samme sessioner på M:. Ingen ændring af sessionformatet uden en plan for side om side.

## Fase 3 - indkøbt kode (fund 14 og 15)

- [ ] Vælg: opdater den medfølgende three.js i Cube Basher, eller afvis de to fund på GitHub som tredjepartskode, der ikke bruges i sikkerhedssammenhæng. Afvisning på GitHub kræver Jacobs godkendelse.

## Fase 4 - verifikation og fletning (kun efter godkendelse)

- [ ] Push `develop/1.7.1`, og lad CodeQL scanne en PR. Alle fund skal være væk eller afvist med begrundelse.
- [ ] Releasebuild og GitHub-release af 1.7.1 (se fase 4 i `development-1.7.1.md`).
- [ ] PR fra `release/1.7.1` til `main`, grønt CodeQL-tjek, flet med `node scripts/github-ops.cjs merge-pr <nr> <head-sha>`.
- [ ] Luk de overhalede PR'er #16 til #20.
- [ ] Kontroller på GitHub: Dependabot 0 og kodescanning 0 åbne på `main`.
