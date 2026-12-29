# TRR: fuld test af tilbehør (1.7.4) - plan

Oprettet: 2026-12-29. 1.7.3 blev udgivet, uden at SAP-delen for TRR's tilbehør var testet. 1.7.4 udgives først, når alt i denne plan er testet, og Jacob har sagt ja. Et punkt, der ikke kan testes, skrives på listen "Ikke testet" og kræver et udtrykkeligt ja fra Jacob.

**Mål:** Hele forløbet for TRR's tilbehør virker: opret, tæl, godkend, SAP-dokument, print, læg antal på, bogfør, slet og "Tjek i SAP". Det gælder både unblocked og blocked.

## Det lukkede testmiljø

- SAP: kun QS4 klient 100. Alle SAP-scripts stopper med "wrong-system" på andre forbindelser, og QS4 udskriver ikke på papir.
- Data: en ny lokal mappe pr. kørsel under `%LOCALAPPDATA%\sch-174-lukket`. Kun opdigtede brugere (`@example.test`).
- M: og andre netværksdrev er spærret for testprocesserne. Service-testen kører med Nodes adgangsspærre (`--permission`), og appen startes med en spærre, der afviser og logger hvert forsøg.
- PS4 bliver ikke brugt.

## Fase 1: SAP-forløbet i QS4 med appens egne services

- [x] Spærren er prøvet: M: kan ikke læses fra testen, og PS4 afvises.
- [x] A. Unblocked tilbehør med serienumre (printeren R179-0001-0-R): opret dokument (MI31), print (MI21), læg antal på (ZMS_COUNT_SERIAL), "Tjek i SAP", bogfør (MI20). Uden difference.
- [x] B. Unblocked tilbehør i D003, samme forløb.
- [x] C. Blocked tilbehør med serienumre i D003: antal og serienumre lægges på i MI04, "Tjek i SAP", bogfør.
- [x] D. Med difference: et serienummer mangler ved optællingen. Differencen i SAP er den samme som i Optælling.
- [x] E. Nultælling: intet er fundet. Appen spørger først, og dokumentet får 0 i SAP.
- [x] F. Flere materialer på samme dokument.
- [x] G. Slet et dokument, der ikke er talt (MI02), og opret et nyt for samme materiale.
- [x] H. Tilbehør og terminaler i D003 på samme tid: dokumenterne blander sig ikke.
- [x] I. Tilbehør uden serienumre (antal), hvis QS4 har det hos TRR.

## Fase 2: skærmen, som TRR ser den

- [x] Den rigtige app i to vinduer (TRR-manager og TRR-admin) i det lukkede miljø: "Ny optælling" med "Tilbehør", skift mellem grupperne uden at valget tømmes, "Hent fra SAP", opret, scan, send til godkendelse og godkend.
- [x] SAP-dokumenter på skærmen: "Til optællingsdokument", opret, print, "Læg antal på", "Tjek i SAP", bogfør og slet.
- [x] TCD på skærmen er uændret: tilbehør og blocked kun i D000.
- [x] Rapport, arkiv og låsning af en status med en tilbehørsoptælling hos TRR.

## Fase 3: ældre versioner og fejlsituationer

- [x] En PC med 1.7.0 (samme optællingskode som 1.7.1) og en med 1.7.2 ser SAP-dokumenterne fra 1.7.4 og kan tage næste trin.
- [x] Afbrudt i SAP: vinduet lukkes uden Gem ved hvert trin. Intet står som gemt i Optælling.

## Fase 4: 1.7.4

- [x] Fejl fra fase 1 til 3 er rettet med tests, der fejlede først, og de berørte trin er kørt igen i QS4.
- [x] Pakke-advarsler (Jacob sagde ja 29.12.2026): `mammoth` 1.12.3, `semver` 7.8.6 og `unzipper` 0.12.5 under exceljs. `npm audit --omit=dev` finder 0 sårbarheder. Den gamle `mammoth` hængte på en ondsindet stilregel, den nye bruger 0,1 ms. Word og Excel giver samme resultat som før. `minimatch` og `http-cache-semantics` bruges kun ved bygning og venter til næste version.
- [x] "(uventet for TRR)" på nye terminaler følger nu lagerreglerne (Jacob sagde ja 29.12.2026).
- [x] Hele testsuiten, uafhængig kodegennemgang, "Hvad er nyt" for 1.7.4. Node 2672 og vitest 2027 bestået, tsc uden fejl. Gennemgangen fandt fire vigtige ting, som er rettet med tests, der fejlede først:
  - Advarslen om materialer, der mangler i dagens SAP-tal, gælder nu pr. lokation og også for serienumre. Ellers kunne et lager blive bogført som tab, uden at nogen blev spurgt.
  - Er materialet bogført på en anden lokation, spørger appen, om differencen allerede er bogført direkte i SAP, før den opretter dokumentet. Det gælder kun linjer med difference og uden serienumre.
  - Oversigt, Godkendelse, Fremdrift, rapporter og arkiv viser bogført pr. lokation.
  - "Tjek i SAP" siger ikke længere "enige", hvis serienumrene på et blocked dokument ikke kunne læses.
