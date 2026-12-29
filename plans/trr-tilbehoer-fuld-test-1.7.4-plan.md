# TRR: fuld test af tilbehør (1.7.4) - plan

Oprettet: 2026-12-29. 1.7.3 blev udgivet, uden at SAP-delen for TRR's tilbehør var testet. 1.7.4 udgives først, når alt i denne plan er testet, og Jacob har sagt ja. Et punkt, der ikke kan testes, skrives på listen "Ikke testet" og kræver et udtrykkeligt ja fra Jacob.

**Mål:** Hele forløbet for TRR's tilbehør virker: opret, tæl, godkend, SAP-dokument, print, læg antal på, bogfør, slet og "Tjek i SAP". Det gælder både unblocked og blocked.

## Det lukkede testmiljø

- SAP: kun QS4 klient 100. Alle SAP-scripts stopper med "wrong-system" på andre forbindelser, og QS4 udskriver ikke på papir.
- Data: en ny lokal mappe pr. kørsel under `%LOCALAPPDATA%\sch-174-lukket`. Kun opdigtede brugere (`@example.test`).
- M: og andre netværksdrev er spærret for testprocesserne. Service-testen kører med Nodes adgangsspærre (`--permission`), og appen startes med en spærre, der afviser og logger hvert forsøg.
- PS4 bliver ikke brugt.

## Fase 1: SAP-forløbet i QS4 med appens egne services

- [ ] Spærren er prøvet: M: kan ikke læses fra testen, og PS4 afvises.
- [ ] A. Unblocked tilbehør med serienumre (printeren R179-0001-0-R): opret dokument (MI31), print (MI21), læg antal på (ZMS_COUNT_SERIAL), "Tjek i SAP", bogfør (MI20). Uden difference.
- [ ] B. Unblocked tilbehør i D003, samme forløb.
- [ ] C. Blocked tilbehør med serienumre i D003: antal og serienumre lægges på i MI04, "Tjek i SAP", bogfør.
- [ ] D. Med difference: et serienummer mangler ved optællingen. Differencen i SAP er den samme som i Optælling.
- [ ] E. Nultælling: intet er fundet. Appen spørger først, og dokumentet får 0 i SAP.
- [ ] F. Flere materialer på samme dokument.
- [ ] G. Slet et dokument, der ikke er talt (MI02), og opret et nyt for samme materiale.
- [ ] H. Tilbehør og terminaler i D003 på samme tid: dokumenterne blander sig ikke.
- [ ] I. Tilbehør uden serienumre (antal), hvis QS4 har det hos TRR.

## Fase 2: skærmen, som TRR ser den

- [ ] Den rigtige app i to vinduer (TRR-manager og TRR-admin) i det lukkede miljø: "Ny optælling" med "Tilbehør", skift mellem grupperne uden at valget tømmes, "Hent fra SAP", opret, scan, send til godkendelse og godkend.
- [ ] SAP-dokumenter på skærmen: "Til optællingsdokument", opret, print, "Læg antal på", "Tjek i SAP", bogfør og slet.
- [ ] TCD på skærmen er uændret: tilbehør og blocked kun i D000.
- [ ] Rapport, arkiv og låsning af en status med en tilbehørsoptælling hos TRR.

## Fase 3: ældre versioner og fejlsituationer

- [ ] En PC med 1.7.0 (samme optællingskode som 1.7.1) og en med 1.7.2 ser SAP-dokumenterne fra 1.7.4 og kan tage næste trin.
- [ ] Afbrudt i SAP: vinduet lukkes uden Gem ved hvert trin. Intet står som gemt i Optælling.

## Fase 4: 1.7.4

- [ ] Fejl fra fase 1 til 3 er rettet med tests, der fejlede først, og de berørte trin er kørt igen i QS4.
- [ ] Pakke-advarsler: spørg Jacob, om `mammoth` og de andre skal med i 1.7.4.
- [ ] "(uventet for TRR)" på nye terminaler: spørg Jacob, om mærket skal følge lagerreglerne.
- [ ] Hele testsuiten, uafhængig kodegennemgang, "Hvad er nyt" for 1.7.4.
- [ ] Build og opstartstest med Hub'en lukket.
- [ ] Listen "Ikke testet" er tom, eller Jacob har sagt ja til hvert punkt.
- [ ] Udgivelse på GitHub, kun når Jacob siger til. Jacob lægger zip'en på M:.

## Ikke testet

Udfyldes undervejs.

## Resultater

Udfyldes undervejs.
