# Tjek i SAP for alle SAP-dokumenter (1.7.2)

Oprettet: 15.12.2026.

## Mål

Alle i en optælling kan slå et SAP-dokument op i SAP og se, om det findes, om det er slettet, talt (med antal), har serienumre, og om det er bogført. Når SAP viser noget andet end Optælling, kan en manager med ét klik rette Optælling til det, SAP viser. Rettelsen logges.

## Hvorfor

Kommunikationen til Hub'en kan fejle midt i et SAP-trin, og dokumenter bliver nogle gange slettet eller ændret direkte i SAP. Så ved Optælling ikke, hvad der er sket. Eksempel: 100001133 (D004, PS4) blev slettet i SAP 15.12, men stod stadig som printet i Optælling og blev rettet manuelt i data.

## Beslutninger (Jacob, 15.12.2026)

- Når SAP og Optælling er uenige, viser appen forskellen, og en manager retter med ét klik. Ingen automatisk rettelse.
- Alle i optællingen må trykke Tjek i SAP, fordi det kun læser. Kun managers retter status.

## Fakta fra QS4 (15.12.2026)

- MI03, Display Header Data (Shift+F4, SAPMM07I 0790): `IKPF-ZSTAT` Count Status (tom, A eller X), `IKPF-DSTAT` Adjustment Status (X er bogført), `IKPF-LSTAT` "Delete" Status, `IKPF-XBLNI` og `IKPF-INVNU` er Optællings reference (CP...).
- MI02 fjerner et dokument helt, når det slettes, før det er talt. MI03 siger derefter "Document ... does not exist in calendar year ...". Afprøvet på 105000919 og 105000922. "Slettet" (`LSTAT` X) ses kun, når alle positioner er slettet hver for sig.
- SAP gemmer ingen printstatus. Optælling viser sin egen printoplysning, og et dokument, SAP har talt, er under alle omstændigheder forbi print.
- MI05, Change Serial Numbers Entered (Ctrl+F1 med markøren på linjenummeret): dialogen SAPLIPW1 0300 med `RIPW0-ANZSER` og `RIPW0-SERNR` i tabellen `SAPLIPW1TC_SERIAL_NUMBERS`. Kun mens dokumentet er talt og ikke bogført. Læses side for side og lukkes med Continue. Sessionen lukkes uden Gem. Afprøvet med 12 (105000917) og 328 (105000918) serienumre.
- ZMS_COUNT_SERIAL-listen giver talt (`XZAEL`) og antal (`MENGE`) pr. position. `SERNR_COUNT` tæller kun serienumre lagt på i ZMS_COUNT_SERIAL, ikke dem fra MI04.
- `pidoc-check.vbs` (MI22 ud fra referencen og MI20) bruges i dag kun til dokumenter med ukendt status. Det finder et dokument, Optælling ikke kender nummeret på.

## Fremgangsmåder

- A. Udvid `pidoc-check.vbs` (MI22 og MI20). Fravalgt: den kan ikke se slettet sikkert og ikke serienumre.
- B. Nyt læsescript med MI03-hovedet, ZMS-listen og serienumrene i MI05. **Valgt.**
- C. Automatisk synkronisering i baggrunden. Fravalgt: SAP-køen og egne sessioner skal bruges, når nogen beder om det, og en manager skal bekræfte rettelser.

## Fase 1. Læs dokumentets status i SAP (kun læsning)

- [x] Nyt script `electron/warehouse/sap/pidoc-status.vbs` på listen over læsescripts. Egen session på det system og den klient, Optælling er sat til, engelsk logon som de andre. Læser MI03-hovedet (findes, ZSTAT, DSTAT, LSTAT, reference) og positionerne (F5). Svarer med én JSON-linje.
- [x] Antal og serienumre læses i MI05 kun, når der bedes om det (`counts`), og kun mens dokumentet er talt og hverken bogført eller slettet. MI05 låser dokumentet, så en statuslæsning venter ikke på en lås (`OpenMi05(1)`), og MI05 forlades efter 240 sekunder. Ulæste antal er altid null, så de aldrig ligner "ikke talt". ZMS_COUNT_SERIAL bruges ikke: den tæller ikke serienumre fra MI04.
- [x] Delt med `pidoc-count.vbs`: læsningen af serienummertabellen og `OpenMi05`. Koden er kopieret ordret, og en test kræver, at den er ens i begge scripts. Efterkontrollen efter Gem venter op til et minut på et dokument, en anden session holder (`OpenMi05(12)`).
- [x] `writer.statusDocument({ docNo, year, counts })` i `sapPiDocs.cjs`: kører scriptet i SAP-køen og oversætter svaret.
- [x] Test: oversættelse af svar, `OpenMi05` med en falsk MI05 (åben, låst, låst og fri ved andet forsøg, ingen adgang) og kompileringstesten.
- [x] Afprøvet i QS4 (kun læsning): 105000917 og 105000918 er bogført, 105999999 findes ikke. Talte og slettede dokumenter afprøves i fase 5.
- [x] Kodegennemgang: MI05-låsen, en egen deadline, en læsetilstand for antal og test af scriptets funktioner. Alle rettet.

