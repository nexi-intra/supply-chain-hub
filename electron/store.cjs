// File-based key/value store shared by all app instances via a common data
// directory (typically a network share). One JSON file per key. Plain Node
// module with no Electron imports so it can be tested standalone.
//
// Concurrency model: writes are atomic (temp file + rename, atomic on the
// same volume incl. SMB shares). All mutations take the same per-key lock;
// compareAndSet/replaceItem reject stale snapshots. Change detection is polling-based
// (mtime scans) because fs.watch is unreliable on network shares.
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { withFileLock, withFileLocks, withFileLockAsync, withFileLocksAsync } = require('./fileLock.cjs')
const { isImmutableBlobKey } = require('./offlineSync.cjs')
const { PREPARED_FILE_PATTERN } = require('./preparedFiles.cjs')

const FILE_EXT = '.json'
const READ_ATTEMPTS = 5
const WRITE_ATTEMPTS = 30
const RETRY_DELAY_MS = 100
const SLOW_OPERATION_MS = 100
// A file another client keeps a handle on cannot be replaced on Windows/SMB (EPERM), but it can still be moved. On M:
// 15.12.2026 two scanners' journal chunks stayed unreplaceable for 78 minutes, so nothing they scanned reached M:.
const REPLACE_BLOCKED_AFTER_MS = 3000
const PLACE_ATTEMPTS = 5

// Fil-laas for asynkrone (IPC) skrivninger. Med ~40 klienter paa et langsomt
// SMB-share kolliderer flere klienter ofte om samme noegle. attemptsÃ—delayMs
// giver et generoest vindue (~9s med jitter) saa en travl noegle rider
// kollisionen af sig i stedet for at fejle. staleMs=30s: en crashet klients
// laas ville ellers blokere ALLE andres skrivninger til den noegle; 30s er
// langt over enhver legitim holdetid (<2s), saa vi stjaeler kun beviseligt
// forladte laase, men genopretter 4Ã— hurtigere end det gamle 2-minutters vindue.
const ASYNC_WRITE_LOCK = { createParent: false, staleMs: 30000, attempts: 60, delayMs: 120 }
// Samme selv-heling for de SYNKRONE skrivninger. Uden staleMs blokerede en
// laas efterladt af en crashet/draebt klient noeglen PERMANENT - fundet live
// 2026-09-22: shift-assignments.json.lock var 48 minutter gammel med en ejer-PID
// der ikke fandtes, saa "tildel opgave" fra widget'en kunne aldrig gemme.
const SYNC_WRITE_LOCK = { createParent: false, staleMs: 30000 }

// A write to M: is six round trips in a row (lock, read, tmp, rename, release). When one is slow, the log shows
// which step took the time, so a slow shared drive can be told apart from a lock held by another client.
const SLOW_WRITE_BREAKDOWN_MS = 5000
function writeSteps(label) {
  const startedAt = Date.now()
  let last = startedAt
  const parts = []
  return {
    mark(name) { const now = Date.now(); parts.push(`${name} ${now - last}`); last = now },
    report() {
      const total = Date.now() - startedAt
      if (total >= SLOW_WRITE_BREAKDOWN_MS) console.warn(`KV: langsom skrivning ${total} ms ${label} (ms: ${parts.join(' | ')})`)
    },
  }
}
const noSteps = { mark() {}, report() {} }

// Laesninger mod SMB er latens-bundne (~150-300 ms pr. rundtur uanset
// filstoerrelse), saa parallelisme er den eneste maade at faa flere noegler
// hurtigt: maalt paa M: tog forsidens 11 noegler 3,7 s serielt mod 1,5 s
// parallelt. Graensen holdes moderat, fordi et SMB-share stadig kollapser under
// ubegraenset parallelisme; alle laesninger er async, saa main-traaden er fri.
const MAX_CONCURRENT_READS = 6

// Igangvaerende async-skrivninger paa tvaers af alle store-instanser, saa
// app-lukning kan vente paa dem (whenWritesSettled). Promises her afviser aldrig.
const inFlightWrites = new Set()

// true hvis alle skrivninger (ogsaa dem der koeres ind undervejs) blev faerdige
// inden timeoutMs, ellers false. Afviser aldrig og holder ikke processen i live.
async function whenWritesSettled(timeoutMs) {
  let timer
  const timedOut = new Promise(resolve => {
    timer = setTimeout(() => resolve(false), Math.max(0, Number(timeoutMs) || 0))
    timer.unref?.()
  })
  const drained = (async () => {
    while (inFlightWrites.size > 0) await Promise.all([...inFlightWrites])
    return true
  })()
  try {
    return await Promise.race([drained, timedOut])
  } finally {
    clearTimeout(timer)
  }
}
const MAX_CONCURRENT_WATCH_STATS = 4
let activeReads = 0
const readWaiters = []
function acquireReadSlot() {
  if (activeReads < MAX_CONCURRENT_READS) { activeReads++; return Promise.resolve() }
  return new Promise(resolve => readWaiters.push(resolve))
}
function releaseReadSlot() {
  const next = readWaiters.shift()
  if (next) next()
  else activeReads--
}

// Read-cache-levetid. Naar watch() koerer, ved storen praecis hvilke filer der
// er aendret paa disken (mappe-mtime hvert tick, fuld scanning ved aendring) og sletter dem fra cachen â€”
// saa cachen kan holdes laenge, og TTL'en er kun et sikkerhedsnet mod en
// scanning der ikke fanger en aendring. Uden watcher (tests, engangs-stores)
// bruges den korte TTL som foer.
const CACHE_TTL_MS = 3000
const CACHE_TTL_WATCHED_MS = 60000
// Watcher: hvert tick stat'er kun selve mappen. Mappens mtime skifter naar en
// fil oprettes/omdoebes/slettes (alle KV-skrivninger gaar via lock + tmp +
// rename), saa fuld scanning (readdir + stat af hver fil) sker kun ved aendring
// og som periodisk sikkerheds-scan (fanger in-place-overskrivninger).
// fs.watch virker ikke paa M:-serveren.
const MIN_WATCH_INTERVAL_MS = 1000
const DEFAULT_WATCH_OPTIONS = {
  intervalMs: 1000,
  hiddenIntervalMs: 10000,
  safetyScanMs: 30000,
  hiddenSafetyScanMs: 120000,
  // Loft: hoejst en aendrings-udloest fuld scanning pr. gap.
  minScanGapMs: 2000,
  // 'sync' (opstart: isConnected() retvisende med det samme) eller 'async' (senere watchere).
  initialScan: 'sync',
}

