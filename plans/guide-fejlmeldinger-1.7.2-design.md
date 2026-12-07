# Fejlmeldinger og forslag i guides (1.7.2) - design

Oprettet: 2026-12-07. Gælder Guide Bibliotek og Knowledge Base (samme fremviser og samme `kind`-model som guide-adgang, se `guide-adgang-1.7.2-design.md`).

## Hvorfor

Jacob vil have, at man kan melde en fejl eller foreslå en ændring i en guide, hvis den ikke passer, eller hvis en sætning ikke giver mening. I dag skal man selv finde ud af, hvem man skal skrive til. Det eneste flow til ændringer er review-flowet, hvor en forfatter indsender en ny version. Det er for tungt til at påpege én forkert sætning, og læsere fra andre teams kan slet ikke bruge det.

Data på M: (læst 07.12):

- 134 guides. 74 er bygget af trin (sektioner/trin med id'er), 60 vises som originalt Word-dokument (`preserveWordLayout`). Alle 35 hos PIM er Word-guides.
- 109 har en ansvarlig (`responsibleEmail`).
- Guide Admins (`guide-admin-emails`) findes kun i BPO, SCT, TCD og TRR.

## Mål

1. Alle, der kan læse en guide, kan melde en fejl eller foreslå en ændring. Det gælder også læsere fra andre teams med adgang (personlig adgang, team-adgang eller delt guide).
2. Der er tre slags: "Noget er forkert", "Noget er uklart" og "Forslag til ny tekst". Alle har en kommentar, og "Forslag til ny tekst" har også et felt med den nye tekst.
3. **Hvor i guiden:**
   - I en guide med trin er der et lille flag ved hvert trin, når man holder musen over det. Klik åbner formularen med trinnet valgt.
   - I en Word-guide er der en knap i toppen af fremviseren ("Meld fejl eller foreslå ændring"), og formularen har feltet "Citér sætningen" i stedet for et trin.
4. **Hvem får den:** guidens ansvarlige (`responsibleEmail`) får en notifikation i klokken og i Windows. Har guiden ingen ansvarlig, eller er den ansvarlige ikke længere bruger i teamet, går notifikationen til det ejende teams Guide Admins og managere. Den ansvarlige, Guide Admins og managere kan altid se og behandle sagen.
5. **Hvor den behandles:** en ny sektion "Fejl og forslag til dine guides" øverst i "Review og kladder" i Guide Bibliotek og Knowledge Base. Klokken fører dertil.
6. **En sag har to handlinger:**
   - "Ret guiden" åbner editoren med guiden og forslaget vist ved siden af. Rettelsen sendes gennem det normale review. Sagen står som "Under rettelse", til review-versionen er godkendt, og lukkes så som rettet.
   - "Afvis" kræver en kort begrundelse.
7. Den, der meldte fejlen, får en notifikation, når sagen er rettet eller afvist. Ved afvisning vises begrundelsen.

## Ikke-mål

- Ingen direkte rettelse af en udgivet guide uden om review.
- Ingen diskussionstråd eller svar frem og tilbage på en sag. Der er kun meld, ret og afvis.
- Ingen markering af tekst inde i Word-visningen. Man citerer sætningen i et felt.
- Ingen anonyme fejlmeldinger. Modtageren ser navn og team.

## Anti-mål

Det er en fiasko, selvom det teknisk virker, hvis:

- Nogen kan melde fejl på en guide, de ikke må læse, eller kan læse fejlmeldinger på andres guides via fejlmeldings-tjenesten.
- Nogen, der hverken er ansvarlig, Guide Admin eller manager i det ejende team, kan lukke eller afvise en sag.
- 1.7.0 går i stykker eller viser fejlmeldinger forkert, fordi de ligger i en fil, 1.7.0 bruger.
- En sletning af en bruger (GDPR, `userErasure.cjs`/`sharedErasure.cjs`) efterlader navn eller e-mail i fejlmeldingerne.

## Begrænsninger

- 1.7.0 kører side om side på de samme filer. Der bruges kun en ny nøgle, som 1.7.0 ikke kender.
- Nye id'er laves med `crypto.randomUUID()` i main eller `newId` i appen, aldrig `Math.random()`.
- Tekster på da, en, fi og sv. Brugerrettede tekster bruger ikke tankestreger som bindeled.
- Adgangsreglen genbruges fra `electron/guideGrants.cjs` (`guideAccessIds`). Delte guides følger `sharedWithTeamCodes`.

## Valgt løsning (A): en selvstændig tjeneste i main-processen

### Overvejede veje

| Vej | Hvad | Fordel | Ulempe |
|-----|------|--------|--------|
| **A (valgt)** | En ny tjeneste `electron/guideFeedback.cjs` efter samme mønster som `electron/links.cjs`. Alle handlinger går gennem ét `guide-feedback:command`-kald, og tjenesten tjekker selv rettighederne. | Ét sted at tjekke rettigheder. Samme mønster som Link Biblioteket, som har forslag og rapporter. 1.7.0 ignorerer den nye nøgle. | Mest kode: en ny tjeneste med tests. |
| B | Appen skriver selv i KV for eget team og bruger en snæver IPC-kanal for andre teams. | Mindre kode. | Retten til at lukke en sag tjekkes kun i appen. |
| C | Genbrug `guide-review-requests`. | Findes. | 1.7.0 viser dem som mærkelige reviews, og andre teams skal have skriveadgang til review-filen. Droppet. |

Jacob valgte A.

### Lagring

- **Én nøgle `guide-feedback` i den fælles `_shared`-store**, ligesom `link-library`. Hver sag har `ownerTeamCode` (det team, der ejer guiden) og `library` (`'guides' | 'knowledge'`). Delte guides får `ownerTeamCode: '_shared'` og `sharedWithTeamCodes` kopieret fra guiden, da sagen blev oprettet.
- **Hvorfor `_shared` og ikke hos det ejende team:**
  - Ingen skal skrive i andre teams mapper.
  - Den, der har meldt en fejl, kan se sine sager på tværs af teams i én læsning.
  - Main kan sende `guide-feedback:changed`, når nøglen ændres, ligesom `links:changed`. Så er der ingen 5-minutters hentning.
  - (Min beslutning. Det ændrer det, jeg skrev i chatten om "hos det team, der ejer guiden".)
- Nøglen spærres for appens almindelige KV ligesom `link-library`: `securedIpc.cjs` (afvisning af nøglen), `kv:keys`-filteret i `main.cjs`, `accountReferences.cjs` (e-mailfelter) og `sharedErasure.cjs` (pseudonymisering ved sletning af en bruger).
- Skrivning sker med compare-and-set som i `links.cjs`, så to samtidige skrivninger ikke overskriver hinanden.
- Lukkede sager (rettet eller afvist) slettes 180 dage efter lukning, når filen alligevel skrives. (Min beslutning: så filen ikke vokser uden grænse.)

### Datamodel (`src/lib/guideFeedback.ts` + `electron/guideFeedback.cjs`)

```ts
type FeedbackType = 'wrong' | 'unclear' | 'suggestion'
type FeedbackStatus = 'open' | 'in-review' | 'fixed' | 'rejected'

interface GuideFeedback {
  id: string
  library: 'guides' | 'knowledge'
  ownerTeamCode: string            // folderName, eller '_shared' for delte guides
  sharedWithTeamCodes?: string[]   // kun for delte guides
  guideId: string
  guideTitle: string               // titel da sagen blev oprettet
  guideVersion?: string
  stepId?: string                  // guides med trin
  stepNumber?: string              // fx "1.2", til visning
  stepText?: string                // trinnets tekst da sagen blev oprettet
  quote?: string                   // Word-guides
  type: FeedbackType
  comment: string
  proposedText?: string            // kun ved 'suggestion'
  reporterEmail: string
  reporterName: string
  reporterTeamCode: string
  createdAt: string
  status: FeedbackStatus
  reviewRequestId?: string         // sat af "Ret guiden"
  reviewTeamCode?: string          // team hvor review-anmodningen ligger
  resolvedBy?: string
  resolvedAt?: string
  rejectReason?: string
}
```

Grænser: `comment` højst 2.000 tegn, `proposedText` og `quote` højst 2.000, `stepText` højst 2.000 (afkortes). Mindst én af `comment` og `proposedText` skal være udfyldt.

### Tjenesten (`electron/guideFeedback.cjs`)

`createGuideFeedbackService({ getSharedStore, readTeam, listTeams, lookupHome, now, makeId, onChanged })`. Den bruger auth-aktøren fra `authService` ligesom de andre IPC-handlere.

Kommandoer (`guide-feedback:command`, hver med `operationId` som i links):

- `create { library, ownerTeamCode, guideId, stepId?, quote?, type, comment, proposedText? }`
  - Tjenesten slår guiden op hos ejeren og tjekker, at aktøren kan læse den. Det er tilfældet, hvis:
    - det er aktørens eget team eller en hub, de har adgang til,
    - guiden er en delt guide, hvor aktørens team er med, eller
    - `guideAccessIds` giver adgang.
  - Tjenesten sætter selv titel, version, trinnummer og trintekst ud fra guiden, og reporterens identitet ud fra aktøren.
  - Højst 5 åbne sager pr. person pr. guide. (Min beslutning, mod spam.)
- `start-fix { feedbackId, reviewRequestId, reviewTeamCode }`: status bliver `in-review`. Kun dem, der må behandle sagen. Tjenesten tjekker, at review-anmodningen findes i `reviewTeamCode`'s `guide-review-requests` og gælder samme `guideId`, og gemmer `reviewTeamCode` på sagen. Det er nødvendigt for delte guides, hvor anmodningen ligger i det team, den blev indsendt fra.
- `reject { feedbackId, reason }`: status bliver `rejected`, og en begrundelse på 1 til 500 tegn kræves. Kun dem, der må behandle sagen.
- `mark-fixed { feedbackId }`: status bliver `fixed`. Bruges, når reviewet godkendes, og må også kaldes direkte fra `open`, fx når en anden rettelse allerede har løst sagen.
- `reopen { feedbackId }`: en sag i `in-review` går tilbage til `open`. Kun dem, der må behandle sagen.

**Tilstande** (min beslutning efter builder-tjekket, ud fra hvordan review-koden virker i dag):

- `open` bliver `in-review` med `start-fix`.
- `in-review` forbliver `in-review`, så længe den tilknyttede review-anmodning findes og ikke er godkendt. Det gælder også, når den er trukket tilbage til kladde (`draft`) eller sendt tilbage (`changes_requested`), for det er samme anmodning, der kan sendes igen.
- `in-review` bliver `fixed`, når anmodningen er godkendt. Det gælder også en godkendt sletning af guiden (`action: 'delete'`).
- `in-review` bliver `open` igen, når anmodningen ikke findes længere (kasseret).
- `open` eller `in-review` bliver `rejected` med `reject`.
- `open` bliver `fixed` med `mark-fixed`.

**Hvem får notifikationen, og hvem må behandle sagen** (Jacob har besluttet dette efter builder-tjekket):

- **Notifikation:** guidens nuværende `responsibleEmail`, hvis den er sat og er en aktiv bruger i det ejende team. Ellers det ejende teams Guide Admins og managere.
- **Behandling** (se i "Review og kladder", `start-fix` og `reject`): den ansvarlige og altid også det ejende teams Guide Admins og managere. Det gælder, selvom guiden har en ansvarlig, så sager ikke strander, når den ansvarlige er væk.
- **Hvem tæller som manager:** "Manager" følger samme regel som `canReviewGuideRequest`/`hasManagerAccess`. Det er rollen `manager` eller `admin` i teamet og managere med ekstra adgang til hubben (`listManagerAccess`).
- **Delte guides:** den ansvarlige, samt Guide Admins og managere i alle deltagende teams.
- **Creatoren** har altid adgang, som andre steder.
- **`mark-fixed`** må desuden kaldes af den, der godkender den tilknyttede review-anmodning (`canReviewGuideRequest`). (Min beslutning: ellers ville godkenderen blive afvist og kun afstemningen lukke sagen.)

`snapshot()` returnerer:

- `toHandle`: sager, aktøren må behandle, med status `open` eller `in-review`. Hvert element har `notify: boolean`, som er sand, når aktøren er den, der skal have notifikationen.
- `mine`: aktørens egne sager. Lukkede sager tæller med i 30 dage, så afgørelsen kan vises.
- For hver af dem kun felterne fra datamodellen, aldrig andres sager.

Main sender `guide-feedback:changed` til alle vinduer, når nøglen ændres (samme mekanisme som `links:changed` i `main.cjs` omkring linje 336).

### Sammenhæng med review

- "Ret guiden" åbner `GuideEditor` med guiden i redigering og et sidepanel med sagen (type, kommentar, trin eller citat, forslag og afsender). Det valgte trin er fremhævet.
- Når rettelsen sendes til review, sendes `start-fix` med id'et på den nye `GuideReviewRequest`. Review-anmodningen får et nyt valgfrit felt `feedbackIds?: string[]`. 1.7.0 ignorerer det og bevarer det, fordi review-koden spreder hele objektet videre.
- Når en review-anmodning med `feedbackIds` godkendes i 1.7.2, kalder appen `mark-fixed` for hver sag.
- **Når guiden allerede har en åben revision** (min beslutning, ud fra `handleEditGuide` i dag):
  - Er det brugerens egen kladde eller en anmodning sendt tilbage til brugeren, åbner "Ret guiden" den anmodning i editoren med sidepanelet, og sagen knyttes til den via `feedbackIds`.
  - Er det en andens revision, eller en der afventer review, blokeres "Ret guiden" med samme besked som i dag ("Der findes allerede en åben anmodning for denne guide"). Sagen forbliver `open`.
- **Afstemning:** tjenestens `snapshot()` tjekker sager i `in-review` mod review-anmodningerne i sagens `reviewTeamCode` efter tilstandsreglerne ovenfor. Det dækker, at en 1.7.0-reviewer godkender, og at appen lukkes midt i. (Min beslutning.)
- Flere åbne sager på samme guide kan knyttes til samme rettelse. Sidepanelet viser alle åbne sager på guiden, med afkrydsning af dem, rettelsen dækker.

### Skærme

- **Fremviseren (`GuideViewer.tsx`):**
  - Et flag ved hvert trin, når man holder musen over det (`data-guide-step-id` findes allerede).
  - Knappen "Meld fejl eller foreslå ændring" i toppen, kun ved Word-guides.
  - Begge vises for alle læsere, også i det andet teams fane og under "Fra andre teams".
  - Formularen er en dialog med de tre typer, trin eller citat, kommentar og ny tekst (kun ved forslag). Den viser også "Sendes til <ansvarlig>", eller "Sendes til teamets Guide Admins og managere".
- **"Review og kladder" (`GuideLibrary.tsx`, `workflowView === 'workflow'`):**
  - Sektionen "Fejl og forslag til dine guides (n)" ligger øverst, før review-køen.
  - Hvert kort viser guide, trin eller citat, type, kommentar, afsender med team og tid, samt knapperne "Ret guiden" og "Afvis".
  - Sager i `in-review` viser "Under rettelse" og et link til review-anmodningen.
- **Afvis:** en dialog med et begrundelsesfelt, der skal udfyldes.

### Notifikationer (`hubNotifications.ts`)

Ny `HubNotificationKind`: `'feedback'`.

- **Til modtagere:** én notifikation pr. sag i `toHandle` med status `open` og `notify: true`.
  - Id: `feedback-${id}`.
  - Titel: "Fejlmelding på «titel»" (eller "Forslag til «titel»").
  - Undertekst: afsender og trin.
  - Mål: `{ view: library, params: { tab: 'review', itemId: feedbackId } }`.
- **Til den, der meldte fejlen:** én notifikation pr. egen sag, der blev `fixed` eller `rejected` inden for 14 dage.
  - Id: `feedback-decided-${id}-${status}`.
  - Tekst: "Din fejlmelding på «titel» er rettet" eller "... blev afvist: <begrundelse>".
  - Mål: guiden.
- Kilden er `guide-feedback:snapshot` plus `guide-feedback:changed`. Den skal være klar, før notifikations-baseline tages (`settled`), ligesom adgangs-feeden efter 1.7.2-rettelsen.

### Hubert

Ingen ændring i denne omgang. (Min beslutning: Hubert kan senere svare "hvordan melder jeg en fejl i en guide", men det er ikke en del af ønsket.)

## Side om side med 1.7.0

| Situation | 1.7.0 | 1.7.2 |
|-----------|-------|-------|
| Fejlmeldinger i `_shared/guide-feedback` | Kender ikke nøglen og ignorerer den | Fuld funktion |
| Review-anmodning med `feedbackIds` behandles i 1.7.0 | Feltet bevares ved godkendelse og tilbagesendelse | Afstemningen lukker sagen ved næste `snapshot()` |
| En 1.7.0-bruger læser en guide | Ingen knap til at melde fejl | - |

## Overladt til den, der bygger

- Præcis placering og udseende inden for appens eksisterende komponenter. Skitserne fra brainstormen viser retningen.
- Hvordan sidepanelet i `GuideEditor` bygges, så længe editoren ellers opfører sig som i dag.
- Ikon for `feedback` i klokken.
- Tekster på fire sprog.

## Test

- **Node-tests for tjenesten:**
  - `create` afvises uden læseadgang, og identitet, titel og trin sættes af tjenesten.
  - Grænsen på 5 åbne sager.
  - Kun modtagere kan bruge `reject`, `start-fix`, `mark-fixed` og `reopen`. Det gælder både med og uden ansvarlig, og for delte guides.
  - `snapshot()` viser kun egne sager og sager, aktøren skal behandle.
  - Afstemning mod review-status.
  - Oprydning efter 180 dage.
  - Compare-and-set ved samtidige skrivninger.
- **Node-tests for sikkerhed og GDPR:** nøglen afvises af `securedIpc`, og `sharedErasure` pseudonymiserer `reporterEmail`, `reporterName` og `resolvedBy`.
- **Vitest:** `buildHubNotificationItems` for de nye notifikationer, samt formularens validering.
- **Afprøvning i hånden** med to brugere i to teams:
  - meld fejl på et trin og på en Word-guide,
  - modtageren får notifikation,
  - "Ret guiden" sender til review,
  - godkend og se sagen lukke som rettet, med besked til afsenderen,
  - afvis med begrundelse.