- [x] Flere materialer på ét dokument med den minimerede prøvekørsel i MI31: 105000958, 84 og 7 serienumre, bogført.
- [x] Build og opstartstest med Hub'en lukket (29.12.2026): bygget fra `e858b05`, `release/Supply Chain Hub-1.7.4-win.zip` (242.242.094 bytes, SHA-256 `5471e783417e8363aa73d37e7d52838653a89a875fdfe18fa3ac9d4eb463490d`). Alle ændrede filer er ens med kilden, login åbner, og Word til PDF virker.
- [ ] Jacob prøver 1.7.4 på sin pc og åbner et par rigtige Word-guides.
- [x] Listen "Ikke testet" er tom, eller Jacob har sagt ja til hvert punkt: Jacob godkendte udgivelsen 29.12.2026 med de punkter, der står på listen.
- [x] Udgivelse på GitHub (29.12.2026, godkendt af Jacob): PR #26 med grøn CodeQL, release og tag `v1.7.4` på `0dec187`, zip med samme SHA-256 som lokalt, flettet til `main` (`854db80`).
- [ ] Jacob lægger zip'en på opdateringsdrevet på M:.

## Ikke testet

- Tilbehør uden serienumre hos TRR. QS4 har det ikke i D001, D002 eller D003, og testbrugeren må ikke bruge MB1B til at flytte det. TRR havde heller intet i PS4 den 15.12.2026. SAP-trinnet (antal i MI04) er testet med to materialer hos TCD i D000 og er samme kode.
- Rigtige Word-guides fra M: med den nye `mammoth`, fordi testen skulle holdes lukket. Testet med et Word-dokument med overskrifter, trin, tabel og link, hvor gammel og ny version giver samme resultat.
- Intet er kørt i PS4, fordi testen skulle holdes lukket.

## Resultater (29.12.2026, QS4 klient 100)

Alt kørte i det lukkede miljø. Testprocesserne fik afvist M:, serveren og Hub'ens egen profil, og appens spærre registrerede ingen forsøg på at nå M:.

| Scenarie | SAP-dokument | Resultat |
|---|---|---|
| A. Printer, unblocked, D002 | 105000933 | 9 af 9 talt, bogført uden difference |
| B og D. Printer, unblocked, D003, én mangler | 105000934 | 1 af 2 talt, difference -1 i både SAP og Optælling |
| E. Nultælling af printeren i D003 | 105000935 | appen spørger først, 0 i SAP, difference -1 |
| C og F. Blocked, to materialer, 91 serienumre, D003 | 105000936 | SAP har præcis de samme serienumre, difference -1 |
| G. Slettet før og efter print, oprettet igen | 105000937 til 105000939 | virker, og et talt dokument kan ikke slettes |
| H. Terminal og tilbehør i D003 samtidig | 105000941 og 105000942 | blander sig ikke |
| I. Uden serienumre, to materialer (TCD, D000) | 105000943 og 105000944 | talt og bogført |
| Afbrudt i SAP ved alle seks trin | 105000945 og 105000946 | intet gemt, trinnet kan tages igen |
| 1.7.1 lægger antal på, 1.7.2 bogfører 1.7.4's dokument | 105000945 | virker |
| 1.7.1 lægger antal på et blocked dokument | 105000946 | SAP afviser, intet ændres. Kræver 1.7.2 eller nyere, som før |
| Hele forløbet på skærmen med to brugere | 105000948 til 105000951 | virker fra "Ny optælling" til låst status |

Fejl, som testen fandt, og som er rettet i 1.7.4:

1. Samme materiale på flere lokationer: når det første SAP-dokument var bogført, stod materialet som bogført på alle lokationer, og de andre kunne ikke få et dokument. Fejlen er ældre end 1.7.3 og gælder også TCD og terminaler. Rettet og bekræftet i QS4 med 105000940.
2. "Tjek i SAP" kunne ikke læse antallet på dokumenter uden serienumre (siden 1.7.2). Rettet og bekræftet i QS4 med 105000944.

3. Prøvekørslen i MI31 kom frem i et stort vindue, før det var brugerens tur, og F8 dér laver en batch-session i stedet for dokumentet. Den kører nu minimeret. Bekræftet i QS4 med 105000953. Testens egen fejl efterlod én uafviklet batch-session, MB_MI01, i QS4 (SM35).

Hele skærmtesten er kørt igen med alle rettelser (105000954 til 105000957).

Ønske fra Jacob: SAP-vinduerne, hvor brugeren skal trykke noget, åbner i fuld størrelse. Målt i QS4 til 1936 x 1168 ved alle seks trin og ved "Vis i SAP". Før var de 960 brede.