/** Afgoer hvad et watcher-tick skal goere: 'full' scanning, 'skip' eller 'defer' (vent paa gap). */
function decideWatchTick(state, config) {
  const { visible, dirMtimeMs, lastDirMtimeMs, nowMs, lastFullScanAtMs, lastChangeScanAtMs, forceFull } = state
  const safetyDue = nowMs - lastFullScanAtMs >= (visible ? config.safetyScanMs : config.hiddenSafetyScanMs)
  const changed = forceFull || dirMtimeMs !== lastDirMtimeMs
  if (!changed && !safetyDue) return 'skip'
  if (changed && !safetyDue && !forceFull && lastChangeScanAtMs !== null && nowMs - lastChangeScanAtMs < config.minScanGapMs) return 'defer'
  return 'full'
}

function resolveWatchOptions(options) {
  // Legacy: et tal er det synlige interval og clampes som foer.
  if (typeof options === 'number') return { ...DEFAULT_WATCH_OPTIONS, intervalMs: Math.max(options, MIN_WATCH_INTERVAL_MS) }
  return { ...DEFAULT_WATCH_OPTIONS, ...(options || {}) }
}

function logSlow(operation, target, startedAt, attempts = 1) {
  if (!process.env.TCD_HUB_DEBUG) return
  const elapsedMs = Date.now() - startedAt
  if (elapsedMs >= SLOW_OPERATION_MS) console.warn(`KV TIMING: ${operation} ${elapsedMs}ms attempts=${attempts} target=${target}`)
}

// Kryptering på disken (AES-256-GCM) forhindrer utilsigtet klartekstvisning.
// Den indbyggede fælles nøgle er ikke en adgangsgrænse: filrettigheder og
// backendens autorisation skal begrænse, hvem der må læse data.
const ENC_KEY = crypto.scryptSync('tcd-hub-storage-v1', 'tcd-hub-static-salt', 32)

function encryptPayload(json) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv)
  const data = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
  return JSON.stringify({
    __enc: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  })
}

function decryptPayload(parsed) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', ENC_KEY, Buffer.from(parsed.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'))
  const json = Buffer.concat([
    decipher.update(Buffer.from(parsed.data, 'base64')),
    decipher.final(),
  ])
  return json.toString('utf8')
}

function parseFileContents(raw) {
  const parsed = JSON.parse(raw)
  if (parsed && typeof parsed === 'object' && parsed.__enc === 1) {
    return JSON.parse(decryptPayload(parsed))
  }
  // Legacy ukrypteret fil fra tidligere versioner.
  return parsed
}

function keyToFilename(key) {
  return encodeURIComponent(key) + FILE_EXT
}

function filenameToKey(filename) {
  return decodeURIComponent(filename.slice(0, -FILE_EXT.length))
}

