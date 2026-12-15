// Electron main process. Loads the Vite dev server during development
// (ELECTRON_START_URL) and the built dist/index.html in production.
//
// Data is stored as JSON files in a shared data directory (see resolveDataDir)
// so multiple machines can point at the same folder on a network share and
// stay in sync. A polling watcher broadcasts external changes to all windows.

// All file I/O (also on M:) shares libuv's thread pool – 4 threads by default. When M: is slow, a few hanging
// calls held every thread and even small reads waited (measured 07.11: 959 ms -> 197 ms with 16). Must be set
// before anything uses the pool.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '16'

const { app, BrowserWindow, shell, ipcMain: nativeIpcMain, dialog, nativeImage, Notification, clipboard, crashReporter } = require('electron')
const { pathToFileURL } = require('node:url')
const path = require('path')
const fs = require('fs')
const fsp = require('fs/promises')
const crypto = require('crypto')
const { createActivityTracker } = require('./mainActivity.cjs')
const { createArrivalOrder } = require('./ipcArrivals.cjs')
// Én tracker for hele main: watchdog'en logger hvad der var i gang, når main frøs.
const mainActivity = createActivityTracker()
// The order calls arrive in, for the channels that must keep it (Placeringer's writes, registered by the warehouse).
const ipcArrivals = createArrivalOrder()
// Async-resultater afsluttes først, når promiset er afgjort.
function tracked(label, fn) {
  return function (...args) {
    const end = mainActivity.begin(label)
    let result
    try { result = fn.apply(this, args) } catch (error) { end(); throw error }
    if (result && typeof result.then === 'function') result.then(end, end)
    else end()
    return result
  }
}
// Installeres før første handler, så både securedIpc og alle andre registreringer måles.
const nativeHandle = nativeIpcMain.handle.bind(nativeIpcMain)
nativeIpcMain.handle = (channel, listener) => nativeHandle(channel, async (...args) => {
  const end = mainActivity.begin('ipc:' + channel)
  // Numbered before any await (securedIpc looks up the user first), so a later call cannot overtake it.
  ipcArrivals.arrive(channel, args[0])
  try { return await listener(...args) } finally { ipcArrivals.leave(args[0]); end() }
})
const { createStore, encryptPayload, whenWritesSettled, hasWritesInFlight } = require('./store.cjs')
const { guardCloseWhileSaving } = require('./closeWhileSaving.cjs')
const { backupImmutableBlobs } = require('./imageBackup.cjs')
const { setPreparedFiles } = require('./fileLock.cjs')
const { createPreparedFiles } = require('./preparedFiles.cjs')
// Files made ready in the background for saves on the shared drive (preparedFiles.cjs): a save then writes into an
// existing file and takes its lock as a hard link instead of creating two new files (measured 10.5 s -> 3.4 s on M:).
// Only stores on the shared drive get them; local caches on this PC do not.
const preparedFiles = createPreparedFiles()
setPreparedFiles(preparedFiles)
const createSharedStore = (directory, options = {}) => createStore(directory, { ...options, preparedFiles })
// createStore() laver en synkron mkdirSync mod M: og starter med en tom laesecache.
// Varme stier (auth ved hvert IPC-kald, hub-oversigter) genbruger derfor instansen pr. mappe.
const reusableStores = new Map()
function storeFor(directory) {
  const key = path.resolve(directory)
  let instance = reusableStores.get(key)
  if (!instance) {
    instance = createSharedStore(directory)
    reusableStores.set(key, instance)
  }
  return instance
}
const { createResilientStore, isImmutableBlobKey } = require('./offlineSync.cjs')
const { createAuthService, loadDeviceSecret } = require('./authService.cjs')
const { createAccountService } = require('./accountService.cjs')
const { createImprovementsService } = require('./improvements.cjs')
const { createLinksService } = require('./links.cjs')
const { createGuideFeedbackService, KEY: GUIDE_FEEDBACK_KEY } = require('./guideFeedback.cjs')
const { createImprovementsDirectory } = require('./improvementsDirectory.cjs')
const { createMultiplayerService } = require('./multiplayer.cjs')
const { createHighFivesService } = require('./highFives.cjs')
const { createDriveClock, createNisseService } = require('./nisse.cjs')
const { applySpellcheckLanguage } = require('./spellcheck.cjs')
const { createDesktopNotifier, createDesktopNotificationHandlers } = require('./desktopNotifications.cjs')
const { createWordChecker } = require('./games/wordPuzzle/wordChecker.cjs')
const { createSecuredIpc, PERSONAL_KEY } = require('./securedIpc.cjs')
const { openWordGuide } = require('./openWordGuide.cjs')
const { renderWordGuide } = require('./renderWordGuide.cjs')
const { publicUsers, updateUsersAsync } = require('./userPolicy.cjs')
const { isPrivateKey, readView, planWrite } = require('./privateViews.cjs')
const { eraseUserData } = require('./userErasure.cjs')
const { eraseSharedUserData } = require('./sharedErasure.cjs')
const { createTeamReader, registeredTeamDir, registeredWarehouseTeamDir } = require('./teamReadPolicy.cjs')
const { isSameTeamTarget } = require('./teamSwitch.cjs')
const { PLATFORM_SHARED_KV_KEYS, LIBRARIES } = require('./libraryKeys.cjs')
const { countWaitingAccessRequests } = require('./guideGrants.cjs')
const { createTrustedWindow } = require('./trustedWindow.cjs')
const { withFileLockAsync } = require('./fileLock.cjs')
const { exportBackup } = require('./backupPolicy.cjs')
const updater = require('./updater.cjs')
const registry = require('./registry.cjs')
const { purgeStoreAsync, scrubBackup, localDay } = require('./sickLeaveRetention.cjs')
const { createLocalAI } = require('./localAI.cjs')
const { createAssistantWorkerClient } = require('./assistantWorkerClient.cjs')
const { resolveAssistantAnswer, fingerprint } = require('./assistantPlanner.cjs')
const { conciseGuideFact, conciseGuideFallback } = require('./assistantAnswers.cjs')
const { publicAnswer } = require('./assistantPublicSources.cjs')
const { buildHubertSystemPrompt, buildGeneralSystemPrompt } = require('./assistantPersona.cjs')
const { buildEvidencePrompt } = require('./assistantPrompt.cjs')
const { detectQuestionLanguage } = require('./assistantContext.cjs')
const { buildUnansweredLogEntry } = require('./assistantUnansweredLog.cjs')
const { registerWarehouse } = require('./warehouse/register.cjs')
const { closeWarning: finlandCloseWarning } = require('./warehouse/finland/register.cjs')
const { createTeamUsersReader } = require('./warehouse/hubUser.cjs')
const { createDiagnosticsLog, installMainDiagnostics, createCrashRecovery } = require('./diagnostics.cjs')
if (!app.isPackaged && process.env.TCD_HUB_USER_DATA_DIR) app.setPath('userData', process.env.TCD_HUB_USER_DATA_DIR)
// Persistent log + local crash dumps in %APPDATA%\tcd-hub: "the app just closed" used to leave no trace at all.
const diagnostics = createDiagnosticsLog(path.join(app.getPath('userData'), 'logs'))
installMainDiagnostics(diagnostics)
try { crashReporter.start({ uploadToServer: false }) } catch (error) { diagnostics.write('warn', 'crashReporter kunne ikke starte', error) }
diagnostics.write('info', `start ${app.getVersion()} packaged=${app.isPackaged} argv=${JSON.stringify(process.argv.slice(1))}`)
// One instance per user profile. A second instance shared userData with the first, lost the GPU cache
// ("Unable to move the cache") and rendered everything on the CPU, while doubling the load on the share.
if (!app.requestSingleInstanceLock()) {
  diagnostics.write('info', 'en anden instans kører allerede - fokuserer den i stedet')
  app.exit(0)
  return
}
app.on('second-instance', () => {
  const win = mainWindow
  if (!win || win.isDestroyed()) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})
app.on('child-process-gone', (_event, details) => diagnostics.write('error', 'CHILD PROCESS GONE', details))
app.on('render-process-gone', (_event, _contents, details) => diagnostics.write('error', 'RENDER PROCESS GONE', details))
app.on('before-quit', () => diagnostics.write('info', 'before-quit'))
app.on('will-quit', () => diagnostics.write('info', 'will-quit'))
// Never call app.setAppUserModelId: a new taskbar identity splits the app from users' existing pinned icons (toasts work without it).
let localAI = null
let warehouse = null
// The Hub's own window; tracking windows (Finlandsforsendelser) are BrowserWindows too, so it is never "the first one".
let mainWindow = null
// Every window made by createWindow: the windows that get broadcasts (a tracking window shows a courier's site and must not).
const hubWindows = new Set()
// Sættes når multiplayer-tjenesten findes; before-quit venter på dens indeks-skrivninger.
let multiplayerSettled = null
let wordChecker = null
let assistantBackend = null
let authService = null
let accountService = null
let guestStore = null
// Last-resort safety net (installMainDiagnostics): fatal main-process errors go to logs\main.log instead of terminating silently.
function appUrl() { return !app.isPackaged && process.env.ELECTRON_START_URL || pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href }
function normalizedAppUrl(value) { const url = new URL(value); url.search = ''; url.hash = ''; return url.href }
const ipcMain = createSecuredIpc(nativeIpcMain, {
  auth: () => authService,
  accounts: () => accountService,
  currentFolder: () => currentTeamFolder,
  listTeams: () => registry.listTeams(platformRoot),
  trusted: createTrustedWindow(BrowserWindow, appUrl),
})

// Brugerens mappevalg fra Manager Panel gemmes her og overlever opdateringer.
function userConfigPath() {
  return path.join(app.getPath('userData'), 'storage-config.json')
}

// Lokal spejl-cache af den delte store — altid tilgængelig, bruges som
// fallback når netværksstien ikke kan læses (se offlineSync.cjs). Navnerummes
// pr. team (scope) så flere teams' offline-caches aldrig blandes sammen på
// samme maskine (relevant for Creators team-skift, se switchToTeamDir).
function localCacheDir(scope) {
  return path.join(app.getPath('userData'), 'offline-cache', scope || '_platform')
}
function guardAccountReplay(entry, callback) {
  if (!accountService) throw new Error('ACCOUNT_SERVICE_NOT_READY')
  return accountService.runWrite(() => { accountService.assertReferences(entry.key, entry.kind === 'update' ? entry.operation : entry.value); return callback() })
}
function assertNoPendingAccountSync() {
  const cacheRoot = path.join(app.getPath('userData'), 'offline-cache')
  if (!fs.existsSync(cacheRoot)) return
  for (const scope of fs.readdirSync(cacheRoot, { withFileTypes: true }).filter(item => item.isDirectory())) {
    const queue = createStore(path.join(cacheRoot, scope.name)).get('__offline-queue__', { skipCache: true })
    if (queue !== undefined && !Array.isArray(queue)) throw new Error('KV_INVALID_OPERATION')
    if (queue?.length) throw new Error('ACCOUNT_PENDING_SYNC')
  }
}
function accountDataChanged() {
  authService?.invalidateAll()
  try {
    store.invalidate?.(); sharedStore.invalidate?.()
    assistantBackend?.stop()
    broadcast('kv:changed', store.keys())
    broadcast('assistant:context-changed')
  } catch { console.error('Supply Chain Hub: account migration saved; view refresh must be retried') }
}

/**
 * Resolve the shared data directory, in priority order:
 *  1. TCD_HUB_DATA_DIR environment variable
 *  2. "dataDir" in supply-chan-hub.config placed next to the executable
 *  3. Folder chosen in the app (Manager Panel), stored in userData
 *  4. Local per-user fallback: <userData>/data
 * If a configured directory can't be created/accessed, falls back to local.
 * `failedSources` lists any higher-priority candidates that were attempted
 * and failed before landing on the returned one — used to warn the user that
 * they silently started in local-only mode instead of the intended shared folder.
 */
function resolveDataDir() {
  const candidates = []

  if (process.env.TCD_HUB_DATA_DIR) {
    candidates.push({ dir: process.env.TCD_HUB_DATA_DIR, source: 'env' })
  }

  const exeDir = process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe'))
  for (const configDir of [exeDir, path.join(__dirname, '..')]) {
    for (const configFileName of ['supply-chan-hub.config', 'tcd-hub.config.json']) {
      try {
        const configPath = path.join(configDir, configFileName)
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
        if (config.dataDir) {
          // Relative paths resolve against the config file's directory.
          candidates.push({ dir: path.resolve(configDir, config.dataDir), source: 'config' })
          break
        }
      } catch {
        // No valid config file with this name — try the next one.
      }
    }
    if (candidates.some(candidate => candidate.source === 'config')) break
  }

  try {
    const userConfig = JSON.parse(fs.readFileSync(userConfigPath(), 'utf8'))
    if (userConfig.dataDir) {
      candidates.push({ dir: userConfig.dataDir, source: 'user' })
    }
  } catch {
    // No user-chosen folder yet.
  }

  candidates.push({ dir: path.join(app.getPath('userData'), 'data'), source: 'default' })

  const failedSources = []
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate.dir, { recursive: true })
      fs.accessSync(candidate.dir, fs.constants.W_OK)
      return { dir: candidate.dir, source: candidate.source, failedSources }
    } catch (err) {
      failedSources.push(candidate.source)
      console.error(`TCD Hub: data dir "${candidate.dir}" is not usable (${err.code}), trying next`)
    }
  }
  throw new Error('No writable data directory available')
}

