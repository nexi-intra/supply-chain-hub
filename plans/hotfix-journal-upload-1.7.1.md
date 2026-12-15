# Hotfix: optællingens journal sidder fast (TRR, 15.12.2026)

## Hvad der skete

- Optællingen "D003 terminaler Q4 2026" i TRR (id `mxn9y5t60b9513a6`) har mange samtidige scannere.
- To PC'er (scanner A og scanner B) har ikke fået noget gemt på M: siden kl. 09:14 (sidst gemt 09:14:00 og 09:14:46).
- Hubben viser "Offline · N venter", selvom M: virker. Journalen kalder enhver fejl for Offline (`online: !lastError` i `electron/warehouse/journal.cjs`).
- Hvert forsøg tager låsen og skriver temp-filen. Omdøbningen oven på den eksisterende chunk-fil fejler med EPERM. Der ligger efterladte temp-filer fra 09:28, 09:50 og 10:16. Genstart af Hubben hjælper ikke.
- Det er filerne på serveren (`\\VM-MSDK-2\org`), ikke de to PC'er. Fra en tredje PC fejler det også med EPERM at erstatte de to filer, hver gang. Andre skriveres filer kan erstattes fint.
- En eksklusiv åbning af filerne lykkes på få millisekunder. Det, der blokerer, er derfor en handle, der ikke deltager i delingskontrollen. Det kan fx være en `stat`, der hang på en klient omkring 09:14. Hvem der holdt den, kan kun ses på serveren med `Get-SmbOpenFile` (kræver IT).
- Blokeringen forsvandt af sig selv omkring 10:32, efter cirka 78 minutter.
- Intet er tabt. Scanningerne lå i den lokale journal på de to PC'er og i deres temp-filer på M:.
- Journalen kan kun skrive videre i den samme fil, så én blokeret fil stopper al upload fra den PC, og badget siger fejlagtigt "Offline".
- Journal-, lager- og låsekoden er ens i v1.7.0 og v1.7.1.

## Fase 1: Redning nu, uden ny version

- [x] Find de to skrivere og de manglende scanninger (A 40, B 96)
- [x] Tør kørsel: temp-filerne starter med præcis de hændelser, der er på M:, og har de manglende bagefter
- [x] Liste over de 136 manglende serienumre (CSV)
- [x] Skriv deres egne temp-filer over deres chunk 0000 med appens egen store (lås og compareAndSet). Fejlede med EPERM, indtil blokeringen forsvandt
- [x] B: alle 325 scanninger skrevet på M: kl. 10:32:57 (fra den PC's egen temp-fil)
- [x] A: PC'ens egen Hub gemte alle 475 kl. 10:34:18, og fejlen er væk
- [ ] B åbner Hubben igen, så den læser de 325 fra M: og viser 0 venter (data er på M: uanset)
- [x] Samme fejl kl. 12:06 hos en tredje scanner. Løst under appens lås: den blokerede fil blev flyttet til side og PC'ens egen temp-fil sat på plads. Dens Hub gemte selv igen kl. 12:12

## Fase 2: Rettelse i journalen (testdrevet)

- [x] Bekræft mekanismen på en rigtig fil: en åben handle blokerer for at erstatte filen, men ikke for at flytte den til side (lokalt og over SMB på M:)
- [x] Kan en journal-chunk ikke erstattes, flyttes den blokerede fil til side (et `.tmp`-navn, som Hubben ignorerer og fejer efter 24 timer), og den nye sættes på plads. Kun for journal-chunks, da de har én skriver
- [x] Omdøbningen prøves kun i 3 sekunder, før den blokerede fil flyttes til side
- [x] Badget siger kun "Offline", når M: ikke kan nås. Ellers står der "Ikke gemt på M:" med fejlkoden
- [x] Ventende scanninger kan ses i optællingen (serienummer, placering, tid), kopieres som liste og sendes med det samme
- [x] Tests for alle punkter, fuld testkørsel og tsc (på v1.7.1: node 2563 af 2565, den ene er den kendte ustabile assistantWorker-test, som består alene; vitest 1921 af 1921; tsc rent)
- [x] Den rigtige kode valideret over SMB på M: med en blokeret chunk: uploaden lykkes på cirka 4 sekunder
- [x] Uafhængig kodegennemgang: ét Minor-fund. Fejler noget mellem de to omdøbninger, prøves begge veje tilbage igen med stigende pause, og det nye indhold slettes aldrig, mens nøglen mangler. Rettet med test i 1.7.2

## Fase 3: Udgivelse

- [x] Beslutning (Jacob, 15.12.2026): ingen særskilt udgivelse. Rettelsen kommer med i 1.7.2 sammen med MI04 og Tjek i SAP. TRR kører 1.7.0 ifølge Hubbens egen registrering af klientversioner
- [x] Rettelsen er lagt ind i `develop/1.7.2`. Commit `ad496bf` på `hotfix/1.7.1-journal-upload` er kun historik
- [x] Udgivet med 1.7.2 (GitHub-release `v1.7.2`, PR #24 flettet 15.12.2026). Zip'en på M: er Jacobs trin
- [ ] Følg TRR efter opdateringen: ingen "Ikke gemt på M:", der bliver hængende

## Fase 4: 2.0.0

- [ ] Flet rettelsen ind i 2.0.0
