# TRR: tilbehørsoptællinger (1.7.3) - design

Oprettet: 15.12.2026. Valgt af Jacob: fremgangsmåde A.

## Hvorfor

TRR kan ikke oprette en optælling af tilbehør, selvom de har tilbehør, der skal tælles i deres egne lokationer. I dag drejer det sig om ét materiale: SAP har `R179-0001-0-R` (SmartStation DP70 Printer Used), 1 stk. med serienummer, i D003. Tilbehøret bliver derfor aldrig talt og kan ikke komme på et SAP-dokument.

Årsagen er, at tilbehør i appen er bygget på TCD's opsætning, hvor alt tilbehør står i D000:

- "Ny optælling" skjuler valget "Tilbehør" for teams uden D000 (`NewCount.tsx`), så TRR ser det aldrig, og lokationerne låses til D000.
- Hub'ens baggrundsdel, som henter fra SAP og gemmer på M:, afviser tilbehør uden for D000 for alle teams (`newCountScope` i `countService.cjs`: "Tilbehør tælles kun i D000").
- Forhåndsvisningen viser tilbehør uden for D000 som en fejl (`accessoriesOutsideD000`), og Hubert siger, at tilbehør kun tælles i D000 (`assistantAppGuideWarehouse.cjs`).

TRR's lagerregel for D003 tillader allerede tilbehør (sat af en TRR-manager 15.12.2026), så printeren bliver ikke markeret som forkert placeret.

## Mål

- TRR kan vælge "Tilbehør" under "Ny optælling" og vælge en eller flere af deres egne lokationer (D001, D002, D003), unblocked eller blocked.
- Baggrundsdelen tager imod den slags optælling for TRR.
- Hubert forklarer reglen rigtigt for begge teams.

## Ikke mål

- Ingen ændring for TCD: tilbehør tælles stadig kun i D000, og tilbehør uden for D000 vises stadig som en fejl før optællingen.
- Ingen ændring af lagerreglerne eller standardreglerne. Managers retter reglerne i appen som i dag.
- Ingen ændring af, hvordan tilbehør tælles: med serienummer scannes det, uden serienummer tælles det som antal pr. placering. SAP-dokumenterne virker som i dag.

## Må ikke ske

- TCD mister sin kontrol af D000.
- En tilbehørsoptælling i D003 blokerer TRR's terminaloptælling i D003 eller omvendt. Områderne er forskellige typer og må ikke overlappe.
- 1.7.0 og 1.7.2 kan ikke åbne en tilbehørsoptælling, som 1.7.3 har oprettet for TRR.

## Fremgangsmåder

- A (valgt): TRR kan tælle tilbehør i alle deres egne lokationer, og TCD er uændret med kun D000. Lagerreglerne markerer stadig tilbehør, der står forkert (fx "Flyt → D003" for tilbehør i D001). Den enkleste ændring, og den rører ikke TCD.
- B (fravalgt): tilbehør kan kun tælles, hvor lagerreglen tillader tilbehør. Skærmen skulle læse reglerne, og det ville senere kunne ændre TCD. Mere arbejde, og TRR kunne ikke tælle tilbehør, der står forkert.

## Besluttet

- Reglen "kun D000" for tilbehør gælder kun TCD, ligesom reglen for blocked allerede gør. Det gælder både skærmen og baggrundsdelen.
- Advarslen "tilbehør uden for D000" gælder kun TCD. For TRR viser forhåndsvisningen tilbehør, der står forkert, ud fra lagerreglerne, som for terminaler.
- Dataformatet på M: er uændret. En TRR-optælling af tilbehør har samme form som TCD's (`kinds: ['accessory']`), blot med TRR's lokationer.

## Op til den, der bygger

- Hvordan reglen udtrykkes i koden (fx en lille funktion for, hvilke lokationer et team kan tælle tilbehør i), og hvilke tests der viser det.
- Afprøvning i QS4 med en lokal TRR-testbruger og lokal datamappe, som ved 1.7.2.