let store
let dataDirSource = 'default'
// Roden hvor det centrale team-/bruger-register (_registry/) ligger — resolveDataDir()s
// resultat er nu PLATFORMROD, ikke nødvendigvis et specifikt teams egen datamappe.
let platformRoot = null
// Mappenavnet for det team storen aktuelt peger på (null = peger stadig kun på platformroden,
// dvs. før et team er slået op — sker kun helt kortvarigt før login/signup er fuldført).
let currentTeamFolder = null
let stopWatcher = null
// Direkte (ikke-offline-spejlet) users-laesning: cache store-instansen pr.
// datamappe — createStore laver ellers en synkron mkdirSync mod M: pr. kald.
// Instansen har ingen egen watcher, saa dens read-cache invalideres af
// hoved-watcheren (startWatcher) naar 'users' aendres paa disken.
let directUsersStore = { dir: null, store: null }
const usersStore = () => {
  if (directUsersStore.dir !== store.dataDir) directUsersStore = { dir: store.dataDir, store: createSharedStore(store.dataDir, { externallyWatched: true }) }
  return directUsersStore.store
}
// Platform-delt store (Fase 9.1): data der IKKE hører til noget enkelt team (fx madplanen —
// alle teams spiser i samme kantine). Peger på <platformRoot>/_shared/, oprettes ÉN gang ved
// opstart og skiftes ALDRIG ud ved team-skift (i modsætning til `store`). Nøgler heri er
// listet i SHARED_KV_KEYS — kv:*-handlerne ruter dertil i stedet for det aktive teams store.
let sharedStore = null
let stopSharedWatcher = null
const SHARED_KV_KEYS = PLATFORM_SHARED_KV_KEYS
// Faelles for alle resiliente stores: naar en baggrundshentning (spejl-foerst,
// se offlineSync.getAsync) opdager at M: afviger fra det viste spejl, faar
// vinduerne besked praecis som ved en watcher-aendring.
const broadcastKvChanged = createDebouncedBroadcast(100)
// Set once the multiplayer service exists: the watcher only announces index content this client has not announced itself.
const multiplayerHooks = {
  indexChangedOnDisk: () => broadcast('multiplayer:changed'),
  usersChanged: () => {},
}
const resilientOptions = () => ({ onSyncResult: handleSyncResult, guardReplay: guardAccountReplay, onRevalidated: broadcastKvChanged })
// Baggrundsarbejde paa det DELTE drev maa aldrig konkurrere med brugeren. Tager
// det laengere end dette, skal det staa i loggen - ogsaa i produktion.
const SLOW_BACKGROUND_WORK_MS = 20000
let updateCheckTimer = null
let updateInProgress = false
// Forbindelsesstatus til den delte datamappe — opdateres af store.watch()'s
// polling når et netværksdrev forsvinder/kommer tilbage, samt én gang ved
// opstart hvis appen måtte falde tilbage til en lavere-prioriteret mappe.
let storageConnected = true
let storageStartedDisconnected = false
let storageFailedSources = []
let storageConnectionSince = Date.now()

const UPDATE_CHECK_INTERVAL = 15 * 60 * 1000

/** Tjekker manifestet i den fælles opdateringskanal (platformrod, delt af ALLE teams) og notificerer alle vinduer ved ny version. */
function checkForUpdates() {
  try {
    // Undgå at afbryde en opdatering, der allerede henter i baggrunden.
    if (updateInProgress) return null
    const manifest = updater.readManifest(platformRoot)
    if (manifest && updater.isNewerVersion(manifest.version, app.getVersion())) {
      broadcast('updates:available', manifest)
      return manifest
    }
    return null
  } catch (err) {
    console.error('TCD Hub: update check failed', err)
    return null
  }
}

// Debounce batches of changed keys to reduce re-render storms in renderer.
// When multiple files change within 100ms, batch them into a single broadcast.
function createDebouncedBroadcast(delayMs = 100) {
  let timer = null
  let pendingKeys = new Set()

  return (changedKeys) => {
    changedKeys.forEach(k => pendingKeys.add(k))
    
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (pendingKeys.size > 0) {
        broadcast('kv:changed', Array.from(pendingKeys))
        if (pendingKeys.has('improvement-cases')) broadcast('improvements:changed')
        if (pendingKeys.has('high-fives')) broadcast('highFives:changed')
        if (pendingKeys.has('link-library')) broadcast('links:changed')
        if (pendingKeys.has(GUIDE_FEEDBACK_KEY)) broadcast('guide-feedback:changed')
        if ([...pendingKeys].some(key => key.startsWith('nisse-finds-'))) broadcast('nisse:changed')
        if (pendingKeys.has('multiplayer-index')) multiplayerHooks.indexChangedOnDisk()
        pendingKeys.clear()
      }
      timer = null
    }, delayMs)
  }
}

// Skjult/minimeret vindue: watcherne tikker langsomt; ved gendannelse scannes straks.
let windowVisible = true

function applyWatchVisibility() {
  for (const s of [store, sharedStore]) {
    if (typeof s?.setWatchVisibility === 'function') s.setWatchVisibility(windowVisible)
  }
}

function setWindowVisible(visible) {
  if (windowVisible === visible) return
  windowVisible = visible
  applyWatchVisibility()
}

function startWatcher({ initialScan = 'sync' } = {}) {
  if (stopWatcher) stopWatcher()
  const debouncedBroadcast = createDebouncedBroadcast(100)
  stopWatcher = store.watch(tracked('watcher:team', (changedKeys) => {
    if (changedKeys.includes('users') && directUsersStore.store) directUsersStore.store.invalidate()
    // Roles/passwords changed on another PC: every window's auth snapshot is re-read in the background at once (soft;
    // the old snapshot answers meanwhile, at most 60 s old). Local identity changes still use the hard invalidateAll.
    if (changedKeys.includes('users')) authService?.revalidateAll()
    debouncedBroadcast(changedKeys)
  }), setStorageConnected, { initialScan })
  applyWatchVisibility()
}

/**
 * Selv-helbredende étgangs-migrering (Fase 9.1): hvis madplanen endnu ikke findes i den delte
 * store, men findes i et af de eksisterende teams mapper (fra dengang den var team-scoped),
 * kopiér den over ÉN gang. Kaldes ved hver opstart — billig no-op når migreringen allerede er sket.
 */
function migrateSharedMealPlanIfNeeded() {
  try {
    if (sharedStore.get('meal-plan-weeks') !== undefined) return
    for (const team of registry.listTeams(platformRoot)) {
      const teamDir = path.join(platformRoot, team.folderName)
      const legacyMealPlan = createStore(teamDir).get('meal-plan-weeks')
      if (legacyMealPlan !== undefined) {
        sharedStore.set('meal-plan-weeks', legacyMealPlan)
        console.log(`TCD Hub: migrerede team-scoped madplan fra "${team.folderName}" til den delte store`)
        return
      }
    }
  } catch (err) {
    console.error('TCD Hub: madplan-migrering fejlede', err)
  }
}

/**
 * Ved opstart: madplanen er flyttet til den delte store for laenge siden. Tjek det
 * asynkront UDEN kontolaasen - runWrite tager den globale kontolaas synkront (en ny
 * laasefil paa M: koster 3-10 s med frossen main-traad og blokerer andres login).
 * Kun hvis madplanen mangler, koeres den gamle migrering.
 */
async function migrateSharedMealPlanOnStartup() {
  try {
    if ((await sharedStore.getAsync('meal-plan-weeks')) !== undefined) return
    // runWrite() er synkron og kaster STRAKS (attempts:1) hvis kontolaasen er
    // kortvarigt optaget. Proeves igen ved naeste opstart.
    if (!accountService.pending()) accountService.runWrite(migrateSharedMealPlanIfNeeded)
  } catch (err) {
    console.error('TCD Hub: madplan-migreringstjek fejlede (proeves igen ved naeste opstart):', err)
  }
}

function startSharedWatcher({ initialScan = 'sync' } = {}) {
  if (stopSharedWatcher) stopSharedWatcher()
  const debouncedBroadcast = createDebouncedBroadcast(100)
  stopSharedWatcher = sharedStore.watch(tracked('watcher:shared', (changedKeys) => {
    // A session revoked or renewed on another PC: re-read every window's auth snapshot in the background right away (soft).
    if (changedKeys.includes('active-sessions')) authService?.revalidateAll()
    debouncedBroadcast(changedKeys)
  }), () => {}, { initialScan })
  applyWatchVisibility()
}

/** Fjerner temp-filer og forberedte filer som crashede klienter har efterladt i de delte mapper. Best effort og helt i baggrunden. */
function sweepSharedTempFiles() {
  if (storageStartedDisconnected || !storageConnected || !platformRoot) return
  const teamDir = store?.dataDir
  const directories = [path.join(platformRoot, '_shared'), path.join(platformRoot, '_shared', 'multiplayer'), path.join(platformRoot, '_lagerstyring'), registry.registryDir(platformRoot)]
  if (teamDir) directories.push(teamDir, path.join(teamDir, 'lagerstyring'), path.join(teamDir, 'lagerstyring', 'placeringer'))
  for (const directory of directories) {
    // Only folders that exist (no warehouse folder is created for a team without it); checked without blocking main.
    fs.promises.access(directory)
      .then(() => storeFor(directory).sweepStaleTempFilesAsync())
      .then(removed => { if (removed.length) console.log(`TCD Hub: fjernede ${removed.length} forladte temp-filer i ${directory}`) })
      .catch(() => {})
  }
}

/** Aktuel forbindelsesstatus til den delte datamappe — sendt til renderer ved opstart og efter hver ændring. */
function getStorageConnectionStatus() {
  return {
    connected: storageConnected,
    dataDir: store.dataDir,
    source: dataDirSource,
    since: storageConnectionSince,
    startedDisconnected: storageStartedDisconnected,
    failedSources: storageFailedSources,
    pendingSyncCount: store.getPendingSyncCount(),
  }
}

/** Kaldes af store.watch() når dataDir skifter mellem tilgængelig/utilgængelig. */
function setStorageConnected(connected) {
  if (connected === storageConnected) return
  storageConnected = connected
  storageConnectionSince = Date.now()
  broadcast('storage:connection-changed', getStorageConnectionStatus())
  // M: is back: Placeringer's waiting actions are replayed now instead of at the next 30 s check.
  if (connected) warehouse?.replayWrites()
}

/** Kaldes af den resiliente store når en offline-kø er (delvist) afspillet mod netværksstien. */
function handleSyncResult(result) {
  broadcast('storage:sync-result', result)
  // Antallet af afventende ændringer kan have ændret sig — opdater også statusvisningen.
  broadcast('storage:connection-changed', getStorageConnectionStatus())
}

// Et forsøg der rammer et travlt delt drev retter kun sig selv hvis NOGEN
// prøver igen senere — uden dette holder en afventende ændring sig kun kø indtil
// brugeren selv trykker "prøv igen" eller drevet tilfældigvis skifter forbindelse.
// Kører uafhængigt af hvilken store-instans der er aktiv lige nu (store-variablen
// genindlæses ved hvert kald), så den behøver ikke genstartes ved team/mappe-skift.
const PENDING_SYNC_RETRY_INTERVAL = 45 * 1000
let pendingSyncRetryTimer = null
function retryPendingSyncIfAny() {
  try { if (store.getPendingSyncCount() > 0) store.retrySyncNow() } catch (err) { console.error('TCD Hub: automatisk gen-synkronisering fejlede', err) }
}
function startPendingSyncRetry() {
  if (pendingSyncRetryTimer) return
  pendingSyncRetryTimer = setInterval(retryPendingSyncIfAny, PENDING_SYNC_RETRY_INTERVAL)
  pendingSyncRetryTimer.unref?.()
}