## Fase 2. Sammenlign SAP med Optælling

- [x] `piDocService.status(user, id, docId)` for alle i optællingen: SAP's svar, Optællings status og forskellene i almindelige sætninger (fx "SAP: slettet. Optælling: printet."). Skriver intet.
- [x] Serienumre for talte, ikke bogførte dokumenter med spærret lager (talt i MI04) sammenlignes med dagens liste (`copySerials` med `forDoc`). Blocked bruger altid de korte numre. Dokumenter talt i ZMS_COUNT_SERIAL sammenlignes ikke, og listen hentes ikke for dem: den kan have de lange numre, hvor MI05 viser SAP's korte, og den kan spørge SAP og gemme cachen med lange numre på M:.
- [x] Referencen i SAP sammenlignes med Optællings. Er den en anden, foreslås intet, da nummeret kan høre til et andet dokument.
- [x] Test af forskellene: slettet i SAP, talt i SAP men printet i Optælling, bogført i SAP men talt i Optælling, forskelle baglæns, findes ikke, anden reference, andre materialer, antal og serienumre.

## Fase 3. Ret Optælling til det, SAP viser (manager, ét klik)

- [x] `piDocService.applySapStatus(user, id, docId, expected)` kun for managers. Læser SAP igen lige før, så rettelsen bygger på det, SAP viser nu. Viser SAP nu noget andet end det forslag, manageren så (`expected`), afvises det (PIDOC_CHANGED). Overgange: slettet til `deleted` (frigiver materialerne), talt til `counted` med SAP's antal, bogført til `posted` og "Bogført i SAP" på materialerne. Bogført foreslås kun, når SAP har alle dokumentets linjer og ingen er slettet. En manager, der åbner listen, markerer alle materialer på et bogført dokument (også i 1.7.0), så et delvist bogført dokument vises kun som forskel.
- [x] Findes dokumentet ikke i SAP, foreslås `deleted`, når Optælling selv har oprettet det i samme system og år (gemt `system` og `year`) og ikke har talt det (`created` eller `printed`). Dialogen forklarer, at SAP fjerner et dokument, der slettes, før det er talt. Uden gemt system eller år, eller når det er talt, foreslås intet (Jacob, 15.12.2026). Er det slettet i appen, er SAP og Optælling enige.
- [x] Bliver status den samme (en ukendt bogføring, SAP ikke har lavet), bevares hvem der talte og hvad der blev lagt på. Kun mærket afklares og logges.
- [x] Ingen rettelse baglæns (fx bogført i Optælling, men aktivt i SAP). Den vises kun som forskel.
- [x] Logges i `sapChecks` med hvem, hvornår, fra hvilken status og hvad SAP viste (`sap.state`, fx `missing`). Ikke i `sapResolutions`: 1.7.0 og 1.7.1 skriver hver post der ud som et afklaret ukendt trin. Et ukendt dokument afklares, og mærket logges.
- [x] Kun statusværdier, 1.7.0 kender (`created`, `printed`, `counted`, `posted`, `deleted`), så 1.7.0 og 1.7.2 kan køre side om side på de samme filer.
- [x] Test af hver overgang, afvisning for andre end managers, et dokument ændret imens (PIDOC_CHANGED) og loggen.

## Fase 4. Skærmen