function wait(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

// preparedFiles (preparedFiles.cjs, optional): ready-made temp files for saves on M:.
// createDir: false when the caller has already made dataDir (async), so no mkdirSync runs on the main thread.
function createStore(dataDir, { externallyWatched = false, preparedFiles = null, createDir = true } = {}) {
  if (createDir) fs.mkdirSync(dataDir, { recursive: true })
  preparedFiles?.register(dataDir)

  // Local read cache. Invalideres af watch() pr. aendret noegle; TTL er sikkerhedsnet.
  const readCache = new Map()
  // Opdateres af watch()'s polling â€” true indtil bevist ellers (dvs. optimistisk
  // ved opstart, før første scanning har kørt).
  let connected = true
  // externallyWatched: en anden store-instans paa SAMME mappe koerer watch() og
  // kalder invalidate() her ved aendringer, saa cachen kan holdes lige saa laenge.
  let watching = externallyWatched
  // Vinduets synlighed (setWatchVisibility) og de koerende watchere.
  let watchVisible = true
  const activeWatchers = new Set()
  // Cachen er kun paalidelig i lang tid naar watcheren aktivt overvaager
  // mappen OG kan naa den (frakoblet = ingen scanning = ingen invalidering).
  function isFresh(cached) {
    return Date.now() - cached.at < (watching && connected ? CACHE_TTL_WATCHED_MS : CACHE_TTL_MS)
  }

  function filePath(key) {
    return path.join(dataDir, keyToFilename(key))
  }

  /** Frisk cache-vaerdi uden I/O â€” `undefined` ved miss (lader offlineSync vaelge spejl-foerst). */
  function peekCache(key) {
    const cached = readCache.get(key)
    return cached && isFresh(cached) ? { value: cached.value } : undefined
  }

  function get(key, options) {
    const startedAt = Date.now()
    const skipCache = options && options.skipCache
    const cached = !skipCache && readCache.get(key)
    if (cached && isFresh(cached)) {
      // Uden watcher: opfrisk i baggrunden. Med watcher er det unoedvendigt (og en
      // synkron SMB-laesning paa main-traaden pr. cache-hit er netop det, vi undgaar).
      if (!watching) setImmediate(() => {
        try {
          const raw = fs.readFileSync(filePath(key), 'utf8')
          const decoded = parseFileContents(raw)
          readCache.set(key, { value: decoded, at: Date.now() })
        } catch {
          // Keep cached value on error.
        }
      })
      logSlow('get-cache', key, startedAt)
      return cached.value
    }

    let lastError
    for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt++) {
      try {
        const raw = fs.readFileSync(filePath(key), 'utf8')
        const decoded = parseFileContents(raw)
        readCache.set(key, { value: decoded, at: Date.now() })
        logSlow('get', key, startedAt, attempt)
        return decoded
      } catch (err) {
        if (err.code === 'ENOENT') { readCache.delete(key); logSlow('get-missing', key, startedAt, attempt); return undefined }
        lastError = err
        if (attempt < READ_ATTEMPTS) wait(RETRY_DELAY_MS)
      }
    }
    // Existing but temporarily unreadable data must never look like a missing
    // key; callers may otherwise initialize it with an empty value.
    logSlow('get-failed', key, startedAt, READ_ATTEMPTS)
    throw lastError
  }

  // Async read for IPC handlers: identical semantics to get(), but the network
  // file read runs on libuv's threadpool so Electron's main event loop stays
  // responsive during slow SMB reads instead of blocking on fs.readFileSync.
  async function getAsync(key, options) {
    const startedAt = Date.now()
    const skipCache = options && options.skipCache
    const cached = !skipCache && readCache.get(key)
    if (cached && isFresh(cached)) {
      logSlow('get-cache', key, startedAt)
      return cached.value
    }
    // unthrottled: kun til laesninger under kontolaasen, der ellers ville holde
    // laasen (og alle andre klienters login) mens de staar i koe bag langsomme laesninger.
    const unthrottled = Boolean(options && options.unthrottled)
    if (!unthrottled) await acquireReadSlot()
    try {
      let lastError
      for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt++) {
        try {
          const raw = await fs.promises.readFile(filePath(key), 'utf8')
          const decoded = parseFileContents(raw)
          readCache.set(key, { value: decoded, at: Date.now() })
          logSlow('get', key, startedAt, attempt)
          return decoded
        } catch (err) {
          if (err.code === 'ENOENT') { readCache.delete(key); logSlow('get-missing', key, startedAt, attempt); return undefined }
          lastError = err
          if (attempt < READ_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
        }
      }
      logSlow('get-failed', key, startedAt, READ_ATTEMPTS)
      throw lastError
    } finally {
      if (!unthrottled) releaseReadSlot()
    }
  }

  function setUnlocked(key, value) {
    let json
    try { json = JSON.stringify(value) } catch {
      const error = new Error('KV_INVALID_OPERATION: Værdien kan ikke gemmes som JSON')
      error.code = 'KV_INVALID_OPERATION'
      throw error
    }
    if (json === undefined) {
      const error = new Error('KV_INVALID_OPERATION: Værdien mangler')
      error.code = 'KV_INVALID_OPERATION'
      throw error
    }
    const target = filePath(key)
    const tmp = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, encryptPayload(json))

    let lastError
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
      try {
        fs.renameSync(tmp, target)
        readCache.set(key, { value, at: Date.now() })
        return
      } catch (err) {
        lastError = err
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || attempt === WRITE_ATTEMPTS) break
        wait(RETRY_DELAY_MS)
      }
    }

    try { fs.unlinkSync(tmp) } catch {}
    throw lastError
  }

  function set(key, value) {
    return withFileLock(filePath(key) + '.lock', () => setUnlocked(key, value), SYNC_WRITE_LOCK)
  }

  // Asynkrone tvillinger til IPC-vejen: identisk semantik og samme laasefiler,
  // men skrivning/rename/retry-ventetid blokerer aldrig main-event-loopet.
  function jsonOf(value) {
    let json
    try { json = JSON.stringify(value) } catch {
      const error = new Error('KV_INVALID_OPERATION: Værdien kan ikke gemmes som JSON')
      error.code = 'KV_INVALID_OPERATION'
      throw error
    }
    if (json === undefined) {
      const error = new Error('KV_INVALID_OPERATION: Værdien mangler')
      error.code = 'KV_INVALID_OPERATION'
      throw error
    }
    return json
  }

  async function writeTmpAsync(key, json) {
    // A prepared (already created) empty file: writing into it costs ~0.5-1 s on M:, creating a new one 2-15 s.
    const prepared = preparedFiles?.takeTmp(dataDir)
    if (prepared) {
      try {
        const handle = await fs.promises.open(prepared, 'r+')
        try { await handle.write(encryptPayload(json)) } finally { await handle.close() }
        return prepared
      } catch {
        // Gone (another client's sweep after 24 h) or failed: never reused, and this save is done the ordinary way.
        preparedFiles.discardTmp(prepared)
      }
    }
    const tmp = `${filePath(key)}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`
    await fs.promises.writeFile(tmp, encryptPayload(json))
    return tmp
  }

  async function commitTmpAsync(key, tmp, value, { replaceBlocked = false } = {}) {
    const startedAt = Date.now()
    let lastError
    for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt++) {
      try {
        await fs.promises.rename(tmp, filePath(key))
        readCache.set(key, { value, at: Date.now() })
        return
      } catch (err) {
        lastError = err
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(err.code) || attempt === WRITE_ATTEMPTS) break
        if (replaceBlocked && Date.now() - startedAt >= REPLACE_BLOCKED_AFTER_MS) break
        await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS))
      }
    }
    if (replaceBlocked && ['EPERM', 'EBUSY', 'EACCES'].includes(lastError.code)) {
      const outcome = await replaceAside(key, tmp, value)
      if (outcome === 'placed') return
      // The key is missing on the drive: the new content stays as its temp file (the writer writes it again).
      if (outcome === 'missing') throw lastError
    }
    try { await fs.promises.unlink(tmp) } catch {}
    throw lastError
  }

  // The blocked file is renamed to a temp name (the sweep removes it after 24 h) and the new one put in its place. Two
  // renames are not atomic: while the key is missing, both ways back are tried again, and nothing is deleted.
  async function replaceAside(key, tmp, value) {
    const target = filePath(key)
    const aside = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`
    try { await fs.promises.rename(target, aside) } catch { return 'blocked' }
    for (let attempt = 1; attempt <= PLACE_ATTEMPTS; attempt++) {
      try {
        await fs.promises.rename(tmp, target)
        readCache.set(key, { value, at: Date.now() })
        console.warn(`KV: "${key}" kunne ikke erstattes og er flyttet til side som ${path.basename(aside)}`)
        return 'placed'
      } catch { /* tried again below */ }
      try {
        await fs.promises.rename(aside, target)
        return 'restored'
      } catch { /* tried again */ }
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt))
    }
    console.error(`KV: "${key}" mangler på drevet. Det nye indhold ligger som ${path.basename(tmp)}, det gamle som ${path.basename(aside)}`)
    return 'missing'
  }

  async function setUnlockedAsync(key, value, steps = noSteps, options = {}) {
    const json = jsonOf(value)
    const tmp = await writeTmpAsync(key, json)
    steps.mark('tmp')
    await commitTmpAsync(key, tmp, value, options)
    steps.mark('omdoeb')
  }

  // Runs a locked write and logs where the time went if it was slow (queue, lock, read, tmp, rename, release).
  function timedLockedWrite(key, label, task) {
    const steps = writeSteps(`${label} "${key}"`)
    return serializeWrite(key, async () => {
      steps.mark('koe')
      try {
        return await withFileLockAsync(lockPath(key), async () => {
          steps.mark('laas')
          return task(steps)
        }, ASYNC_WRITE_LOCK)
      } finally {
        steps.mark('frigiv')
        steps.report()
      }
    })
  }

  // In-proces serialisering pr. noegle: to samtidige async-skrivninger til
  // SAMME noegle maa ikke slaas om fil-laasen (sync-vejen var implicit
  // serialiseret ved at blokere). Forskellige noegler koerer stadig parallelt.
  const pendingWrites = new Map()
  function serializeWrite(key, task) {
    const previous = pendingWrites.get(key) || Promise.resolve()
    const run = previous.catch(() => {}).then(task)
    const tracked = run.catch(() => {}).finally(() => { if (pendingWrites.get(key) === tracked) pendingWrites.delete(key) })
    pendingWrites.set(key, tracked)
    inFlightWrites.add(tracked)
    tracked.finally(() => inFlightWrites.delete(tracked))
    return run
  }

  // replaceBlocked: only for keys with one writer (journal chunks). Readers may miss the key between the two renames.
  function setAsync(key, value, { replaceBlocked = false } = {}) {
    return timedLockedWrite(key, 'set', steps => setUnlockedAsync(key, value, steps, { replaceBlocked }))
  }

  function deleteAsync(key) {
    return serializeWrite(key, () => withFileLockAsync(filePath(key) + '.lock', async () => {
      try { await fs.promises.unlink(filePath(key)) } catch (err) { if (err.code !== 'ENOENT') throw err }
      readCache.delete(key)
    }, ASYNC_WRITE_LOCK))
  }

  async function keysAsync() {
    const startedAt = Date.now()
    const result = (await fs.promises.readdir(dataDir))
      .filter((name) => name.endsWith(FILE_EXT))
      .map(filenameToKey)
    logSlow('keys', dataDir, startedAt)
    return result
  }

  // En billig aendrings-markoer for EN noegle: kun metadata (ingen laesning/dekryptering).
  // Bruges af et aabent spil til at opdage modstanderens traek uden at vente paa watcheren.
  async function statAsync(key) {
    try {
      const stats = await fs.promises.stat(filePath(key))
      return { mtimeMs: stats.mtimeMs, size: stats.size }
    } catch (err) {
      if (err.code === 'ENOENT') return undefined
      throw err
    }
  }

  // En klient der crasher mellem writeFile(tmp) og rename efterlader temp-filen
  // for evigt (fundet i _shared: 843 KB multiplayer-index-tmp). Baade tidsstemplet
  // i navnet OG mtime skal vaere ældre end maxAgeMs, saa hverken en kollega-pc med
  // forkert ur eller en "17 aar gammel" SMB-mtime kan slette en skrivning i gang.
  async function sweepStaleTempFilesAsync(maxAgeMs = 24 * 60 * 60 * 1000) {
    const removed = []
    const nowMs = Date.now()
    for (const name of await fs.promises.readdir(dataDir)) {
      // Also files prepared for saves (preparedFiles.cjs) by a client that crashed or was killed.
      const stampMs = Number(/\.json\.\d+\.(\d+)\.[0-9a-f]{8}\.tmp$/.exec(name)?.[1] ?? PREPARED_FILE_PATTERN.exec(name)?.[2] ?? NaN)
      if (!Number.isFinite(stampMs) || nowMs - stampMs < maxAgeMs) continue
      const target = path.join(dataDir, name)
      try {
        if (nowMs - (await fs.promises.stat(target)).mtimeMs < maxAgeMs) continue
        await fs.promises.unlink(target)
        removed.push(name)
      } catch { /* allerede fjernet af en anden klient */ }
    }
    return removed
  }

  function del(key) {
    return withFileLock(filePath(key) + '.lock', () => {
      try { fs.unlinkSync(filePath(key)) } catch (err) { if (err.code !== 'ENOENT') throw err }
      readCache.delete(key)
    }, SYNC_WRITE_LOCK)
  }

  function keys() {
    const startedAt = Date.now()
    const result = fs
      .readdirSync(dataDir)
      .filter((name) => name.endsWith(FILE_EXT))
      .map(filenameToKey)
    logSlow('keys', dataDir, startedAt)
    return result
  }

  // --- Atomar array-opdatering på tværs af klienter -----------------------
  // Låsefil pr. nøgle (exclusive create er atomisk, også på SMB-shares).
  // Ownership is checked on release; a slow remote owner is never evicted
  // merely because the operation has taken longer than ten seconds.

  function lockPath(key) {
    return filePath(key) + '.lock'
  }

  /**
   * Atomar opdatering af et array af objekter med `id` under fil-lås:
   *   { op: 'append', items }  â€” tilføj elementer
   *   { op: 'upsert', items }  â€” erstat pr. id, ellers tilføj
   *   { op: 'remove', ids }    â€” fjern pr. id
   * Valgfri `path` (array af nøgler) navigerer ned i et objekt til et nested
   * array, fx { path: ['easy'] } for et leaderboard opdelt pr. sværhedsgrad â€”
   * resten af objektet bevares, kun arrayet på den sti opdateres.
   *
   * To ekstra ops arbejder i stedet på et almindeligt objekt (fx 'users', keyet
   * pr. email) under samme fil-lås:
   *   { op: 'setField', field, value }  â€” sæt/erstat én nøgle i objektet
   *   { op: 'deleteField', field }      â€” fjern én nøgle fra objektet
   *
   * Returnerer det opdaterede array/objekt. Kaster hvis nøglen (på stien) ikke
   * har den forventede type (array for array-ops, objekt for felt-ops).
   */
  function update(key, operation) {
    return updateDetailed(key, operation).result
  }

  // Som update(), men returnerer OGSAA hele den gemte vaerdi. Operationens
  // resultat er ved en sti-operation kun under-arrayet paa stien, saa en kalder
  // der vil spejle/cache noeglen skal bruge `value` - ellers spejles et fladt
  // array oven i et objekt, og laeserne crasher paa den forkerte form.
  function updateDetailed(key, operation) {
    validateOperation(operation)
    return withFileLock(lockPath(key), () => {
      const current = get(key, { skipCache: true })
      const outcome = computeUpdate(key, operation, current)
      if (outcome.write && !sameValue(outcome.value, current)) setUnlocked(key, outcome.value)
      return { result: outcome.result, value: outcome.write ? outcome.value : get(key, { skipCache: true }) }
    }, SYNC_WRITE_LOCK)
  }

  // Asynkron tvilling til IPC-vejen: samme laas, samme computeUpdate, men al
  // netvaerks-I/O er await-baseret saa main-event-loopet aldrig blokeres.
  async function updateAsync(key, operation) {
    return (await updateDetailedAsync(key, operation)).result
  }

  async function updateDetailedAsync(key, operation) {
    validateOperation(operation)
    return timedLockedWrite(key, `update ${operation.op}`, async steps => {
      const current = await getAsync(key, { skipCache: true })
      steps.mark('laes')
      const outcome = computeUpdate(key, operation, current)
      if (outcome.write && !sameValue(outcome.value, current)) await setUnlockedAsync(key, outcome.value, steps)
      return { result: outcome.result, value: outcome.write ? outcome.value : await getAsync(key, { skipCache: true }) }
    })
  }

  // En uaendret vaerdi (sammenlignet med det der blev laest under laasen)
  // skrives ikke: hver skrivning paa M: koster laas + tmp + rename og faar alle
  // ~40 klienters watchere til at rescanne mappen. Manglende fil skrives altid.
  function sameValue(next, current) {
    return current !== undefined && JSON.stringify(next) === JSON.stringify(current)
  }

  function validateOperation(operation) {
    const invalid = message => { const error = new Error(`KV_INVALID_OPERATION: ${message}`); error.code = 'KV_INVALID_OPERATION'; throw error }
    if (!operation || typeof operation !== 'object') invalid('Ugyldig operation')
    if (!['compareAndSet', 'replaceItem', 'renameField', 'setField', 'deleteField', 'append', 'upsert', 'remove'].includes(operation.op)) invalid('Ukendt operation')
    const unsafe = new Set(['__proto__', 'constructor', 'prototype'])
    if (operation.field && unsafe.has(operation.field)) invalid('Ugyldigt felt')
    if (operation.path && (!Array.isArray(operation.path) || operation.path.some(segment => typeof segment !== 'string' || unsafe.has(segment)))) invalid('Ugyldig sti')
    if (['renameField', 'setField', 'deleteField'].includes(operation.op) && (typeof operation.field !== 'string' || !operation.field)) invalid('Ugyldigt felt')
    if (operation.op === 'renameField' && (typeof operation.newField !== 'string' || !operation.newField || unsafe.has(operation.newField))) invalid('Ugyldigt nyt felt')
    if (['renameField', 'setField', 'compareAndSet'].includes(operation.op) && JSON.stringify(operation.value) === undefined) invalid('Værdien kan ikke gemmes')
    if (['append', 'upsert'].includes(operation.op) && (!Array.isArray(operation.items) || operation.items.some(item => !item || typeof item.id !== 'string' || !item.id))) invalid('Ugyldige elementer')
    if (operation.op === 'remove' && (!Array.isArray(operation.ids) || operation.ids.some(id => typeof id !== 'string'))) invalid('Ugyldige idâ€™er')
  }

  /** Ren beregning af en valideret update mod den friske vaerdi â€” deles af sync/async vej. */
  function computeUpdate(key, operation, current) {
    const invalid = message => { const error = new Error(`KV_INVALID_OPERATION: ${message}`); error.code = 'KV_INVALID_OPERATION'; throw error }
    const conflict = () => { const error = new Error('KV_CONFLICT: Data blev ændret af en anden klient. Genindlæs og prøv igen.'); error.code = 'KV_CONFLICT'; throw error }
    if (operation.op === 'compareAndSet') {
      if (JSON.stringify(current) !== JSON.stringify(operation.expected)) {
        if (JSON.stringify(current) === JSON.stringify(operation.value)) return { write: false, result: current }
        conflict()
      }
      return { write: true, value: operation.value, result: operation.value }
    }
    if (operation.op === 'replaceItem') {
      const list = current || []
      if (!Array.isArray(list) || !operation.item || operation.item.id !== operation.id) invalid('Ugyldigt element')
      const index = list.findIndex(item => item?.id === operation.id)
      if (index === -1 || JSON.stringify(list[index]) !== JSON.stringify(operation.expected)) conflict()
      const next = [...list]
      next[index] = operation.item
      return { write: true, value: next, result: next }
    }
    if (operation.op === 'renameField') {
      if (!current || typeof current !== 'object' || Array.isArray(current)) invalid('Flytning kræver et objekt')
      if (!Object.hasOwn(current, operation.field) || JSON.stringify(current[operation.field]) !== JSON.stringify(operation.expected)) conflict()
      if (operation.newField !== operation.field && Object.hasOwn(current, operation.newField)) conflict()
      const next = { ...current }
      delete next[operation.field]
      next[operation.newField] = operation.value
      return { write: true, value: next, result: next }
    }
    if (operation.op === 'setField' || operation.op === 'deleteField') {
      if (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current))) invalid('Feltoperation kræver et objekt')
      const root = current && typeof current === 'object' && !Array.isArray(current) ? structuredClone(current) : {}
      if (operation.op === 'setField') root[operation.field] = operation.value
      else delete root[operation.field]
      return { write: true, value: root, result: root }
    }

    const opPath = operation.path && operation.path.length > 0 ? operation.path : null
    let root
    let list
    if (opPath) {
      if (current !== undefined && (!current || typeof current !== 'object' || Array.isArray(current))) invalid('Stien kræver et objekt')
      root = current && typeof current === 'object' && !Array.isArray(current) ? structuredClone(current) : {}
      let parent = root
      for (let i = 0; i < opPath.length - 1; i++) {
        const segment = opPath[i]
        if (parent[segment] !== undefined && (!parent[segment] || typeof parent[segment] !== 'object' || Array.isArray(parent[segment]))) invalid('Stien kræver et objekt')
        if (!parent[segment] || typeof parent[segment] !== 'object' || Array.isArray(parent[segment])) {
          parent[segment] = {}
        }
        parent = parent[segment]
      }
      const lastSegment = opPath[opPath.length - 1]
      if (parent[lastSegment] !== undefined && !Array.isArray(parent[lastSegment])) invalid('Stien kræver et array')
      list = Array.isArray(parent[lastSegment]) ? parent[lastSegment] : []
    } else {
      list = current === undefined ? [] : current
      if (!Array.isArray(list)) {
        invalid(`kv:update kræver et array i "${key}"`)
      }
    }
    let next
    if (operation.op === 'append') {
      next = [...list]
      for (const item of operation.items) {
        const existing = next.find(entry => entry?.id === item.id)
        // A queue replay may repeat a write that reached the share before
        // the connection failed. Identical IDs/content are already applied.
        if (existing) { if (JSON.stringify(existing) !== JSON.stringify(item)) conflict() }
        else next.push(item)
      }
    } else if (operation.op === 'upsert') {
      next = [...list]
      for (const item of operation.items) {
        const index = next.findIndex((entry) => entry && entry.id === item.id)
        if (index !== -1) next[index] = item
        else next.push(item)
      }
    } else if (operation.op === 'remove') {
      const ids = new Set(operation.ids)
      next = list.filter((entry) => !entry || !ids.has(entry.id))
    } else {
      throw new Error(`Ukendt kv:update-operation: ${operation.op}`)
    }
    if (opPath) {
      let parent = root
      for (let i = 0; i < opPath.length - 1; i++) parent = parent[opPath[i]]
      parent[opPath[opPath.length - 1]] = next
      return { write: true, value: root, result: next }
    }
    return { write: true, value: next, result: next }
  }

  // Trusted Node callers only (not exposed through preload/IPC). The callback
  // runs synchronously with the same lock as every other mutation. Returning
  // undefined skips the write; backups may be made inside the callback.
  function mutate(key, callback) {
    return withFileLock(filePath(key) + '.lock', () => {
      const current = get(key, { skipCache: true })
      const next = callback(structuredClone(current))
      if (next && typeof next.then === 'function') throw new Error('Mutation callback must be synchronous')
      if (next !== undefined && !sameValue(next, current)) setUnlocked(key, next)
      return next
    }, SYNC_WRITE_LOCK)
  }

  // Asynkron tvilling til mutate(): laes-aendr-skriv under EN laas. Paa M: sparer
  // det en hel rundtur (~200 ms) pr. skrivning i forhold til laes + compareAndSet,
  // og der kan ikke opstaa KV_CONFLICT-retries, fordi ingen anden kan skrive imens.
  async function mutateAsync(key, callback) {
    return timedLockedWrite(key, 'mutate', async steps => {
      const current = await getAsync(key, { skipCache: true })
      steps.mark('laes')
      const next = callback(structuredClone(current))
      if (next && typeof next.then === 'function') throw new Error('Mutation callback must be synchronous')
      if (next !== undefined && !sameValue(next, current)) await setUnlockedAsync(key, next, steps)
      return next
    })
  }

  // Trusted multi-record operations only. No capability is exposed to IPC.
  // Locks follow the same filename order across instances and stay held until
  // the synchronous callback returns. Escaped capabilities expire afterwards.
  function withLockedKeys(keys, callback) {
    if (typeof callback !== 'function' || require('node:util').types.isAsyncFunction(callback)) throw new Error('KV_INVALID_OPERATION: Transaction must be synchronous')
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string' || !key)) throw new Error('KV_INVALID_OPERATION: Invalid transaction keys')
    const ordered = [...new Set(keys)].sort((a, b) => lockPath(a).localeCompare(lockPath(b), 'en'))
    const allowed = new Set(ordered)
    let active = true
    const check = key => { if (!active || !allowed.has(key)) throw new Error('KV_INVALID_OPERATION: Invalid transaction capability') }
    const transaction = {
      get(key) { check(key); return structuredClone(get(key, { skipCache: true })) },
      set(key, value) { check(key); setUnlocked(key, value) },
      delete(key) { check(key); try { fs.unlinkSync(filePath(key)) } catch (error) { if (error.code !== 'ENOENT') throw error }; readCache.delete(key) },
    }
    try {
      const result = withFileLocks(ordered.map(lockPath), () => callback(transaction), SYNC_WRITE_LOCK)
      if (result && typeof result.then === 'function') throw new Error('KV_INVALID_OPERATION: Transaction must be synchronous')
      return result
    } finally { active = false }
  }

  // Asynkron tvilling til withLockedKeys: samme laasefiler (virker sammen med 1.6.6),
  // men main-traaden fryser aldrig. Maalt 07.11 paa M:: en Placeringer-handling
  // fryste HELE appen i 32-42 s, fordi hver ny fil (laas, tmp) koster 3-4 s at
  // oprette. Her oprettes laase og tmp-filer parallelt; callbacken er stadig
  // synkron og koerer mod vaerdierne i hukommelsen. Kaster den, skrives intet.
  // Noeglerne erstattes i den raekkefoelge de blev sat; en noegle givet til deleteAfterCommit slettes til sidst.
  function withLockedKeysAsync(keys, callback) {
    if (typeof callback !== 'function' || require('node:util').types.isAsyncFunction(callback)) return Promise.reject(new Error('KV_INVALID_OPERATION: Transaction must be synchronous'))
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string' || !key)) return Promise.reject(new Error('KV_INVALID_OPERATION: Invalid transaction keys'))
    const ordered = [...new Set(keys)].sort((a, b) => lockPath(a).localeCompare(lockPath(b), 'en'))
    const allowed = new Set(ordered)
    const run = withFileLocksAsync(ordered.map(lockPath), async () => {
      // Under laasene: ikke i koe bag andre laesninger, mens andre klienter venter paa laasene.
      const values = await Promise.all(ordered.map(key => getAsync(key, { skipCache: true, unthrottled: true })))
      const current = new Map(ordered.map((key, index) => [key, values[index]]))
      const writes = new Map()
      // Keys deleted once every write has landed (a journal written first by the same transaction).
      const afterCommit = new Set()
      let active = true
      const check = key => { if (!active || !allowed.has(key)) throw new Error('KV_INVALID_OPERATION: Invalid transaction capability') }
      const transaction = {
        get(key) { check(key); return structuredClone(current.get(key)) },
        set(key, value) { check(key); const json = jsonOf(value); current.set(key, structuredClone(value)); writes.delete(key); writes.set(key, { value, json }) },
        delete(key) { check(key); current.set(key, undefined); writes.delete(key); writes.set(key, { deleted: true }) },
        deleteAfterCommit(key) { check(key); afterCommit.add(key) },
      }
      let result
      try {
        result = callback(transaction)
        if (result && typeof result.then === 'function') throw new Error('KV_INVALID_OPERATION: Transaction must be synchronous')
      } finally { active = false }
      const prepared = await Promise.allSettled([...writes].map(async ([key, op]) => ({ key, op, tmp: op.deleted ? null : await writeTmpAsync(key, op.json) })))
      const failed = prepared.find(item => item.status === 'rejected')
      if (failed) {
        await Promise.all(prepared.filter(item => item.status === 'fulfilled' && item.value.tmp).map(item => fs.promises.unlink(item.value.tmp).catch(() => {})))
        throw failed.reason
      }
      const pending = prepared.map(item => item.value)
      try {
        while (pending.length) {
          const { key, op, tmp } = pending[0]
          if (op.deleted) {
            try { await fs.promises.unlink(filePath(key)) } catch (error) { if (error.code !== 'ENOENT') throw error }
            readCache.delete(key)
          } else {
            await commitTmpAsync(key, tmp, op.value)
          }
          pending.shift()
        }
      } finally {
        await Promise.all(pending.filter(item => item.tmp).map(item => fs.promises.unlink(item.tmp).catch(() => {})))
      }
      // Best effort: what is left is a journal whose writes all landed, and its owner finishes it next time.
      for (const key of afterCommit) {
        try { await fs.promises.unlink(filePath(key)) } catch {}
        readCache.delete(key)
      }
      return result
    }, ASYNC_WRITE_LOCK)
    const tracked = run.catch(() => {})
    inFlightWrites.add(tracked)
    tracked.finally(() => inFlightWrites.delete(tracked))
    return run
  }

  /** Alle nøgler + værdier (til backup). */
  function dumpAll() {
    const result = {}
    for (const key of keys()) {
      try {
        const value = get(key)
        if (value !== undefined) result[key] = value
      } catch (err) {
        console.warn(`Backup: springer ulæselig nøgle over: ${key}`, err.message)
      }
    }
    return result
  }

  // Async-tvilling til dumpAll(). En fuld dump er ~650 filer over SMB og tager
  // op mod et minut; den synkrone udgave laaser main-traaden imens, saa HELE
  // appen fryser under en backup. Her giver hver await event-loopet fri.
  // Til gengaeld er snapshottet konsistent PR. NOEGLE, ikke ét frosset oejeblik
  // - acceptabelt for en backup, og langt bedre end en app der gaar i staa.
  // `include` filtreres FOER laesningen. Det er hele pointen: de store
  // billed-blobs udgoer ~99% af en dump, og det er laesningen af dem over SMB
  // der koster minutter - ikke selve skrivningen.
  async function dumpAllAsync(include) {
    const result = {}
    for (const key of await keysAsync()) {
      if (include && !include(key)) continue
      try {
        const value = await getAsync(key)
        if (value !== undefined) result[key] = value
      } catch (err) {
        console.warn(`Backup: springer ulæselig nøgle over: ${key}`, err.message)
      }
    }
    return result
  }

  /**
   * Ren, tilstandsløs scanning af dataDir â€” opdager om mappen overhovedet kan
   * læses (forbindelsen til fx et netværksdrev) samt hvilke nøgler der er
   * ændret siden forrige snapshot. Ingen sideeffekter, så den kan testes
   * uafhængigt af watch()'s timer.
   */
  function scanDirectory(previousSnapshot) {
    let entries
    try {
      entries = fs.readdirSync(dataDir)
    } catch {
      return { reachable: false, snapshot: null, changedKeys: [] }
    }
    const next = new Map()
    for (const name of entries) {
      if (!name.endsWith(FILE_EXT)) continue
      if (isImmutableBlobKey(filenameToKey(name))) { next.set(name, 'immutable'); continue }
      try {
        const stat = fs.statSync(path.join(dataDir, name))
        next.set(name, stat.mtimeMs + ':' + stat.size)
      } catch {
        // File vanished between readdir and stat â€” treated as removed.
      }
    }
    return { reachable: true, snapshot: next, changedKeys: diffSnapshots(previousSnapshot, next) }
  }

  // Asynkron udgave til watch()-timeren: synkron scanning mod et langsomt
  // SMB-netværksdrev blokerede main-processens event-loop hvert 5. sekund â€”
  // og i Electron routes AL input (tastatur/mus) gennem main, så spil frøs
  // periodisk for input mens rendering kørte videre.
  async function scanDirectoryAsync(previousSnapshot) {
    let entries
    try {
      entries = await fs.promises.readdir(dataDir)
    } catch {
      return { reachable: false, snapshot: null, changedKeys: [] }
    }
    const next = new Map()
    const files = entries.filter(name => {
      if (!name.endsWith(FILE_EXT)) return false
      if (isImmutableBlobKey(filenameToKey(name))) { next.set(name, 'immutable'); return false }
      return true
    })
    let nextFile = 0
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT_WATCH_STATS, files.length) }, async () => {
      while (nextFile < files.length) {
        const name = files[nextFile++]
        try {
          const stat = await fs.promises.stat(path.join(dataDir, name))
          next.set(name, stat.mtimeMs + ':' + stat.size)
        } catch {
          // File vanished between readdir and stat - treated as removed.
        }
      }
    }))
    return { reachable: true, snapshot: next, changedKeys: diffSnapshots(previousSnapshot, next) }
  }

  function diffSnapshots(previousSnapshot, next) {
    const changedKeys = []
    for (const [name, stamp] of next) {
      if (previousSnapshot?.get(name) !== stamp) changedKeys.push(filenameToKey(name))
    }
    if (previousSnapshot) {
      for (const name of previousSnapshot.keys()) {
        if (!next.has(name)) changedKeys.push(filenameToKey(name))
      }
    }
    return changedKeys
  }

  /**
   * Polls the directory and invokes onChange(changedKeys: string[]) whenever
   * files were added, modified, or removed, and onConnectionChange(connected)
   * whenever dataDir goes from reachable to unreachable or back (e.g. a
   * network share disconnecting/reconnecting). Returns a stop function.
   * options: tal (legacy, synligt interval) eller objekt, se DEFAULT_WATCH_OPTIONS.
   */
  function watch(onChange, onConnectionChange, options) {
    const config = resolveWatchOptions(options)
    const asyncInitialScan = config.initialScan === 'async'
    // Mappens mtime maales FOER scanningen, saa en aendring under scanningen
    // giver en ny mtime ved naeste tick.
    let lastDirMtimeMs = null
    let snapshot = null
    // Asynkron foerste scan (watchere startet efter opstart, fx team-skift):
    // ingen synkron I/O mod M:; forbindelsen forbliver optimistisk indtil den er faerdig.
    let ready = !asyncInitialScan
    if (!asyncInitialScan) {
      try { lastDirMtimeMs = fs.statSync(dataDir).mtimeMs } catch { /* uopnaaelig: foerste tick scanner fuldt */ }
      // Første scan er synkron (sker ved opstart, før vinduet vises) så
      // isConnected() er retvisende med det samme.
      const initial = scanDirectory(null)
      snapshot = initial.snapshot
      connected = initial.reachable
      watching = true
    }
    let scanning = false
    let stopped = false
    let timer = null
    let lastFullScanAtMs = performance.now()
    let lastChangeScanAtMs = null
    let forceFull = false

    function schedule(delayMs) {
      if (stopped) return
      clearTimeout(timer)
      timer = setTimeout(tick, delayMs)
      timer.unref?.()
    }

    function setReachable(reachable) {
      if (reachable === connected) return
      connected = reachable
      // Efter en frakobling kan vi have misset aendringer: start paa en frisk.
      if (connected) readCache.clear()
      onConnectionChange?.(connected)
    }

    async function tick() {
      timer = null
      if (stopped || scanning || !ready) return // en igangvaerende scanning planlaegger selv naeste tick
      scanning = true
      try {
        let dirMtimeMs
        try {
          dirMtimeMs = (await fs.promises.stat(dataDir)).mtimeMs
        } catch {
          setReachable(false)
          return
        }
        if (stopped) return
        // Genforbundet: scan fuldt foer forbindelsen meldes tilbage.
        if (!connected) forceFull = true
        const nowMs = performance.now()
        const decision = decideWatchTick({ visible: watchVisible, dirMtimeMs, lastDirMtimeMs, nowMs, lastFullScanAtMs, lastChangeScanAtMs, forceFull }, config)
        if (decision !== 'full') return
        const changeTriggered = dirMtimeMs !== lastDirMtimeMs
        forceFull = false
        const result = await scanDirectoryAsync(snapshot)
        if (stopped) return
        setReachable(result.reachable)
        if (!result.reachable) return

        snapshot = result.snapshot
        lastDirMtimeMs = dirMtimeMs
        lastFullScanAtMs = nowMs
        // Gap'et gaelder kun efter en aendrings-scan der faktisk fandt noget: en ren
        // laasefil-bump maa ikke forsinke den rename der kommer lige efter.
        if (changeTriggered && result.changedKeys.length > 0) lastChangeScanAtMs = nowMs
        if (result.changedKeys.length > 0) {
          // Invalidate cache for changed keys to force fresh read on next get().
          for (const key of result.changedKeys) readCache.delete(key)
          onChange(result.changedKeys)
        }
      } finally {
        scanning = false
        schedule(watchVisible ? config.intervalMs : config.hiddenIntervalMs)
      }
    }

    const watcher = {
      visibilityChanged(visible) {
        if (visible) { forceFull = true; schedule(0) }
        else schedule(config.hiddenIntervalMs)
      },
    }
    activeWatchers.add(watcher)
    if (ready) {
      schedule(watchVisible ? config.intervalMs : config.hiddenIntervalMs)
    } else {
      (async () => {
        try { lastDirMtimeMs = (await fs.promises.stat(dataDir)).mtimeMs } catch { /* uopnaaelig: foerste tick scanner fuldt */ }
        const initial = await scanDirectoryAsync(null)
        if (stopped) return
        snapshot = initial.snapshot
        lastFullScanAtMs = performance.now()
        watching = true
        ready = true
        if (!initial.reachable) setReachable(false)
        schedule(watchVisible ? config.intervalMs : config.hiddenIntervalMs)
      })().catch(() => { if (!stopped) { ready = true; schedule(config.intervalMs) } })
    }

    return () => {
      watching = false
      stopped = true
      clearTimeout(timer)
      activeWatchers.delete(watcher)
    }
  }

  /** Skjult vindue: langsommere ticks. Synlig igen: fuld scanning med det samme. */
  function setWatchVisibility(visible) {
    const next = Boolean(visible)
    if (next === watchVisible) return
    watchVisible = next
    for (const watcher of activeWatchers) watcher.visibilityChanged(next)
  }

  function isConnected() {
    return connected
  }

  return { get, getAsync, peekCache, set, setAsync, delete: del, deleteAsync, keys, keysAsync, watch, setWatchVisibility, update, updateAsync, updateDetailed, updateDetailedAsync, mutate, mutateAsync, sweepStaleTempFilesAsync, statAsync, withLockedKeys, withLockedKeysAsync, invalidate: () => readCache.clear(), dumpAll, dumpAllAsync, dataDir, isConnected, scanDirectory, scanDirectoryAsync }
}

module.exports = { createStore, parseFileContents, keyToFilename, encryptPayload, decideWatchTick, whenWritesSettled, hasWritesInFlight: () => inFlightWrites.size > 0 }