// --- Automatisk backup -------------------------------------------
// Skriver hele storen (dekrypteret) til <datamappe>/Backup/. To lag:
// 1) ÉN daglig fil (tcd-hub-auto-backup-YYYY-MM-DD.json), som hidtil.
// 2) I arbejdstiden (06-16) DESUDEN én fil PR. TIME
//    (tcd-hub-auto-backup-YYYY-MM-DD_HH.json). Uden dette lag kan op til et
//    helt døgns ændringer gå tabt hvis noget overskriver data midt på dagen
//    (skete for TRR 2026-09-18 — kun morgen-backuppen fandtes, så alt der
//    blev tastet ind resten af dagen kunne ikke genskabes fra en backup).
// 3) Billed-blobs (uforanderlige) kopieres ÉN gang hver til Backup/billeder/
//    (imageBackup.cjs); dagsfilen udelader de billeder, der har en kopi dér.
// Exclusive create ('wx') sikrer at kun én af de delte klienter skriver en given fil.
// En fuld snapshot fylder ~32 MB pr. team. Derfor: alle timefiler for I DAG
// (hoejst en times tab), men kun ÉN fil pr. afsluttet dag. Med 14 dages
// historik bliver det ~25 filer pr. team i stedet for hundredvis.
const AUTO_BACKUP_KEEP_DAYS = 14
const AUTO_BACKUP_HOURLY_START_HOUR = 6
const AUTO_BACKUP_HOURLY_END_HOUR = 16 // eksklusiv - sidste time-backup tages kl. 15
const AUTO_BACKUP_CHECK_INTERVAL = 60 * 60 * 1000
// En fuld dump tager ~1-3 min. over SMB. Laasen maa derfor holde laenge nok til
// at en langsom klient kan blive faerdig, men frigives igen hvis den crasher.
const AUTO_BACKUP_LOCK_STALE_MS = 15 * 60 * 1000
let autoBackupTimer = null

// Asynkront: en synkron existsSync mod M: fryser main-traaden.
const existsAsync = target => fsp.access(target).then(() => true, () => false)

/** Skriver `payload` til `fileName` medmindre filen allerede findes. Returnerer true hvis DENNE klient skrev den. */
async function writeBackupFileOnce(backupDir, fileName, payload) {
  const target = path.join(backupDir, fileName)
  if (await existsAsync(target)) return false
  let handle
  try {
    handle = await fsp.open(target, 'wx')
  } catch (err) {
    if (err.code === 'EEXIST') return false // En anden klient nåede det først.
    throw err
  }
  try {
    await handle.write(payload)
  } finally {
    await handle.close()
  }
  return true
}

async function backupStore(targetStore) {
  try {
    const backupDir = path.join(targetStore.dataDir, 'Backup')
    const now = new Date()
    const today = now.toISOString().slice(0, 10)
    const hour = now.getHours()

    const wanted = [`tcd-hub-auto-backup-${today}.json`]
    if (hour >= AUTO_BACKUP_HOURLY_START_HOUR && hour < AUTO_BACKUP_HOURLY_END_HOUR) {
      wanted.push(`tcd-hub-auto-backup-${today}_${String(hour).padStart(2, '0')}.json`)
    }
    // Tjek foer vi bygger indholdet: en dump er ~650 filer over SMB, saa den maa
    // kun koere naar der faktisk mangler en fil.
    if ((await Promise.all(wanted.map(name => existsAsync(path.join(backupDir, name))))).every(Boolean)) return

    await fsp.mkdir(backupDir, { recursive: true })
    // Pladsen skal KRAEVES foer dumpen, ikke efter. Tidligere afgjorde 'wx' foerst
    // HVEM der vandt naar indholdet allerede var bygget - saa ved hvert klokkeslet
    // startede ALLE kørende klienter en fuld 650-noegle-dump samtidig, og alle
    // paa naer én smed resultatet vaek. Det maettede drevet i minutter og var
    // aarsagen til at helt almindelige gemninger tog 2-5 minutter for alle andre.
    await withFileLockAsync(path.join(backupDir, 'backup-in-progress.lock'), async () => {
      // Genkontrol inde i laasen: vinderen kan have skrevet filerne mens vi ventede.
      const present = await Promise.all(wanted.map(name => existsAsync(path.join(backupDir, name))))
      const missing = wanted.filter((name, index) => !present[index])
      if (!missing.length) return
      // Krypteret som selve storen (laeses med parseFileContents) - en backup maa ikke kunne aabnes i Notesblok.
      const snapshot = async include => encryptPayload(JSON.stringify({
        app: 'tcd-hub',
        formatVersion: 1,
        exportedAt: now.toISOString(),
        auto: true,
        // dumpAllAsync frem for dumpAll: den synkrone udgave laaste main-traaden i
        // op mod et minut, saa hele appen frøs hver gang en backup blev taget.
        // Afsluttet sygdom gemmes ikke - heller ikke i backuppen.
        data: scrubBackup(await targetStore.dumpAllAsync(include), localDay(now)),
      }))
      // Maalt paa et rigtigt team: 523 af 652 noegler og 39,9 af 40,4 MB er
      // billed-blobs. De er uforanderlige - en ny upload faar et nyt fileId - saa
      // at kopiere dem hver time var ren spild og tog minutter over SMB.
      // Timefilen daekker derfor kun de data der rent faktisk aendrer sig.
      // Billederne kopieres ÉN gang hver til Backup/billeder/ (imageBackup.cjs),
      // og dagsfilen udelader praecis dem der allerede har en kopi dér - saa et
      // billede altid ligger i mindst én backup. (07.11 tog dagsfilen med alle
      // billeder 401 s og optog drevet for alle.) Gendannelse overskriver kun de
      // noegler backuppen indeholder, saa billederne i storen roeres ikke.
      const fullName = missing.find(name => !/_\d{2}\.json$/.test(name))
      const dumpStartedAt = Date.now()
      let blobsWithCopy = new Set()
      try {
        const images = await backupImmutableBlobs({ dataDir: targetStore.dataDir, backupDir, isImmutableBlobKey, today, keepDays: AUTO_BACKUP_KEEP_DAYS })
        blobsWithCopy = images.backedUp
        if (images.copied || images.pruned) console.log(`TCD Hub: billed-backup i ${path.basename(targetStore.dataDir)}: ${images.copied} kopieret, ${images.pruned} fjernet, ${images.backedUp.size} sikret`)
      } catch (err) {
        console.warn('TCD Hub: billed-backup fejlede - dagsfilen tager alle billeder med:', err?.message || err)
      }
      const fullPayload = fullName ? await snapshot(key => !isImmutableBlobKey(key) || !blobsWithCopy.has(key)) : null
      if (fullName && await writeBackupFileOnce(backupDir, fullName, fullPayload)) console.log(`TCD Hub: fuld backup skrevet: ${fullName}`)
      for (const name of missing.filter(entry => entry !== fullName)) {
        // Er den fulde kopi lige taget, genbruges den frem for at laese alt igen.
        const payload = fullPayload || await snapshot(key => !isImmutableBlobKey(key))
        if (await writeBackupFileOnce(backupDir, name, payload)) console.log(`TCD Hub: time-backup skrevet: ${name}`)
      }
      const dumpMs = Date.now() - dumpStartedAt
      if (dumpMs >= SLOW_BACKGROUND_WORK_MS) console.warn(`TCD Hub: LANGSOM backup ${dumpMs} ms i ${path.basename(targetStore.dataDir)} - den beslaglaegger drevet for alle andre`)
    }, { attempts: 1, staleMs: AUTO_BACKUP_LOCK_STALE_MS })

    // Rotation: I DAG beholdes alle timefiler, saa man kan gaa hoejst en time
    // tilbage. AFSLUTTEDE dage klappes sammen til ÉN fil - den NYESTE fra dagen.
    // (Dagsfilen uden time-suffiks er dagens FOERSTE backup, altsaa den aeldste
    // tilstand; derfor er den sidste timefil den rigtige at beholde. Navnene
    // sorterer korrekt, fordi '.' kommer foer '_'.)
    const byDay = new Map()
    for (const name of await fsp.readdir(backupDir)) {
      const match = name.match(/^tcd-hub-auto-backup-(\d{4}-\d{2}-\d{2})(?:_\d{2})?\.json$/)
      if (!match) continue
      if (!byDay.has(match[1])) byDay.set(match[1], [])
      byDay.get(match[1]).push(name)
    }
    const days = [...byDay.keys()].sort()
    const doomed = new Set()
    for (const day of days) {
      if (day === today) continue
      for (const name of byDay.get(day).sort().slice(0, -1)) doomed.add(name)
    }
    for (const day of days.slice(0, Math.max(0, days.length - AUTO_BACKUP_KEEP_DAYS))) {
      for (const name of byDay.get(day)) doomed.add(name)
    }
    for (const name of doomed) await fsp.unlink(path.join(backupDir, name)).catch(() => {})
  } catch (err) {
    // En anden klient tager backup'en lige nu - det er den normale tilstand naar
    // flere sidder i samme hub, ikke en fejl.
    if (err.code === 'KV_LOCK_BUSY') return
    console.error('TCD Hub: automatisk backup fejlede', err)
  }
}


async function runAutoBackup() {
  // Sekventielt: to samtidige fulde dumps ville kappes om det samme drev.
  await backupStore(store)
  // Platform-delt data (fx madplanen, Fase 9.1) hører ikke til under noget team og skal derfor
  // sikkerhedskopieres separat, under sin egen _shared/Backup/-mappe.
  if (sharedStore) await backupStore(sharedStore)
}

function startAutoBackup({ immediate = true } = {}) {
  if (autoBackupTimer) clearInterval(autoBackupTimer)
  // immediate:false ved team-skift. Backup'en er asynkron og blokerer ikke
  // laengere appen, men den beslaglaegger stadig drevet - og teamets egne
  // brugere laver alligevel timens backup.
  const run = tracked('timer:auto-backup', () => runAutoBackup().catch(err => console.error('TCD Hub: automatisk backup fejlede', err)))
  if (immediate) run()
  // Timetjek dækker både midnat og klienter, der bare får lov at køre.
  autoBackupTimer = setInterval(run, AUTO_BACKUP_CHECK_INTERVAL)
  autoBackupTimer.unref?.()
}

// Sygdom gemmes kun til dagen er omme: én gang pr. dag (ved opstart og ved datoskift) slettes afsluttede
// sygemeldinger og deres automatiske beskeder i alle teams. Hver klient gør det; det er idempotent og låser kun
// en nøgle, når der faktisk er noget at slette.
const SICK_PURGE_CHECK_INTERVAL = 60 * 60 * 1000
let sickPurgeTimer = null
let sickPurgedDay = null
let sickPurgeRunning = false
async function purgeFinishedSickLeave() {
  const today = localDay(new Date())
  if (!platformRoot || sickPurgedDay === today) return
  // Et langsomt drev må ikke give to overlappende kørsler.
  if (sickPurgeRunning) return
  sickPurgeRunning = true
  try {
    let teams
    try { teams = registry.listTeams(platformRoot) } catch (err) { console.warn('TCD Hub: sygdomsoprydning kunne ikke læse teams', err.message); return }
    let failed = false
    for (const team of teams) {
      try {
        const removed = await purgeStoreAsync(storeFor(registeredTeamDir(platformRoot, teams, team.folderName).directory), today)
        if (removed) console.log(`TCD Hub: slettede ${removed} afsluttede sygemeldinger/beskeder i ${team.folderName}`)
      } catch (err) {
        failed = true
        console.warn(`TCD Hub: sygdomsoprydning i ${team.folderName} fejlede`, err.code || err.message)
      }
    }
    // Et team der var låst eller utilgængeligt prøves igen ved næste time-tjek.
    if (!failed) sickPurgedDay = today
  } finally {
    sickPurgeRunning = false
  }
}

function startSickLeavePurge() {
  if (sickPurgeTimer) return
  // Dev points at the production drive: the irreversible purge only runs in a released build (or when asked for explicitly).
  if (!app.isPackaged && process.env.TCD_HUB_SICK_PURGE !== '1') return
  // Lidt efter opstart, så login og første visning ikke venter på drevet.
  const trackedPurge = tracked('timer:sick-purge', purgeFinishedSickLeave)
  const purge = () => { trackedPurge().catch(() => {}) }
  setTimeout(purge, 20_000).unref?.()
  sickPurgeTimer = setInterval(purge, SICK_PURGE_CHECK_INTERVAL)
  sickPurgeTimer.unref?.()
}

/** Kopierer alle datafiler til den nye mappe og skifter storen over. */
function switchDataDir(newDir) {
  localAI?.stop()
  broadcast('assistant:context-changed')
  const oldDir = store.dataDir
  if (path.resolve(newDir) === path.resolve(oldDir)) {
    return { dataDir: oldDir, migratedFiles: 0 }
  }

  fs.mkdirSync(newDir, { recursive: true })
  fs.accessSync(newDir, fs.constants.W_OK)

  let migratedFiles = 0
  for (const name of fs.readdirSync(oldDir)) {
    if (!name.endsWith('.json')) continue
    // Eksisterende filer i målmappen bevares — den nye mappe kan allerede
    // være i brug af andre klienter.
    const target = path.join(newDir, name)
    if (!fs.existsSync(target)) {
      fs.copyFileSync(path.join(oldDir, name), target)
      migratedFiles++
    }
  }

  fs.writeFileSync(userConfigPath(), JSON.stringify({ dataDir: newDir }, null, 2))

  store = createResilientStore(createSharedStore(newDir), createStore(localCacheDir(currentTeamFolder)), resilientOptions())
  dataDirSource = 'user'
  // Netop verificeret tilgængelig ovenfor (mkdirSync+accessSync) — nulstil
  // eventuel "startede offline"-tilstand fra opstart.
  storageStartedDisconnected = false
  storageFailedSources = []
  setStorageConnected(true)
  startWatcher()
  startAutoBackup()

  // Alle keys kan have ændret sig — bed alle vinduer om at genindlæse.
  broadcast('kv:changed', store.keys())
  return { dataDir: newDir, migratedFiles }
}