- [x] Knappen Tjek i SAP på hver dokumentlinje med et SAP-nummer for alle i optællingen. Dialogen viser SAP og Optælling, forskellene, hvad der ikke kunne læses, og pr. materiale antal i SAP, antal lagt på og om serienumrene passer med dagens liste. SAP gemmer ikke print, og det står der.
- [x] Ved forskel: knappen "Ret Optælling til SAP" for managers. Andre får at vide, at en manager kan gøre det.
- [x] En rettet status vises på dokumentlinjen som "Rettet til SAP af …".
- [x] Vitest af dialogen og knappen.

## Fase 5. Afprøvning i QS4 og udgivelse

Afprøvet 15.12.2026 med appens egen kode mod QS4/100 (optælling mxoe24ex753da29d, spærret lager med serienumre). Dokumenterne er oprettet, printet og talt gennem appen.

- [x] Slet et dokument i MI02 uden om appen. Tjek og ret i appen. 105000919 og 105000922: SAP fjerner dokumentet, så Tjek i SAP viser "findes ikke". Det gav først intet forslag, nu foreslås slettet. Rettet til slettet, og materialet er frit igen.
- [x] Læg antal på i MI04 uden om appen. Tjek og ret. 105000920: "SAP: talt. Optælling: printet.", antal 3 og serienumrene passer med dagens liste. Rettet til talt med SAP's antal.
- [x] Bogfør i MI20 uden om appen. Tjek og ret. 105000921 (talt i appen): "SAP: bogført. Optælling: talt." Rettet til bogført, og materialet står som "Bogført i SAP".
- [x] En bruger, der ikke er manager, ser forslaget, men kan ikke rette.
- [x] Side om side med 1.7.1 på de samme data (samme dokumentkode som 1.7.0): statusser og næste trin er rigtige, og rettelserne vises ikke som afklarede ukendte trin.
- [x] PS4 er godkendt af Jacob (15.12.2026) og følger med 1.7.2.

## Fase 6. Kodegennemgang før udgivelse (15.12.2026)

En uafhængig gennemgang af hele 1.7.2-arbejdet fandt intet kritisk og fem vigtige punkter. Alle er rettet med tests:

- [x] En 1.7.0-admin ville tælle et spærret dokument med serienumre, lavet i 1.7.2, i MI04 uden serienumre. 1.7.0's script kan ikke svare på SAP's serienummer-dialog. Linjerne gemmes nu med `ZMS_COUNT_SERIAL` som i 1.7.0, og 1.7.2 vælger MI04 ud fra lagertypen, når der tælles.
- [x] "Findes ikke" blev også foreslået som slettet for talte dokumenter. Nu kun for dokumenter, der ikke er talt.
- [x] "Marker som bogført" kunne markere materialer, SAP havde slettet på dokumentet. Appen kan ikke markere kun nogle af dem, for listen markerer alle linjer på et bogført dokument (også i 1.7.0). Bogført foreslås derfor kun, når SAP har alle linjerne. Ellers vises forskellen.
- [x] Et dokument slettet i appen gav en falsk forskel ("findes ikke"). Nu er de enige.
- [x] Serienumre talt i ZMS_COUNT_SERIAL blev sammenlignet med de lange numre. Nu sammenlignes kun MI04 (spærret lager).

Mindre punkter, rettet: hvem der talte bevares, når status bliver den samme. SAP skal stadig vise det forslag, manageren så. En nultælling uden antal læses som 0. Annulleringen af popups efter en timeout i `pidoc-count.vbs` stopper efter 5 forsøg i stedet for at kunne køre for evigt. Et dokument, der ikke findes, giver PIDOC_INVALID.

Åbne punkter til senere:

- [ ] Efterkontrollen efter Gem i MI04 venter op til et minut på MI05 (`OpenMi05(12)`), men et Tjek i SAP fra en anden PC kan holde MI05 i op til 240 sekunder. Så bliver dokumentet ukendt, og en manager afklarer det med Tjek i SAP.
- [ ] Dialogen: en fejlet rettelse genindlæser ikke listen, knappen tjekker ikke først, om SAP er klar, og Tjek i SAP vises også på dokumenter fra et andet system. Ingen vitest af selve rettelsen.
- [ ] De engelske fejltekster til PIDOC_INVALID er generelle.
- [ ] Afprøv i QS4: et dokument på ubegrænset lager talt i ZMS_COUNT_SERIAL (viser MI05 serienumrene?), et spærret dokument talt i ZMS_COUNT_SERIAL af en 1.7.0-admin (det sammenlignes som MI04 og kan give en falsk forskel), et dokument uden serienumre talt over 0 og en nultælling.