/**
 * Skifter storen over til et specifikt teams datamappe, kaldet efter et
 * registeropslag (email -> team) ved login/signup. I modsætning til
 * switchDataDir() (brugerens manuelle mappevalg i Datalagring) migrerer denne
 * IKKE løse .json-filer over og skriver IKKE storage-config.json — et teams
 * mappe hører til under platformRoot og skal ikke forveksles med brugerens
 * egen manuelle override af HELE lagerstien.
 */
function switchToTeamDir(folderName, newDir) {
  if (isSameTeamTarget({ folder: currentTeamFolder, dataDir: store?.dataDir }, folderName, newDir)) return { dataDir: store.dataDir }
  fs.mkdirSync(newDir, { recursive: true })
  fs.accessSync(newDir, fs.constants.W_OK)

  localAI?.stop()
  broadcast('assistant:context-changed')

  if (stopWatcher) stopWatcher()
  store = createResilientStore(createSharedStore(newDir), createStore(localCacheDir(folderName)), resilientOptions())
  currentTeamFolder = folderName
  authService?.invalidateAll()
  dataDirSource = 'team'
  storageStartedDisconnected = false
  storageFailedSources = []
  setStorageConnected(true)
  // Hub-skift skal foeles oejeblikkeligt. Watcher-scanning og
  // noeglelisten er alle SMB-kald, saa de koerer foerst efter skiftet er meldt
  // tilbage - ellers fryser Ctrl+K-skiftet mens de venter paa drevet.
  setImmediate(() => {
    startWatcher({ initialScan: 'async' })
    startAutoBackup({ immediate: false })
    // keysAsync frem for keys(): den synkrone udgave laaser main-traaden mens
    // hele teammappen listes over netvaerket.
    store.keysAsync().then(keys => broadcast('kv:changed', keys)).catch(err => console.error('TCD Hub: kunne ikke opdatere efter hub-skift', err))
  })
  return { dataDir: newDir }
}

function broadcast(channel, payload) {
  if (channel === 'assistant:context-changed') assistantBackend?.stop()
  if (channel === 'kv:changed') {
    assistantBackend?.invalidate(payload)
    if (payload?.includes?.('users')) multiplayerHooks.usersChanged()
    if (payload?.some(key => ['guides', 'shared-guides', 'guide-access-requests', 'knowledge-articles', 'shared-knowledge-articles', 'knowledge-access-requests', 'users'].includes(key))) broadcast('assistant:guides-changed')
  }
  for (const win of hubWindows) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload)
  }
}

// The person's Finlandsforsendelser changes not in the sheet yet are kept on M:, but closing should not hide them (as
// Finland T&T did). A quit already under way (an update, before-quit) is not held up, and a check that fails or takes
// longer than a few seconds (M: slow or away) closes without asking.
const FINLAND_CLOSE_CHECK_MS = 3000
async function confirmFinlandClose(win, senderId) {
  if (!warehouse || updateInProgress || quitFlushed) return true
  let timer = null
  const timedOut = new Promise(resolve => { timer = setTimeout(() => resolve(0), FINLAND_CLOSE_CHECK_MS) })
  const count = await Promise.race([warehouse.finlandPending({ sender: { id: senderId } }).catch(() => 0), timedOut]).finally(() => clearTimeout(timer))
  if (!count || win.isDestroyed()) return true
  const { response } = await dialog.showMessageBox(win, finlandCloseWarning(count))
  return response === 0
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    autoHideMenuBar: true,
    // Midnight blue from the very first frame, before the startup intro in index.html is painted (no white flash).
    backgroundColor: '#0B1422',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    // Avoid a blank white window while the app bundle loads.
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  mainWindow = win
  hubWindows.add(win)

  // Vinduet er skjult indtil foerste maling for at undgaa et hvidt glimt. Men
  // paa et langsomt drev kan den maling traekke ud, og brugeren sidder saa og
  // kigger paa INGENTING efter at have klikket paa ikonet. Vis derfor vinduet
  // alligevel efter kort tid, saa appen altid kvitterer for klikket.
  const revealTimer = setTimeout(() => { if (!win.isDestroyed() && !win.isVisible()) win.show() }, 1200)
  win.once('ready-to-show', () => { clearTimeout(revealTimer); if (!win.isDestroyed()) win.show() })
  win.once('closed', () => clearTimeout(revealTimer))
  // Fokustab (blur) taeller ikke som skjult.
  win.on('minimize', () => setWindowVisible(false))
  win.on('hide', () => setWindowVisible(false))
  win.on('restore', () => setWindowVisible(true))
  win.on('show', () => setWindowVisible(true))
  const senderId = win.webContents.id
  // Danish until the renderer reports the user's language.
  applySpellcheckLanguage(win.webContents.session, 'da')
  win.webContents.on('destroyed', () => authService?.forget(senderId))
  win.webContents.on('will-navigate', (event, target) => {
    if (normalizedAppUrl(target) !== normalizedAppUrl(appUrl())) event.preventDefault()
  })

  // Always on: a crashed renderer used to leave a blank window (or none) and no trace.
  const crashRecovery = createCrashRecovery()
  win.webContents.on('render-process-gone', (_e, details) => {
    diagnostics.write('error', 'RENDERER GONE', details)
    if (!win.isDestroyed() && crashRecovery.shouldReload(details.reason)) {
      diagnostics.write('info', 'genindlæser vinduet efter renderer-nedbrud')
      win.webContents.reload()
    }
  })
  win.webContents.on('unresponsive', () => diagnostics.write('warn', 'RENDERER UNRESPONSIVE'))
  win.webContents.on('responsive', () => diagnostics.write('info', 'renderer responsive again'))
  win.webContents.on('did-fail-load', (_e, code, description) => diagnostics.write('error', 'DID FAIL LOAD', code, description))
  win.webContents.on('console-message', event => {
    if (event.level === 'error') diagnostics.write('error', 'RENDERER:', String(event.message).slice(0, 2000), `(${event.sourceId}:${event.lineNumber})`)
  })
  win.on('closed', () => diagnostics.write('info', 'window closed'))
  // No tracking window may keep the app running once the Hub's window is gone.
  win.on('closed', () => {
    hubWindows.delete(win)
    if (mainWindow === win) mainWindow = null
    warehouse?.closeTrackingWindows()
  })
  guardCloseWhileSaving(win, {
    // Placeringer: only an action not yet written to this PC's disk (outbox) holds the window; what is written is replayed.
    hasPendingWrites: () => mainActivity.isBusy(isQuitWriteChannel) || hasWritesInFlight() || Boolean(warehouse?.hasPendingWrites()),
    whenSaved: () => {
      diagnostics.write('info', 'lukning venter: gemninger er stadig på vej til drevet')
      const startedAt = Date.now()
      const left = () => Math.max(0, CLOSE_WHILE_SAVING_MAX_MS - (Date.now() - startedAt))
      return mainActivity.whenIdle(isQuitWriteChannel, left()).then(() => whenWritesSettled(left()))
        .then(settled => Promise.resolve(warehouse ? warehouse.whenWritesSettled(left()) : true).then(placed => settled !== false && placed))
        .then(settled => diagnostics.write('info', `lukning: gemninger ${settled ? 'færdige' : 'IKKE færdige'} efter ${Date.now() - startedAt} ms`))
    },
    showMessage: (options, signal) => dialog.showMessageBox(win, { ...options, signal }),
    language: () => uiLanguage,
    confirmClose: () => confirmFinlandClose(win, senderId),
  })

  // Opt-in diagnostics (set TCD_HUB_DEBUG=1): also surface the full renderer console in the terminal.
  if (process.env.TCD_HUB_DEBUG) {
    win.webContents.on('console-message', event => console.log('RENDERER:', event.level, event.message, `(${event.sourceId}:${event.lineNumber})`))
  }

  // Open external links (e.g. mailto:, https://) in the OS default handler.
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Only web and mail addresses leave the app; file:, custom protocols and the like never do.
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })

  // No app menu (autoHideMenuBar) means the usual DevTools accelerators may not
  // be registered — bind F12 / Ctrl+Shift+I explicitly so support/debugging works.
  // In a released build only the creator may open them: the console can call the
  // storage API directly, so it must not be one keypress away for everyone.
  const devToolsAllowed = () => {
    if (!app.isPackaged) return true
    try { return authService?.current(win.webContents.id).role === 'creator' } catch { return false }
  }
  win.webContents.on('devtools-opened', () => { if (!devToolsAllowed()) win.webContents.closeDevTools() })
  win.webContents.on('before-input-event', (event, input) => {
    // Electron's default menu closes the window (and quits the app) on Ctrl+W, a habit from browser tabs.
    if (input.control && input.key.toLowerCase() === 'w') {
      event.preventDefault()
      return
    }
    const isF12 = input.key === 'F12'
    const isCtrlShiftI = input.control && input.shift && input.key.toLowerCase() === 'i'
    if ((isF12 || isCtrlShiftI) && devToolsAllowed()) {
      win.webContents.toggleDevTools()
    }
  })

  const devServerUrl = !app.isPackaged && process.env.ELECTRON_START_URL
  if (devServerUrl) {
    win.loadURL(devServerUrl)
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  }
}

app.whenReady().then(() => {
  const startedAt = Date.now()
  // Support-diagnostik: viser om WebGL kører på rigtig GPU eller software.
  // Læses først efter 5s — ved ready-tid melder alt altid "disabled" (GPU-
  // processen er ikke færdiginitialiseret). Korrupte GPU-cache-mapper i
  // userData ("Unable to move the cache: Access is denied") kan slå GPU'en
  // helt fra — fix: slet GPUCache/Cache/Dawn*-mapperne i %APPDATA%\tcd-hub.
  setTimeout(() => {
    try { console.log('TCD Hub: GPU feature status', JSON.stringify(app.getGPUFeatureStatus())) } catch { /* ikke kritisk */ }
  }, 5000)
  // Main-thread watchdog: every freeze over 2 s is logged, so "the app hangs" reports come with evidence.
  let lastTick = performance.now()
  setInterval(() => {
    const now = performance.now(), stalledMs = now - lastTick - 1000
    if (stalledMs > 2000) diagnostics.write('warn', `MAIN BLOCKED ${Math.round(stalledMs)} ms – ${mainActivity.describe()}`)
    lastTick = now
  }, 1000).unref()
  const resolved = resolveDataDir()
  platformRoot = resolved.dir
  accountService = createAccountService({ getRoot: () => platformRoot, registry, openStore: createStore, assertNoPendingSync: assertNoPendingAccountSync, contextTtlMs: 5000 })
  store = createResilientStore(createSharedStore(resolved.dir), createStore(localCacheDir()), resilientOptions())
  dataDirSource = resolved.source
  storageStartedDisconnected = resolved.failedSources.length > 0
  storageFailedSources = resolved.failedSources
  storageConnected = !storageStartedDisconnected
  storageConnectionSince = Date.now()
  console.log('TCD Hub: using data directory', store.dataDir)
  if (storageStartedDisconnected) {
    console.error('TCD Hub: preferred data dir(s) unavailable at startup, fell back after trying:', resolved.failedSources)
  }

  // Platform-delt store (Fase 9.1) — oprettes én gang, uafhængig af hvilket team der er aktivt.
  sharedStore = createResilientStore(createSharedStore(path.join(platformRoot, '_shared')), createStore(localCacheDir('_shared')), resilientOptions())

  guestStore = createStore(path.join(app.getPath('userData'), 'guest-preferences'))
  authService = createAuthService({
    registry, getRoot: () => platformRoot,
    runWrite: accountService.runWrite,
    runAuthentication: accountService.runAuthentication,
    runWriteAsync: accountService.runWriteAsync,
    runAuthenticationAsync: accountService.runAuthenticationAsync,
    assertAvailable: accountService.assertAvailable,
    openTeam: team => storeFor(registeredTeamDir(platformRoot, registry.listTeams(platformRoot), team.folderName).directory),
    openSessions: () => storeFor(path.join(platformRoot, '_shared')),
    switchTeam: team => switchToTeamDir(team.folderName, registeredTeamDir(platformRoot, registry.listTeams(platformRoot), team.folderName).directory),
    getActiveFolder: () => currentTeamFolder,
    deviceSecret: loadDeviceSecret(path.join(app.getPath('userData'), 'auth-device-key')),
    contextTtlMs: 15000,
  })
  ipcMain.handle('auth:login', (event, request) => authService.login(event.sender.id, request))
  ipcMain.handle('auth:signup', (event, request) => authService.signup(event.sender.id, request))
  ipcMain.handle('auth:resume', (event, token) => authService.resume(event.sender.id, token))
  ipcMain.handle('auth:current', event => authService.currentAsync(event.sender.id))
  ipcMain.handle('auth:renew', event => authService.renew(event.sender.id))
  ipcMain.handle('auth:logout', event => authService.logout(event.sender.id))
  ipcMain.handle('auth:profile', (event, request) => authService.profile(event.sender.id, request))
  let improvementsStore = null
  const improvementDirectory = createImprovementsDirectory({
    getRoot: () => platformRoot,
    listTeams: () => registry.listTeams(platformRoot),
    getCreatorEmail: () => registry.getCreatorEmail(platformRoot),
    openStore: createStore,
  })
  const improvements = createImprovementsService({
    getStore: () => {
      if (storageStartedDisconnected || !storageConnected) throw new Error('IMPROVEMENTS_UNAVAILABLE')
      const directory = path.join(platformRoot, '_shared')
      if (!improvementsStore || improvementsStore.dataDir !== directory) improvementsStore = createSharedStore(directory)
      return improvementsStore
    },
    getDirectory: improvementDirectory,
    onChanged: () => broadcast('improvements:changed'),
  })
  // Improvements, Multiplayer, Links and High-fives are shared by every team, so the person's own (home) role applies there.
  const sharedActor = async event => { const actor = await authService.currentAsync(event.sender.id); return { ...actor, role: actor.homeRole } }
  ipcMain.handle('improvements:snapshot', async event => improvements.snapshot((await sharedActor(event))))
  ipcMain.handle('improvements:command', async (event, command) => improvements.command((await sharedActor(event)), command))
  let multiplayerIndexStore = null
  let multiplayerGameStore = null
  wordChecker = createWordChecker()
  const multiplayerRoot = () => {
    if (storageStartedDisconnected || !storageConnected) throw new Error('MULTIPLAYER_UNAVAILABLE')
    return path.join(platformRoot, '_shared')
  }
  const multiplayer = createMultiplayerService({
    getIndexStore: () => {
      const directory = multiplayerRoot()
      if (!multiplayerIndexStore || multiplayerIndexStore.dataDir !== directory) multiplayerIndexStore = createSharedStore(directory)
      return multiplayerIndexStore
    },
    getGameStore: () => {
      const directory = path.join(multiplayerRoot(), 'multiplayer')
      if (!multiplayerGameStore || multiplayerGameStore.dataDir !== directory) multiplayerGameStore = createSharedStore(directory)
      return multiplayerGameStore
    },
    getDirectory: improvementDirectory,
    wordChecker,
    onChanged: () => broadcast('multiplayer:changed'),
    // The directory (every team's users) and the index barely change within these windows; see multiplayer.cjs.
    directoryTtlMs: 30000,
    indexShareMs: 300,
    // A move answers once its game file is saved; the index entry follows in the background (see multiplayer.cjs).
    deferIndexWrites: true,
  })
  multiplayerSettled = () => multiplayer.settled()
  multiplayerHooks.usersChanged = () => multiplayer.invalidateDirectory()
  multiplayerHooks.indexChangedOnDisk = () => {
    multiplayer.hasUnannouncedChange().then(changed => { if (changed) broadcast('multiplayer:changed') }, () => broadcast('multiplayer:changed'))
  }
  ipcMain.handle('multiplayer:snapshot', async event => multiplayer.snapshot((await sharedActor(event))))
  ipcMain.handle('multiplayer:game', async (event, gameId) => multiplayer.game((await sharedActor(event)), gameId))
  ipcMain.handle('multiplayer:game-stamp', async (event, gameId) => multiplayer.gameStamp((await sharedActor(event)), gameId))
  ipcMain.handle('multiplayer:preview', async (event, input) => multiplayer.preview((await sharedActor(event)), input))
  ipcMain.handle('multiplayer:command', async (event, input) => multiplayer.command((await sharedActor(event)), input))
  let highFivesStore = null
  const highFives = createHighFivesService({
    getStore: () => {
      if (storageStartedDisconnected || !storageConnected) throw new Error('HIGH_FIVES_UNAVAILABLE')
      const directory = path.join(platformRoot, '_shared')
      if (!highFivesStore || highFivesStore.dataDir !== directory) highFivesStore = createSharedStore(directory)
      return highFivesStore
    },
    getDirectory: improvementDirectory,
    onChanged: () => broadcast('highFives:changed'),
    directoryTtlMs: 30000,
  })
  multiplayerHooks.usersChanged = () => { multiplayer.invalidateDirectory(); highFives.invalidateDirectory() }
  let linksStore = null
  const links = createLinksService({
    getStore: () => {
      if (storageStartedDisconnected || !storageConnected) throw new Error('LINKS_UNAVAILABLE')
      const directory = path.join(platformRoot, '_shared')
      if (!linksStore || linksStore.dataDir !== directory) linksStore = createSharedStore(directory)
      return linksStore
    },
    getDirectory: improvementDirectory,
    openExternal: href => shell.openExternal(href),
    onChanged: () => broadcast('links:changed'),
  })
  ipcMain.handle('links:snapshot', async event => links.snapshot((await sharedActor(event))))
  ipcMain.handle('links:command', async (event, input) => links.command((await sharedActor(event)), input))
  ipcMain.handle('links:open', async (event, linkId) => links.open((await sharedActor(event)), linkId))
  // Guide feedback needs the full auth actor (home role, teams): sharedActor rewrites the role.
  let guideFeedbackStore = null
  const guideFeedbackStoreFor = () => {
    if (storageStartedDisconnected || !storageConnected) throw Object.assign(new Error('FEEDBACK_UNAVAILABLE'), { code: 'FEEDBACK_UNAVAILABLE' })
    const directory = path.join(platformRoot, '_shared')
    if (!guideFeedbackStore || guideFeedbackStore.dataDir !== directory) guideFeedbackStore = createSharedStore(directory)
    return guideFeedbackStore
  }
  // The registry's user directory for guide feedback's sweep of people erased or renamed on 1.7.0 clients. Read without
  // blocking the main thread and kept for a minute; `fresh` confirms a miss before anyone is pseudonymised.
  let knownEmailsCache = null
  const listKnownEmails = async ({ fresh = false } = {}) => {
    const root = platformRoot
    if (!fresh && knownEmailsCache && knownEmailsCache.root === root && Date.now() - knownEmailsCache.at < 60000) return knownEmailsCache.emails
    // A rename on another PC writes the new e-mail into guide-feedback before the directory. While a migration is not
    // committed the sweep is skipped; checked before the directory read, so a committed one is already in it.
    if (fresh && (!accountService || await accountService.statusAsync({ role: 'creator' }))) throw new Error('Account migration in progress')
    const directory = JSON.parse(await fsp.readFile(registry.userDirectoryPath(root), 'utf8'))
    if (!directory || typeof directory !== 'object' || Array.isArray(directory)) throw new Error('Invalid user directory')
    const emails = new Set(Object.keys(directory).map(email => email.trim().toLowerCase()).filter(Boolean))
    try {
      const creatorEmail = registry.getCreatorEmail(root)
      if (creatorEmail) emails.add(String(creatorEmail).trim().toLowerCase())
    } catch { /* the directory alone decides */ }
    knownEmailsCache = { root, at: Date.now(), emails }
    return emails
  }
  const guideFeedback = createGuideFeedbackService({
    getStore: guideFeedbackStoreFor,
    readTeamKey: (folderName, key) => storeFor(registeredTeamDir(platformRoot, registry.listTeams(platformRoot), folderName).directory).getAsync(key, { skipCache: true }),
    readSharedKey: key => guideFeedbackStoreFor().getAsync(key, { skipCache: true }),
    listTeams: () => registry.listTeams(platformRoot),
    listKnownEmails,
    onChanged: () => broadcast('guide-feedback:changed'),
  })
  ipcMain.handle('guide-feedback:snapshot', async event => guideFeedback.snapshot(await authService.currentAsync(event.sender.id)))
  ipcMain.handle('guide-feedback:command', async (event, input) => guideFeedback.command(await authService.currentAsync(event.sender.id), input))
  // Warehouse Management (Optælling) for TCD and TRR: the open hub is the team, data in "<team>\lagerstyring".
  const warehouseTeamDir = team => registeredWarehouseTeamDir(platformRoot, registry.listTeams(platformRoot), team).directory
  warehouse = registerWarehouse({
    ipcMain,
    arrivals: ipcArrivals,
    preparedFiles,
    currentActor: event => authService.currentAsync(event.sender.id),
    // Read on every warehouse call: only read, never a folder made (no mkdirSync on M: on the main thread).
    teamUsers: createTeamUsersReader({ openStore: createSharedStore, teamDir: warehouseTeamDir, publicUsers }),
    teamDir: warehouseTeamDir,
    // Started on the local fallback folder, M: is away for the whole run: Placeringer's queue waits for the next start.
    storageConnected: () => !storageStartedDisconnected && storageConnected,
    platformRoot: () => platformRoot,
    userDataDir: app.getPath('userData'),
    electron: { clipboard, dialog, shell, BrowserWindow },
    broadcast,
    isPackaged: app.isPackaged,
    configDirs: [process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(app.getPath('exe')), path.join(__dirname, '..')],
    scriptsDir: path.join(__dirname, 'warehouse'),
  })
  ipcMain.handle('highFives:snapshot', async event => highFives.snapshot((await sharedActor(event))))
  ipcMain.handle('highFives:command', async (event, input) => highFives.command((await sharedActor(event)), input))
  // Nisselegen: the judge needs the active hub (not the home role), so it uses the full actor.
  let nisseStore = null
  const nisseDir = () => {
    if (storageStartedDisconnected || !storageConnected) throw Object.assign(new Error('NISSE_UNAVAILABLE'), { code: 'NISSE_UNAVAILABLE' })
    return path.join(platformRoot, '_shared')
  }
  const nisse = createNisseService({
    getStore: () => {
      const directory = nisseDir()
      if (!nisseStore || nisseStore.dataDir !== directory) nisseStore = createSharedStore(directory)
      return nisseStore
    },
    getDirectory: improvementDirectory,
    listTeams: () => registry.listTeams(platformRoot),
    driveNow: createDriveClock({ fsp, file: () => path.join(nisseDir(), '.nisse-clock') }),
    onChanged: () => broadcast('nisse:changed'),
  })
  ipcMain.handle('nisse:today', async (event, preview) => nisse.today(await authService.currentAsync(event.sender.id), preview))
  ipcMain.handle('nisse:claim', async (event, input) => nisse.claim(await authService.currentAsync(event.sender.id), input))
  ipcMain.handle('nisse:finds', async event => nisse.finds(await authService.currentAsync(event.sender.id)))
  ipcMain.handle('multiplayer:warm-words', async (event, language) => {
    await authService.currentAsync(event.sender.id)
    await wordChecker.warm(language)
  })
  const desktopNotifications = createDesktopNotificationHandlers(createDesktopNotifier({
    Notification,
    getWindow: () => mainWindow,
    userDataDir: app.getPath('userData'),
  }))
  ipcMain.handle('notifications:desktop', async (event, request) => desktopNotifications.notify(await authService.currentAsync(event.sender.id), request))
  ipcMain.handle('notifications:desktop-enabled', async (event, value) => { await authService.currentAsync(event.sender.id); return desktopNotifications.enabled(value) })
  ipcMain.handle('accounts:status', async event => accountService.statusAsync(await authService.currentAsync(event.sender.id)))
  for (const action of ['resume', 'rollback']) ipcMain.handle(`accounts:${action}`, async (event, id) => {
    const result = accountService[action](await authService.currentAsync(event.sender.id), id)
    accountDataChanged()
    return result
  })
  // Personal settings and to-dos follow the person: in another team's hub they stay in the home team.
  // Away from home they are read fresh from the share and written through to the home team's local
  // mirror too; otherwise a cached or mirrored copy brings dismissed notifications back after a switch.
  const homeStores = new Map()
  const awayFromHome = (network, mirror) => {
    const syncMirror = async key => {
      try {
        const value = await network.getAsync(key, { skipCache: true })
        if (value === undefined) await mirror.deleteAsync(key); else await mirror.setAsync(key, value)
      } catch (error) { console.warn('TCD Hub: kunne ikke opdatere hjem-teamets spejl:', error?.message || error) }
    }
    return {
      getAsync: key => network.getAsync(key, { skipCache: true }),
      setAsync: async (key, value) => { const result = await network.setAsync(key, value); await syncMirror(key); return result },
      updateAsync: async (key, operation) => { const result = await network.updateAsync(key, operation); await syncMirror(key); return result },
      deleteAsync: async key => { const result = await network.deleteAsync(key); await syncMirror(key); return result },
    }
  }
  const personalStore = async event => {
    const home = (await authService.currentAsync(event.sender.id)).home
    if (home.folderName === currentTeamFolder) return store
    const directory = registeredTeamDir(platformRoot, registry.listTeams(platformRoot), home.folderName).directory
    if (!homeStores.has(directory)) homeStores.set(directory, awayFromHome(createSharedStore(directory), createStore(localCacheDir(home.folderName))))
    return homeStores.get(directory)
  }
  const kvTarget = async (key, event) => ['app-language-guest', 'user-theme-guest'].includes(key) ? guestStore : SHARED_KV_KEYS.has(key) ? sharedStore : PERSONAL_KEY.test(key) && event ? personalStore(event) : store

  // 'users' laeses fra usersStore()s cache (invalideret af watcheren) — foer laa
  // der skipCache paa, dvs. en fuld SMB-rundtur ved HVER laesning af brugerlisten.
  const readKv = (key, event) => key === 'users' ? usersStore().getAsync(key).then(publicUsers)
    : isPrivateKey(key) ? kvTarget(key).then(target => target.getAsync(key)).then(async value => readView(key, value, await authService.currentAsync(event.sender.id)))
    : kvTarget(key, event).then(target => target.getAsync(key))
  // A private list is written through the signed-in person's view; a race with another client is retried on fresh data.
  async function writePrivate(key, operation, actor) {
    for (let attempt = 0; ; attempt++) {
      const target = await kvTarget(key)
      const stored = await target.getAsync(key, { skipCache: true })
      const planned = planWrite(key, operation, stored, actor)
      if (!planned.op) return readView(key, stored, actor)
      try {
        return readView(key, await target.updateAsync(key, planned), actor)
      } catch (error) {
        const translated = planned.op === 'compareAndSet' || planned.op === 'replaceItem'
        if (!translated || attempt >= 2 || !String(error?.message).startsWith('KV_CONFLICT')) throw error
      }
    }
  }
  ipcMain.handle('kv:get', (event, key) => readKv(key, event))
  ipcMain.handle('kv:get-many', (event, keys) => Promise.all(keys.map(key => readKv(key, event))))
  ipcMain.handle('kv:set', async (event, key, value) => {
    if (!isPrivateKey(key)) return (await kvTarget(key, event)).setAsync(key, value)
    await writePrivate(key, { op: 'set', value }, await authService.currentAsync(event.sender.id))
    broadcast('kv:changed', [key])
  })
  ipcMain.handle('kv:delete', async (event, key) => {
    if (isPrivateKey(key)) throw Object.assign(new Error('AUTH_FORBIDDEN'), { code: 'AUTH_FORBIDDEN' })
    return (await kvTarget(key, event)).deleteAsync(key)
  })
  ipcMain.handle('kv:keys', async () => (await store.keysAsync()).filter(key => !key.startsWith('__') && !key.startsWith('account-') && key !== 'active-sessions' && key !== 'improvement-cases' && key !== 'multiplayer-index' && key !== 'high-fives' && key !== 'link-library' && key !== GUIDE_FEEDBACK_KEY))
  ipcMain.handle('backup:export', () => exportBackup(createStore(store.dataDir)))
  // Atomar array-opdatering under fil-lås; broadcast med det samme så dette
  // vindues useKV-abonnenter opdaterer uden at vente på 2s-polleren.
  ipcMain.handle('kv:update', async (_event, key, operation) => {
    const emailRename = key === 'users' && operation?.op === 'renameField' && operation.field !== operation.newField
    if (emailRename && path.resolve(store.dataDir) !== path.resolve(registeredTeamDir(platformRoot, registry.listTeams(platformRoot), currentTeamFolder).directory)) throw new Error('ACCOUNT_STORAGE_SCOPE_MISMATCH')
    const deletedName = key === 'users' && operation?.op === 'deleteField' ? (await usersStore().getAsync('users', { skipCache: true }))?.[operation.field]?.fullName : undefined
    const result = emailRename ? accountService.rename(await authService.currentAsync(_event.sender.id), currentTeamFolder, operation) : key === 'users' ? await updateUsersAsync(usersStore(), operation, await authService.currentAsync(_event.sender.id), registry.getCreatorEmail(platformRoot)) : isPrivateKey(key) ? await writePrivate(key, operation, await authService.currentAsync(_event.sender.id)) : await (await kvTarget(key, _event)).updateAsync(key, operation)
    if (emailRename) accountDataChanged()
    // A deleted account takes its personal data with it (GDPR art. 17); updateUsers has already checked the role.
    if (key === 'users' && operation?.op === 'deleteField') {
      // In the background: a dozen round trips to the share must not hold up the manager's screen.
      void eraseDeletedAccount(store, operation.field, deletedName)
    }
    broadcast('kv:changed', [key])
    return result
  })
  async function eraseDeletedAccount(teamStore, email, fullName) {
    try {
      const erased = await eraseUserData(teamStore, email)
      console.log(`TCD Hub: data for slettet bruger fjernet (${erased.records} poster, ${erased.keys} nøgler)`)
      broadcast('kv:changed', ['shift-assignments', 'shift-patterns', 'vacation-entries', 'sick-leave-entries', 'home-office-exceptions', 'home-office-patterns', 'user-settings', 'employee-birthdays', 'emails', 'email-folders', 'notebook-notes'])
      if (storageStartedDisconnected || !storageConnected) return
      // Someone who still has an account in another team keeps their games, high-fives and cases.
      const wanted = String(email || '').trim().toLowerCase()
      for (const team of registry.listTeams(platformRoot)) {
        const users = await createStore(path.join(platformRoot, team.folderName)).getAsync('users', { skipCache: true })
        if (Object.entries(users || {}).some(([field, user]) => [field, user?.email].some(value => String(value || '').trim().toLowerCase() === wanted))) return
      }
      const sharedDir = path.join(platformRoot, '_shared')
      const shared = await eraseSharedUserData({ shared: createSharedStore(sharedDir), games: createSharedStore(path.join(sharedDir, 'multiplayer')) }, email, fullName)
      await registry.forgetUserAsync(platformRoot, wanted)
      console.log(`TCD Hub: fælles data for slettet bruger anonymiseret (${shared.games} spil)`)
      multiplayerHooks.usersChanged?.()
      for (const channel of ['multiplayer:changed', 'improvements:changed', 'highFives:changed', 'links:changed', 'guide-feedback:changed']) broadcast(channel)
    } catch (error) {
      console.warn('TCD Hub: kunne ikke fjerne data for slettet bruger:', error?.message || error)
    }
  }
  ipcMain.handle('kv:data-dir', () => store.dataDir)
  ipcMain.handle('kv:storage-info', () => ({ dataDir: store.dataDir, source: dataDirSource }))
  ipcMain.handle('kv:connection-status', () => getStorageConnectionStatus())
  ipcMain.handle('app:set-spellcheck-language', (event, language) => { uiLanguage = String(language); return applySpellcheckLanguage(event.sender.session, String(language)) })
  ipcMain.handle('kv:retry-sync', () => store.retrySyncNow())
  ipcMain.handle('kv:choose-data-dir', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: 'Vælg mappe til appens data',
      buttonLabel: 'Brug denne mappe',
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: store.dataDir,
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return switchDataDir(result.filePaths[0])
  })

  // --- Centralt team-/bruger-register (Supply Chain Hub multitenancy, Fase 1) ---
  ipcMain.handle('registry:lookup-team', (_event, email) => registry.lookupTeamForEmail(platformRoot, email))
  ipcMain.handle('registry:list-teams', () => registry.listTeams(platformRoot))
  ipcMain.handle('registry:assign-user', (_event, email, teamId) => registry.assignUserToTeamAsync(platformRoot, email, teamId).then(() => undefined))
  ipcMain.handle('registry:switch-to-team', (_event, folderName) => {
    const newDir = registeredTeamDir(platformRoot, registry.listTeams(platformRoot), folderName).directory
    return switchToTeamDir(folderName, newDir)
  })
  ipcMain.handle('registry:get-creator-email', () => registry.getCreatorEmail(platformRoot))
  // Hubert koerer ogsaa i pakkede releases. Den lokale model ligger maskine-globalt i
  // %LOCALAPPDATA%\SupplyChainHub\ai; mangler den, falder guide-svar paent tilbage til uddrag.
  {
    localAI = createLocalAI({ defaultModelId: '4b', sharedAssetDir: path.join(platformRoot, 'ai-model') })
    assistantBackend = createAssistantWorkerClient({ getState: () => ({
      platformRoot, currentFolder: currentTeamFolder, activeDir: store.dataDir,
      localDir: localCacheDir(currentTeamFolder),
      diagnostics: { version: app.getVersion(), connected: storageConnected, dataDir: store.dataDir },
    }) })
    const shrinkImage = dataUrl => {
      // Ikke en indholdsgraense - billedet skaleres alligevel til 1024 px nedenfor.
      // Kun et vaern mod at nativeImage skal tygge paa noget absurd stort.
      if (typeof dataUrl !== 'string' || dataUrl.length > 64 * 1024 ** 2 || !/^data:image\/(png|jpeg|webp|gif|bmp);base64,[a-zA-Z0-9+/=]+$/.test(dataUrl)) throw new Error('Ugyldigt eller for stort billede')
      const image = nativeImage.createFromDataURL(dataUrl)
      if (image.isEmpty()) throw new Error('Billedet kunne ikke læses')
      const size = image.getSize()
      const scale = Math.min(1, 1024 / Math.max(size.width, size.height))
      return image.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }).toDataURL()
    }
    ipcMain.handle('assistant:status', async (_event, request) => {
      await assistantBackend.session().authorize(request?.token)
      return localAI.status()
    })
    // Kopierer den delte model (M:) lokalt EN gang; fremgang sendes til renderer.
    ipcMain.handle('assistant:provision', async (_event, request) => {
      await assistantBackend.session().authorize(request?.token)
      await localAI.provision(progress => broadcast('assistant:provision-progress', progress))
      return localAI.status()
    })
    ipcMain.handle('assistant:stop', (_event, options) => { localAI.stop(); if (options?.clearCache) assistantBackend.stop(); else assistantBackend.cancel() })
    ipcMain.handle('assistant:prepare', async (_event, request) => {
      const session = assistantBackend.session()
      const result = await session.prepare(request)
      await session.authorize(request?.token)
      return result
    })
    ipcMain.handle('assistant:guide', async (_event, request) => (await assistantBackend.session().getGuide(request.token, request.teamId, request.guideId, request.library || 'guides')).guide)
    ipcMain.handle('assistant:image', (_event, request) => assistantBackend.session().getImage(request.token, request.teamId, request.guideId, request.imageId, request.library || 'guides'))
    ipcMain.handle('assistant:record', (_event, request) => assistantBackend.session().getRecord(request))
    // Every answer leaves through publicAnswer: no colleague e-mail in the sources the renderer gets.
    ipcMain.handle('assistant:ask', async (event, request) => publicAnswer(await askAssistant(request, event), (await authService.currentAsync(event.sender.id)).email))
    const askAssistant = async (request, event) => {
      const assistant = assistantBackend.session()
      const principal = await assistant.authorize(request?.token)
      const scope = fingerprint(principal)
      // Generel tilstand: brugeren har bevidst slaaet hub-data fra for at stille
      // et almindeligt spoergsmaal. Der hentes INGEN evidens, og der sendes
      // intet fra hubben til modellen - kun spoergsmaalet selv. Svaret markeres
      // tydeligt i UI'et, saa det aldrig forveksles med et databaseret svar.
      if (request?.general === true) {
        const question = typeof request.question === 'string' ? request.question.trim() : ''
        if (!question || question.length > 1000) throw new Error('Spørgsmålet skal være mellem 1 og 1000 tegn')
        const generalLanguage = detectQuestionLanguage(question) || (['da', 'en', 'fi', 'sv'].includes(request.language) ? request.language : 'da')
        const attached = request.image ? shrinkImage(request.image) : null
        let generated
        try {
          generated = await localAI.complete([
            { role: 'system', content: buildGeneralSystemPrompt(generalLanguage) },
            { role: 'user', content: attached ? [{ type: 'text', text: question }, { type: 'image_url', image_url: { url: attached } }] : question },
          ], { maxTokens: 1024, temperature: 0.6 })
        } catch (error) {
          // Generel tilstand har ingen dataopslag at falde tilbage paa, saa
          // modellens standardbesked ("Dataopslag kan stadig bruges") ville
          // vaere direkte misvisende her. Sig hvad brugeren reelt kan goere.
          const hint = { da: 'Hubert kan ikke svare på generelle spørgsmål lige nu, fordi AI-modellen ikke kan starte. Skift til Hub-tilstand for at slå op i hubbens data.', en: 'Hubert cannot answer general questions right now because the AI model cannot start. Switch to Hub mode to look things up in the hub data.', fi: 'Hubert ei voi vastata yleisiin kysymyksiin juuri nyt, koska tekoälymallia ei voi käynnistää. Vaihda Hub-tilaan hakeaksesi tietoja hubista.', sv: 'Hubert kan inte svara på allmänna frågor just nu eftersom AI-modellen inte kan starta. Växla till Hub-läget för att slå upp i hubbens data.' }
          return { mode: 'general', text: hint[generalLanguage] || hint.da, sources: [], warning: error.message }
        }
        if (fingerprint(await assistant.authorize(request.token)) !== scope) throw new Error('Hubben blev skiftet under svaret. Stil spørgsmålet igen.')
        return { mode: 'general', text: generated.text, sources: [], metrics: generated.metrics, usedImage: !!attached }
      }
      // Optælling's live figures (TCD/TRR) are read here, through the warehouse services as the signed-in Hub person; read only.
      if (warehouse?.assistant && !request?.image && request?.page === undefined && typeof request?.question === 'string' && request.question.length <= 1000) {
        const stockLanguage = detectQuestionLanguage(request.question) || (['da', 'en', 'fi', 'sv'].includes(request.language) ? request.language : 'da')
        const stock = await warehouse.assistant.answer({ event, question: request.question, language: stockLanguage })
        if (stock) return stock
      }
      // Optælling's own role (status manager, admin) decides which of Arbejdsværktøjer's guide tasks Hubert shows; set here
      // only, so the window can never claim one. A manager or creator already sees them all, so nothing is looked up.
      const needsCountRole = principal.role !== 'manager' && principal.role !== 'creator' && warehouse?.assistant?.countRole
      const countRole = needsCountRole ? await warehouse.assistant.countRole(event) : null
      const evidence = await resolveAssistantAnswer(assistant, localAI, { ...request, countRole: countRole || undefined })
      const resolvedRequest = { ...request, question: evidence.contextQuestion || request.question }
      const answer = conciseGuideFact(evidence, resolvedRequest) || evidence
      // Best-effort log af spoergsmaal uden daekning til senere at forbedre
      // Hubert - maa ALDRIG braekke selve svaret til brugeren. Ligger foer
      // tilstands-tjekket, saa ogsaa app-guide-svar uden emnetraef taelles med.
      const unansweredEntry = buildUnansweredLogEntry(resolvedRequest, answer)
      if (unansweredEntry) store.updateAsync('hubert-unanswered-questions', { op: 'append', items: [{ id: crypto.randomUUID(), ...unansweredEntry }] }).catch(() => {})
      if (answer.mode === 'data' || answer.mode === 'unsupported' || answer.mode === 'action-proposal') {
        if (fingerprint(await assistant.revalidateSources(request, answer)) !== scope) throw new Error('Hubben eller adgangen blev ændret under opslaget')
        return answer
      }
      // Insufficient evidence never becomes an AI-generated invented answer.
      if (!answer.sources.length && !request.image) return answer
      // Answer in the question's language when it clearly differs from the app language.
      const appLanguage = ['da', 'en', 'fi', 'sv'].includes(request.language) ? request.language : 'da'
      const language = detectQuestionLanguage(resolvedRequest.question) || appLanguage
      let image = request.image ? shrinkImage(request.image) : null
      let imageSource = request.image ? 'The attached image was provided by the user; it is not a guide citation.' : ''
      if (!image && request.includeImages) {
        const source = answer.sources.find(source => source.imageIds?.length)
        if (source) {
          image = shrinkImage(await assistant.getImage(request.token, source.teamId, source.guideId, source.imageIds[0], source.library || 'guides'))
          imageSource = `The attached image belongs to source [${answer.sources.indexOf(source) + 1}], ${source.title}, step ${source.reference}.`
        }
      }
      const prompt = buildEvidencePrompt({ question: resolvedRequest.question, imageSource, evidence: answer.text })
      try {
        // Guide procedures need room for every step; ordinary answers stay short.
        const result = await localAI.complete([
          { role: 'system', content: buildHubertSystemPrompt(language) },
          { role: 'user', content: image ? [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: image } }] : prompt },
        ], answer.mode === 'retrieval' ? { maxTokens: 700 } : undefined)
        if (fingerprint(await assistant.authorize(request.token)) !== scope) throw new Error('Hubben blev skiftet under svaret. Stil spørgsmålet igen.')
        await assistant.revalidateSources(request, answer)
        return { ...answer, text: result.text, mode: 'ai', metrics: result.metrics, usedImage: !!image }
      } catch (error) {
        // Revalidate even the fallback: never return old-team data after logout/switch.
        if (fingerprint(await assistant.authorize(request.token)) !== scope) throw new Error('Hubben blev skiftet under svaret')
        await assistant.revalidateSources(request, answer)
        return { ...conciseGuideFallback(answer, resolvedRequest), warning: error.message }
      }
    }
  }
  ipcMain.handle('registry:set-creator-email', (_event, email) => registry.setCreatorEmailAsync(platformRoot, email))
  ipcMain.handle('registry:create-team', (_event, team) => registry.createTeamAsync(platformRoot, team))
  const requireCreator = event => authService.requireRoleAsync(event.sender.id, 'creator')
  ipcMain.handle('registry:list-team-administration', async (_event, requesterEmail) => {
    await requireCreator(_event)
    const creatorEmail = registry.getCreatorEmail(platformRoot)
    // In parallel and async: a synchronous read per team froze the app for the whole list.
    return Promise.all(registry.listTeams(platformRoot).map(async (team) => {
      const users = (await storeFor(path.join(platformRoot, team.folderName)).getAsync('users')) || {}
      const managers = Object.entries(users)
        .map(([storedEmail, user]) => ({
          email: String(user?.email || storedEmail).trim().toLowerCase(),
          fullName: String(user?.fullName || user?.email || storedEmail).trim(),
          role: String(user?.role || ''),
          isManager: user?.isManager === true,
        }))
        .filter((user) => user.email && user.email !== creatorEmail)
        .filter((user) => user.role === 'manager' || user.role === 'admin' || (!user.role && user.isManager))
        .map(({ email, fullName }) => ({ email, fullName }))
        .sort((a, b) => a.fullName.localeCompare(b.fullName))
      return { ...team, managers }
    }))
  })
  ipcMain.handle('registry:update-team', async (_event, requesterEmail, teamId, input) => {
    await requireCreator(_event)
    return registry.updateTeamAsync(platformRoot, teamId, input)
  })
  ipcMain.handle('registry:list-user-options', async (_event, requesterEmail) => {
    await requireCreator(_event)
    const byEmail = new Map()
    const teams = registry.listTeams(platformRoot)
    const usersByTeam = await Promise.all(teams.map(async team => (await storeFor(path.join(platformRoot, team.folderName)).getAsync('users')) || {}))
    teams.forEach((team, index) => {
      const users = usersByTeam[index]
      for (const user of Object.values(users)) {
        const email = String(user?.email || '').trim().toLowerCase()
        if (!email) continue
        const existing = byEmail.get(email)
        byEmail.set(email, {
          email,
          fullName: user.fullName || existing?.fullName || email,
          primaryTeamId: team.teamId,
        })
      }
    })
    return Array.from(byEmail.values()).sort((a, b) => a.fullName.localeCompare(b.fullName))
  })
  const teamReader = createTeamReader({ getRoot: () => platformRoot, listTeams: () => registry.listTeams(platformRoot), openStore: storeFor })
  const teamUsers = team => storeFor(registeredTeamDir(platformRoot, registry.listTeams(platformRoot), team.folderName).directory).getAsync('users')
  const nameOf = (users, email) => Object.values(users || {}).find(user => String(user?.email || '').trim().toLowerCase() === email)?.fullName || email
  ipcMain.handle('registry:list-manager-access', async (event) => {
    await requireCreator(event)
    const teams = registry.listTeams(platformRoot)
    return Promise.all(registry.listManagerAccess(platformRoot).map(async entry => {
      const home = registry.lookupTeamForEmail(platformRoot, entry.email)
      return { ...entry, fullName: home ? nameOf(await teamUsers(home), entry.email) : entry.email, homeTeamId: home?.teamId || null, teamIds: entry.teamIds.filter(teamId => teams.some(team => team.teamId === teamId)) }
    }))
  })
  ipcMain.handle('registry:set-manager-access', async (event, email, teamIds) => {
    await requireCreator(event)
    const result = await registry.setManagerAccessAsync(platformRoot, email, teamIds)
    authService.invalidateAll()
    broadcast('registry:hubs-changed')
    return result
  })
  // The hubs the signed-in person may open, with what is waiting for them as manager in each.
  // Counted like the bell: vacation requests seen or dismissed and access requests dismissed by this person are not waiting.
  ipcMain.handle('registry:list-my-hubs', async (event) => {
    const actor = await authService.currentAsync(event.sender.id)
    const teams = registry.listTeams(platformRoot)
    const teamStore = team => storeFor(registeredTeamDir(platformRoot, teams, team.folderName).directory)
    const [homeUsers, dismissed] = await Promise.all([teamUsers(actor.home), teamStore(actor.home).getAsync(`hub-notifications-dismissed-${actor.email}`, { skipCache: true })])
    const homeUser = Object.values(homeUsers || {}).find(user => String(user?.email || '').trim().toLowerCase() === actor.email)
    const homeManager = actor.homeRole === 'creator' || ['manager', 'admin'].includes(homeUser?.role) || (!homeUser?.role && homeUser?.isManager === true)
    const dismissedIds = new Set(Array.isArray(dismissed) ? dismissed : [])
    return Promise.all(actor.teams.map(async team => {
      const home = team.teamId === actor.home.teamId
      const manager = !home || homeManager
      let pending = 0
      if (manager) {
        const store = teamStore(team)
        const [users, vacations, seen, guideRequests, knowledgeRequests] = await Promise.all([teamUsers(team), store.getAsync('vacation-entries'), store.getAsync(`seen-vacation-requests-${actor.email}`), store.getAsync(LIBRARIES.guides.requests), store.getAsync(LIBRARIES.knowledge.requests)])
        const seenIds = new Set(Array.isArray(seen) ? seen : [])
        const waitingVacations = Array.isArray(vacations) ? vacations.filter(entry => entry?.status === 'pending' && !seenIds.has(entry.id) && !dismissedIds.has(`vacation-${entry.id}`)).length : 0
        const waitingAccess = countWaitingAccessRequests(guideRequests, dismissedIds, 'guides') + countWaitingAccessRequests(knowledgeRequests, dismissedIds, 'knowledge')
        pending = Object.values(users || {}).filter(user => user?.status === 'pending').length + waitingVacations + waitingAccess
      }
      return { ...team, home, manager, pending, active: team.folderName === currentTeamFolder }
    }))
  })
  // Managers from other teams, shown read-only to the open team's own managers.
  ipcMain.handle('registry:list-extra-managers', async (event) => {
    const actor = await authService.requireRoleAsync(event.sender.id, 'manager')
    const team = actor.activeTeam
    if (!team) return []
    const entries = registry.listManagerAccess(platformRoot).filter(entry => entry.teamIds.includes(team.teamId))
    return Promise.all(entries.map(async entry => {
      const home = registry.lookupTeamForEmail(platformRoot, entry.email)
      return { email: entry.email, fullName: home ? nameOf(await teamUsers(home), entry.email) : entry.email, homeTeam: home ? { teamId: home.teamId, name: home.name, abbreviation: home.abbreviation } : null }
    }))
  })
  ipcMain.handle('registry:get-current-team', () => {
    if (!currentTeamFolder) return null
    return registry.listTeams(platformRoot).find((team) => team.folderName === currentTeamFolder) || null
  })
  // Tværgående READ-ONLY opslag i et ANDET teams data uden at skifte den aktive store
  // (Team Oversigt, Guide Bibliotek-team-vælger m.fl., se Fase 8). Opretter en midlertidig
  // store-instans for mål-teamets mappe — rører ALDRIG `store`/`currentTeamFolder`.
  ipcMain.handle('registry:read-team-key', async (event, folderName, key) => teamReader.readTeam(await authService.currentAsync(event.sender.id), folderName, key))
  ipcMain.handle('registry:read-team-keys', async (event, folderName, keys) => teamReader.readTeamMany(await authService.currentAsync(event.sender.id), folderName, keys))
  ipcMain.handle('registry:read-teams-keys', async (event, requests) => teamReader.readTeamsMany(await authService.currentAsync(event.sender.id), requests))
  ipcMain.handle('registry:read-shared-guide-file', async (event, kind, guideId, key) => teamReader.readSharedFile(await authService.currentAsync(event.sender.id), kind, guideId, key))
  // Tværgående SKRIVNING, men snævert afgrænset til ét formål: en bruger i team A
  // anmoder om adgang til en guide ejet af team B. Gemmes i team B's EGEN
  // 'guide-access-requests', så B's manager ser den som en helt normal del af deres
  // eget team — ingen generel "skriv hvad som helst til et andet team"-mekanisme.
  ipcMain.handle('registry:submit-guide-access-request', async (event, folderName, request) => teamReader.submitRequest(await authService.currentAsync(event.sender.id), folderName, request))
  ipcMain.handle('registry:submit-knowledge-access-request', async (event, folderName, request) => teamReader.submitRequest(await authService.currentAsync(event.sender.id), folderName, request, 'knowledge'))

  ipcMain.handle('guides:choose-export-dir', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: 'Vælg rodmappe til guidebiblioteket',
      buttonLabel: 'Brug denne mappe',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths[0]
  })

  ipcMain.handle('guides:open-in-word', async (event, payload) => {
    await authService.currentAsync(event.sender.id)
    return openWordGuide({ dialog, shell, fs, window: BrowserWindow.fromWebContents(event.sender) }, payload)
  })
  ipcMain.handle('guides:render-pdf', async (event, payload) => {
    await authService.currentAsync(event.sender.id)
    return renderWordGuide(payload)
  })

  // --- Neural oversættelse (Bergamot) -------------------------------------
  // Worker/WASM ligger i dist/translation (inde i app.asar); modellerne ligger
  // i den delte datamappe, så én download tjener alle klienter.

  // Renderer kører under file:// hvor fetch() er blokeret — filerne læses derfor her.
  ipcMain.handle('translation:worker-assets', () => {
    const assetDir = path.join(__dirname, '..', 'dist', 'translation')
    try {
      return {
        workerJs: fs.readFileSync(path.join(assetDir, 'translator-worker.js'), 'utf8'),
        glueJs: fs.readFileSync(path.join(assetDir, 'bergamot-translator-worker.js'), 'utf8'),
        wasm: fs.readFileSync(path.join(assetDir, 'bergamot-translator-worker.wasm')).buffer,
      }
    } catch (err) {
      throw new Error(`Oversættelsesfiler mangler i "${assetDir}" (${err.code || err.message}) — bygget uden dist/translation?`)
    }
  })

  // Registry: scanner platformrodens fælles translation-models/ for sprogpar-mapper (fx 'daen', 'enda').
  // Delt af ALLE teams (samme sprogmodeller uanset team) — IKKE inde i et enkelt teams datamappe.
  ipcMain.handle('translation:registry', () => {
    const modelsDir = path.join(platformRoot, 'translation-models')
    if (!fs.existsSync(modelsDir)) return []
    return fs.readdirSync(modelsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^[a-z]{4}$/.test(entry.name))
      .map((entry) => ({ from: entry.name.slice(0, 2), to: entry.name.slice(2, 4) }))
  })

  // Modelfiler for ét sprogpar: model*.bin, lex*.bin (shortlist), vocab*.spm.
  ipcMain.handle('translation:model-files', (_event, pair) => {
    if (!/^[a-z]{4}$/.test(String(pair))) throw new Error(`Ugyldigt sprogpar: ${pair}`)
    const dir = path.join(platformRoot, 'translation-models', pair)
    const names = fs.readdirSync(dir)
    const find = (pattern) => {
      const name = names.find((n) => pattern.test(n))
      if (!name) throw new Error(`Manglende modelfil (${pattern}) i ${dir}`)
      return fs.readFileSync(path.join(dir, name)).buffer
    }
    const modelName = names.find((n) => /^model.*\.bin$/.test(n)) || ''
    return {
      model: find(/^model.*\.bin$/),
      shortlist: find(/^lex.*\.bin$/),
      vocabs: names.filter((n) => /\.spm$/.test(n)).sort().map((n) => fs.readFileSync(path.join(dir, n)).buffer),
      // intgemm8-modeller (uden alphas) kræver denne gemm-præcision.
      gemmPrecision: /intgemm8\.bin$/.test(modelName) ? 'int8shiftAll' : undefined,
    }
  })

  // Åbner en fil/mappe-sti (UNC eller drevbogstav) i OS'ets standardprogram/Stifinder — brugt
  // til at gøre stier i guide-tekst klikbare (se src/lib/linkify.tsx). shell.openExternal()
  // virker kun for rigtige URL-schemes (http/mailto/...), IKKE for bare Windows-stier, som
  // derfor har brug for denne egen IPC frem for en almindelig <a href>.
  ipcMain.handle('shell:open-path', async (_event, targetPath) => {
    const errorMessage = await shell.openPath(String(targetPath || ''))
    if (errorMessage) throw new Error(errorMessage)
  })

  // Skriver en genereret DOCX til <rod>/<kategori>/<filnavn> og opretter kategorimappen.
  ipcMain.handle('guides:export-docx', async (_event, payload) => {
    const sanitize = (value) => String(value || '').replace(/[\\/:*?"<>|]/g, '-').replace(/^\.+|\.+$/g, '').trim()
    const root = String(payload?.root || '')
    if (!root || !fs.existsSync(root)) {
      throw new Error(`Eksport-mappen findes ikke: ${root}`)
    }
    const category = sanitize(payload?.category) || 'Ukategoriseret'
    const fileName = sanitize(payload?.fileName) || 'guide.docx'
    const targetDir = path.join(root, category)
    if (!path.resolve(targetDir).startsWith(path.resolve(root))) {
      throw new Error('Ugyldig kategoristi')
    }
    fs.mkdirSync(targetDir, { recursive: true })
    const filePath = path.join(targetDir, fileName)
    await fs.promises.writeFile(filePath, Buffer.from(payload.data))
    return filePath
  })

  ipcMain.handle('updates:status', () => {
    const manifest = updater.readManifest(platformRoot)
    return {
      currentVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      manifest,
      updateAvailable: !!manifest && updater.isNewerVersion(manifest.version, app.getVersion()),
    }
  })

  ipcMain.handle('updates:check', () => checkForUpdates())

  ipcMain.handle('updates:select-zip', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const result = await dialog.showOpenDialog(win, {
      title: 'Vælg app-pakke (.zip) der skal publiceres',
      buttonLabel: 'Vælg denne pakke',
      properties: ['openFile'],
      filters: [{ name: 'App-pakke (zip)', extensions: ['zip'] }],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const zipPath = result.filePaths[0]
    const stat = fs.statSync(zipPath)
    return {
      path: zipPath,
      fileName: path.basename(zipPath),
      size: stat.size,
      version: updater.versionFromFilename(zipPath),
    }
  })

  ipcMain.handle('updates:publish', async (_event, payload) => {
    const version = String(payload.version)
    const setAsLatest = payload.setAsLatest !== false
    // Disse to spærrer er kun relevante når versionen skal blive den nye
    // "seneste" for ALLE klienter - en ren biblioteks-tilføjelse (setAsLatest:
    // false) må gerne være en ældre version end det, manageren selv kører.
    if (setAsLatest) {
      // Tillader at publicere den samme version som denne app selv kører — andre
      // klienter kan sagtens være bagud (fx stadig på 1.4.0), selvom manageren
      // allerede er opdateret. Kun reelle nedgraderinger blokeres.
      if (updater.isNewerVersion(app.getVersion(), version)) {
        throw new Error(`Version ${version} er ældre end denne app (${app.getVersion()})`)
      }
      const existingManifest = updater.readManifest(platformRoot)
      if (existingManifest && updater.isNewerVersion(existingManifest.version, version)) {
        throw new Error(`Version ${version} er ældre end den seneste publicerede version (${existingManifest.version})`)
      }
    }
    const manifest = await updater.publishUpdate(platformRoot, {
      zipPath: String(payload.zipPath),
      version,
      notes: String(payload.notes || ''),
      publishedBy: (await authService.currentAsync(_event.sender.id)).email,
      skipDelta: !!payload.skipDelta,
      setAsLatest,
      onProgress: (progress) => broadcast('updates:publish-progress', progress),
    })
    if (setAsLatest) checkForUpdates()
    return manifest
  })

  ipcMain.handle('updates:history', () => {
    const current = updater.readManifest(platformRoot)
    const history = updater.readHistory(platformRoot)
    if (current && !history.some((entry) => entry.version === current.version)) {
      return [current, ...history]
    }
    return history
  })

  ipcMain.handle('updates:install', async (_event, payload) => {
    if (!app.isPackaged) {
      throw new Error('Opdatering kan kun installeres fra den byggede app (ikke i udviklingstilstand)')
    }
    if (updateInProgress) return
    const requestedVersion = payload && payload.version ? String(payload.version) : null
    const manifest = requestedVersion
      ? updater.getManifestForVersion(platformRoot, requestedVersion)
      : updater.readManifest(platformRoot)

    if (requestedVersion && !manifest) {
      throw new Error(`Version ${requestedVersion} findes ikke længere i opdateringshistorikken`)
    }
    if (!requestedVersion && (!manifest || !updater.isNewerVersion(manifest.version, app.getVersion()))) {
      throw new Error('Der er ingen nyere version at installere')
    }

    updateInProgress = true
    const exePath = app.getPath('exe')
    const installDir = path.dirname(exePath)
    try {
      // Hentes i baggrunden; kun ændrede filer overføres, og appen forbliver brugbar.
      const prepared = await updater.prepareUpdate({
        dataDir: platformRoot,
        manifest,
        exePath,
        installDir,
        onProgress: (progress) => broadcast('updates:progress', progress),
      })

      broadcast('updates:progress', { phase: 'restarting', percent: 100 })
      updater.applyPreparedUpdate({
        ...prepared,
        installDir,
        exePath,
      })
      // Giv vinduet et øjeblik til at vise beskeden før appen lukker og byttes ud.
      setTimeout(() => app.quit(), 1200)
    } catch (error) {
      updateInProgress = false
      broadcast('updates:progress', { phase: 'error', percent: 0, message: error.message })
      throw error
    }
  })

  // Vinduet oprettes SAA TIDLIGT SOM MULIGT - lige efter IPC-handlerne findes,
  // og foer alt arbejde mod det delte drev. Watchere, migrationstjek og
  // AI-worker laa foer her og kunne udskyde vinduet i op til flere minutter paa
  // et langsomt drev, hvor brugeren bare saa... ingenting.
  createWindow()

  // Resten koerer FOERST naar vinduet er paa skaermen. setImmediate giver
  // Electron lov til at male vinduet, foer vi beslaglaegger main-traaden med
  // synkrone SMB-kald igen.
  setImmediate(() => {
    // Asynkron foerste scanning (som ved team-skift): de synkrone scanninger af
    // teammappen (730 filer: 617 ms maalt 07.11) og _shared froes vinduet lige
    // efter det var vist. isConnected() er optimistisk, til scanningen er faerdig.
    startWatcher({ initialScan: 'async' })
    startSharedWatcher({ initialScan: 'async' })
    sweepSharedTempFiles()
    void migrateSharedMealPlanOnStartup()
    console.log(`TCD Hub: klar efter ${Date.now() - startedAt} ms`)
  })

  updater.cleanupOldWorkDirs()
  // Backup kører først når appen har haft et øjeblik til at starte færdig.
  setTimeout(startAutoBackup, 30 * 1000)
  startSickLeavePurge()
  // Første tjek kort efter opstart (når vinduet er indlæst), derefter fast interval.
  setTimeout(checkForUpdates, 10 * 1000)
  updateCheckTimer = setInterval(checkForUpdates, UPDATE_CHECK_INTERVAL)
  updateCheckTimer.unref?.()
  startPendingSyncRetry()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => { localAI?.stop(); assistantBackend?.stop(); void wordChecker?.close() })
// Før lukning: upload de sidste Optælling-scanninger med en ren lukning i hver journal, og vent på
// igangværende gemninger + multiplayers udskudte indeks-skrivninger (højst 10 s
// i alt, også for Optælling, da en skrivning på M: kan tage flere sekunder). Ét fælles flag: app.quit() herunder udløser before-quit igen, og den
// gang skal lukningen bare fortsætte.
const QUIT_FLUSH_TIMEOUT_MS = 10000
// Closing the window waits this long at most for writes still on their way (a write on M: has taken 80 s).
const CLOSE_WHILE_SAVING_MAX_MS = 3 * 60 * 1000
let uiLanguage = 'da'
// IPC-kanaler der kan skrive brugerdata. En skrivning der stadig er i auth-tjek
// har endnu ikke registreret sig i whenWritesSettled, så den skal ventes ud først.
const QUIT_WRITE_CHANNEL_PREFIXES = ['ipc:kv:', 'ipc:multiplayer:', 'ipc:improvements:', 'ipc:highFives:', 'ipc:links:', 'ipc:guide-feedback:', 'ipc:nisse:', 'ipc:warehouse:', 'ipc:registry:', 'ipc:auth:', 'ipc:assistant:record']
const isQuitWriteChannel = label => QUIT_WRITE_CHANNEL_PREFIXES.some(prefix => label.startsWith(prefix))
let quitFlushed = false
app.on('before-quit', event => {
  if (quitFlushed) return
  quitFlushed = true
  event.preventDefault()
  const startedAt = Date.now()
  const remaining = () => Math.max(0, QUIT_FLUSH_TIMEOUT_MS - (Date.now() - startedAt))
  const delay = (ms, value) => new Promise(resolve => setTimeout(() => resolve(value), ms))
  const warehouseDone = warehouse
    ? Promise.race([warehouse.closeAll().catch(() => {}), delay(remaining())])
    : Promise.resolve()
  const writesDone = mainActivity.whenIdle(isQuitWriteChannel, remaining())
    .then(idle => whenWritesSettled(remaining()).then(settled => idle && settled !== false))
  const flushed = Promise.all([
    warehouseDone,
    writesDone,
    Promise.resolve(multiplayerSettled?.()).catch(() => {}),
  ]).then(async ([, writesSettled]) => {
    // Files made ready for saves are removed last, when nothing writes any more.
    await preparedFiles.closeAll().catch(() => {})
    return writesSettled
  })
  Promise.race([flushed, delay(QUIT_FLUSH_TIMEOUT_MS, false)])
    .then(settled => { if (!settled) diagnostics.write('warn', `lukning: gemninger ikke færdige efter ${QUIT_FLUSH_TIMEOUT_MS} ms - lukker alligevel`) })
    .catch(() => {})
    .finally(() => app.quit())
})
