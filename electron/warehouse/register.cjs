// Warehouse Management (Optælling) inside the Hub: builds the services and registers every `warehouse:*` IPC channel.
// The person and team come from the Hub session (the open hub); data lives in "<team folder>\lagerstyring".
const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const { resolveWarehouseConfig } = require('./config.cjs')
const { warehouseUser, moduleUser } = require('./hubUser.cjs')
const { toolsForTeam, TOOL_IDS } = require('./tools.cjs')
const { createSapBridge, createCscriptRunner, WRITE_SYSTEMS } = require('./sapBridge.cjs')
const { createSapFetcher } = require('./sapFetch.cjs')
const { createPiDocWriter } = require('./sapPiDocs.cjs')
const { createSapViewer } = require('./sapShow.cjs')
const { createPiDocService } = require('./piDocService.cjs')
const { createWarehouseAssistant } = require('../assistantWarehouse.cjs')
const { createLocationsAssistant } = require('../assistantLocations.cjs')
const { createFixtureRunner } = require('./sapFixtures.cjs')
const { TEAMS, isAllowedTeam } = require('./teams.cjs')
const { createStore, keyToFilename, parseFileContents } = require('../store.cjs')
const { createStoreOpener } = require('./storeOpener.cjs')
const { createCountRepository } = require('./countRepository.cjs')
const { createCountService } = require('./countService.cjs')
const { createRoles, createRoleCache } = require('./roles.cjs')
const { createSapCheckService } = require('./sapCheckService.cjs')
const { createTimeclockService } = require('./timeclockService.cjs')
const { createSoftwareloadService } = require('./softwareload/softwareloadService.cjs')
const { createSoftwareloadSap } = require('./softwareload/softwareloadSap.cjs')
const { createOutlookDrafter, createFakeDrafter } = require('./outlookDraft.cjs')
const { createLocalCache } = require('./localCache.cjs')
const { findNewestPlacementSheet, readPlacementSheet } = require('./core/placements.cjs')
const { readSerialFile } = require('./importFile.cjs')
const { putOnClipboard } = require('./clipboardText.cjs')
const { createMaterialCatalog, withLearning } = require('./locations/catalog.cjs')
const { createLocationRepository } = require('./locations/repository.cjs')
const { createLocationService } = require('./locations/service.cjs')
const { createLayoutService } = require('./locations/layoutService.cjs')
const { createOutbox, QUEUED_METHODS } = require('./locations/outbox.cjs')
const { registerFinland } = require('./finland/register.cjs')
const { writeReport, writeStatusReport, writeSapCheckReport, writeSerialExport, writeMatdocSplitExport } = require('./report.cjs')

const DATA_FOLDER = 'lagerstyring'
const SHARED_FOLDER = '_lagerstyring'
const USERS_TTL_MS = 30000
const ASSISTANT_ROLE_LIMIT_MS = 1000
const CODE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/
const STORAGE_ERRORS = new Set(['ENOENT', 'EIO', 'EBUSY', 'ETIMEDOUT', 'EACCES', 'EPERM', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNRESET', 'EAGAIN', 'UNKNOWN'])

function codeError(code) {
  return Object.assign(new Error(code), { code })
}

/** A confirmed list from the window (DOC_STOCK_MISSING, PIDOC_ZERO_CONFIRM): strings only, bounded. */
function confirmedList(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length <= 80).slice(0, 2000) : []
}

/**
 * The serials confirmed for APPROVAL_FOUND_ELSEWHERE: a material can miss thousands, and a list cut short would be refused
 * again every time. Bounded by what a serial can be (at most 40 characters) and 20000 of them.
 */
function confirmedSerials(value) {
  return Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length <= 40).slice(0, 20000) : []
}

function isUnder(file, root) {
  if (typeof file !== 'string' || !file || typeof root !== 'string' || !root) return false
  const relative = path.relative(path.resolve(root), path.resolve(file))
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
}

/** A file error is M: being away; a missing file only when it was looked for on M: (not an SAP export in the temp folder). */
function isStorageFailure(error, root) {
  if (!STORAGE_ERRORS.has(error?.code)) return false
  return error.code !== 'ENOENT' || isUnder(error.path, root)
}

/**
 * IPC errors carry "CODE" or "CODE: Danish detail"; internal details (paths, stacks) never reach the window. Node's own
 * codes (ERR_*) are not ours, so they are an unexpected error.
 */
function toIpcError(error, root) {
  const own = typeof error?.code === 'string' && CODE.test(error.code) && !error.code.startsWith('ERR_')
  const code = own ? error.code : isStorageFailure(error, root) ? 'STORAGE_UNAVAILABLE' : 'UNEXPECTED_ERROR'
  if (code === 'UNEXPECTED_ERROR' || code === 'STORAGE_UNAVAILABLE') console.error('Lagerstyring: request failed', error)
  const detail = !['UNEXPECTED_ERROR', 'STORAGE_UNAVAILABLE'].includes(code) && error.message && error.message !== code ? String(error.message).replace(new RegExp(`^${code}:\\s*`), '') : ''
  return new Error(detail ? `${code}: ${detail}` : code)
}

function loadDeviceId(dir) {
  const file = path.join(dir, 'device-id')
  try {
    const value = fs.readFileSync(file, 'utf8').trim()
    if (/^[a-f0-9]{16,64}$/.test(value)) return value
  } catch {}
  const value = crypto.randomBytes(12).toString('hex')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(file, value)
  return value
}

/**
 * @param {object} deps
 * @param {{ handle(channel: string, listener: Function): void }} deps.ipcMain Hub's secured IPC (trusted window + session)
 * @param {(event) => Promise<object>} deps.currentActor authService.currentAsync(event.sender.id)
 * @param {(teamId: string) => Promise<object>} deps.teamUsers the team's public users (no secrets)
 * @param {(teamId: string) => string} deps.teamDir the registered folder of a team in the platform root
 * @param {() => string} deps.platformRoot
 * @param {ReturnType<import('../ipcArrivals.cjs')['createArrivalOrder']>} [deps.arrivals] the order IPC calls arrived in (main.cjs)
 * @param {object} [deps.outboxOptions] timing of the local queue (tests)
 * @param {() => boolean} [deps.storageConnected] false while M: is away (also when the Hub started on its local folder)
 * @param {object} [deps.finlandDeps] Finlandsforsendelser's Excel, SAP list, clock and tracking windows (tests)
 */
function registerWarehouse({ ipcMain, currentActor, teamUsers, teamDir, platformRoot, userDataDir, electron, broadcast, isPackaged, configDirs = [], scriptsDir = __dirname, env = process.env, preparedFiles = null, arrivals = null, outboxOptions = {}, storageConnected = () => true, finlandDeps = {} }) {
  const { clipboard, dialog, shell, BrowserWindow } = electron
  const config = resolveWarehouseConfig({ env, configDirs })
  const localDir = path.join(userDataDir, 'warehouse')
  const unpacked = dir => dir.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
  const sapExpected = { system: config.sapSystem, client: '100' }
  const fixturesDir = !isPackaged && env.TCD_HUB_SAP_FIXTURES_DIR ? path.resolve(env.TCD_HUB_SAP_FIXTURES_DIR) : null
  const runScript = fixturesDir
    ? createFixtureRunner(fixturesDir, { readClipboard: () => clipboard.readText(), system: config.sapSystem })
    : createCscriptRunner({ scriptDir: unpacked(path.join(scriptsDir, 'sap')), system: config.sapSystem, client: sapExpected.client })
  const sap = createSapBridge({ runScript, expected: sapExpected })
  const fetcher = createSapFetcher({ bridge: sap, runScript, clipboard, expected: sapExpected })
  const emit = (channel, payload) => broadcast(`warehouse:${channel}`, payload)

  // A hub with at least one tool keeps its data in "<team folder>\lagerstyring"; the four warehouse tools' channels still
  // refuse every team but TCD and TRR before they get here (serviceUser).
  const dataDirOf = team => {
    if (!toolsForTeam(team).length) throw codeError('WAREHOUSE_TEAM_NOT_ALLOWED')
    return path.join(teamDir(team), DATA_FOLDER)
  }
  // A store on M: is opened asynchronously (fs.promises.mkdir, never mkdirSync on the main thread) and a folder that could
  // not be made is not tried again for 5 s (storeOpener.cjs: `opener.open(dir)` resolves the store). Services get a
  // handle (`storeFor`) whose methods wait for the open, so a hanging M: never freezes the Hub.
  const opener = createStoreOpener({ createStore, preparedFiles })
  const storeAt = dir => opener.handle(dir)
  const storeFor = team => storeAt(dataDirOf(team))
  // Another hub's folder read without opening its store, so no folder is ever made there (cf. peekRules). A store this
  // Hub has open already is read through as usual; a missing file is no value, like getAsync.
  const peekStore = dir => opener.opened(dir) || {
    getAsync: async key => {
      try {
        return parseFileContents(await fs.promises.readFile(path.join(dir, keyToFilename(key)), 'utf8'))
      } catch (error) {
        if (error?.code === 'ENOENT') return undefined
        console.warn('Lagerstyring: could not read another hub', dir, error?.code)
        throw error
      }
    },
  }
  const reportsDir = team => path.resolve(dataDirOf(team), 'rapporter')
  // The platform root may not be known yet when this runs, so a shared store's folder is looked up on each use. Every
  // method is forwarded to the real store, so a service can never call one that a hand-written wrapper forgot.
  const sharedStore = opener.lazy(() => path.join(platformRoot(), SHARED_FOLDER))

  // SAP descriptions are learned from every MB52 fetch and material document lookup (Placeringer shows them).
  const catalog = createMaterialCatalog({ sharedStore, fetcher })
  const learningFetcher = withLearning(fetcher, catalog)

  const countRepo = createCountRepository({ storeFor })
  // Every call looks up the person's name; the team's user list changes rarely. An older list is used at once while it
  // is read again in the background, so a slow M: never holds a call (or the next action's write-ahead) up; only the
  // very first read waits. It is not a rights check, so unlike the role below it has no hard age limit.
  const usersCache = new Map()
  function readUsers(team) {
    const entry = usersCache.get(team) || {}
    if (entry.pending) return entry.pending
    const pending = Promise.resolve().then(() => teamUsers(team)).then(found => {
      const value = found || {}
      usersCache.set(team, { at: Date.now(), value })
      return value
    }, error => {
      const current = usersCache.get(team)
      if (current?.pending === pending) delete current.pending
      throw error
    })
    usersCache.set(team, { ...entry, pending })
    return pending
  }
  const cachedUsers = async team => {
    const hit = usersCache.get(team)
    if (hit?.value === undefined) return readUsers(team)
    if (Date.now() - hit.at >= USERS_TTL_MS) readUsers(team).catch(() => {})
    return hit.value
  }
  const counts = createCountService({
    repo: countRepo,
    storeFor,
    fetcher: learningFetcher,
    placementSource: {
      load: async () => {
        const file = await findNewestPlacementSheet(config.placementsDir)
        if (!file) throw codeError('PLACEMENTS_NOT_FOUND')
        return readPlacementSheet(file)
      },
    },
    journalsDir: path.join(localDir, 'journals'),
    reportWriter: {
      count: (team, data) => writeReport(data, reportsDir(team)),
      status: (team, data) => writeStatusReport(data, reportsDir(team)),
    },
    localCache: createLocalCache(path.join(localDir, 'cache')),
    deviceId: loadDeviceId(localDir),
    emit,
    // Another team's storage rules (for "correct location" suggestions): read the file only, never create folders.
    peekRules: async team => {
      try {
        return parseFileContents(await fs.promises.readFile(path.join(dataDirOf(team), keyToFilename('lagerregler')), 'utf8')) || {}
      } catch {
        return {}
      }
    },
  })
  const listTeamUsers = async team => Object.entries(await cachedUsers(team))
    .filter(([, user]) => user && (!user.status || user.status === 'approved'))
    .map(([key, user]) => ({ email: String(user.email || key).trim().toLowerCase(), fullName: user.fullName || user.email || key, role: user.role === 'manager' || user.role === 'admin' || user.isManager ? 'manager' : 'user' }))
  const roles = createRoles({ storeFor, listTeamUsers })
  // The CountPoint role is cached 30 s like the user list, but fails closed: never older than 60 s (roles.cjs).
  // Date.now is read per call, so tests can move the clock.
  const roleCache = createRoleCache({ roleOf: user => roles.roleOf(user, { unthrottled: true }), now: () => Date.now() })
  const cachedRoleOf = user => roleCache.roleOf(user)
  const dropRoles = () => roleCache.drop()
  const piDocs = createPiDocService({
    counts, repo: countRepo, roles, system: config.sapSystem, writeEnabled: WRITE_SYSTEMS.includes(config.sapSystem), writer: createPiDocWriter({ bridge: sap, runScript, clipboard, system: config.sapSystem, expected: sapExpected }),
    // What a PI script did is written here before M:, so a drive that fails right after SAP changed never loses it.
    journalDir: path.join(localDir, 'pidoc-journal'),
  })
  const sapViewer = createSapViewer({ bridge: sap, runScript })
  // Placeringer: one store per hub in <team>/lagerstyring/placeringer; the placement sheet is only read by the import.
  const locationRepo = createLocationRepository({ storeFor: team => storeAt(path.join(dataDirOf(team), 'placeringer')), newId: () => crypto.randomUUID() })
  const locations = createLocationService({
    repo: locationRepo,
    catalog,
    fetcher: learningFetcher,
    sheetSource: { find: () => findNewestPlacementSheet(config.placementsDir) },
    isLocationAdmin: user => roles.isLocationAdmin(user),
    newId: () => crypto.randomUUID(),
  })
  // Tegningen shares the places' store: a publish writes the drawing and the places in one transaction.
  const layouts = createLayoutService({ repo: locationRepo, locations })
  // Stempelkort: one store per hub in <team>/lagerstyring/stempelkort; times are only read back by managers.
  // A person in TCD and TRR can run Stempelkort in one hub and Softwareload in the other: each refuses to start or
  // resume while the other counts time in another hub the person belongs to (read only, never creating a folder there).
  const timeclock = createTimeclockService({
    storeFor: team => storeAt(path.join(dataDirOf(team), 'stempelkort')),
    peekFor: team => peekStore(path.join(dataDirOf(team), 'stempelkort')),
    softwareloadElsewhere: user => softwareload.runningElsewhere(user),
  })
  // Softwareload: own tasks in <team>/lagerstyring/softwareload; the search index is shared by TCD and TRR and opened
  // lazily like the shared store above.
  const softwareload = createSoftwareloadService({
    storeFor: team => storeAt(path.join(dataDirOf(team), 'softwareload')),
    peekFor: team => peekStore(path.join(dataDirOf(team), 'softwareload')),
    indexStore: opener.lazy(() => path.join(platformRoot(), SHARED_FOLDER, 'softwareload')),
    sap: createSoftwareloadSap({ bridge: sap, runScript, clipboard, system: config.sapSystem, expected: sapExpected }),
    timeclock,
    matdocs: args => learningFetcher.fetchMatdoc(args),
    // A SAP document is written here before M:, so a drive that fails right after SAP posted never loses it.
    journalDir: path.join(localDir, 'softwareload-journal'),
  })
  const fakeOutlookDir = !isPackaged && env.TCD_HUB_OUTLOOK_FAKE_DIR ? path.resolve(env.TCD_HUB_OUTLOOK_FAKE_DIR) : null
  const sapChecks = createSapCheckService({
    sharedStore,
    storeFor,
    fetcher: learningFetcher,
    roles,
    reportWriter: { sapCheck: (team, data) => writeSapCheckReport(data, reportsDir(team)) },
    drafter: fakeOutlookDir ? createFakeDrafter(fakeOutlookDir) : createOutlookDrafter({ scriptPath: unpacked(path.join(scriptsDir, 'outlook', 'draft.vbs')) }),
    emit,
  })
  async function reportFile(team, file) {
    const name = String(file || '')
    const target = path.isAbsolute(name) ? path.resolve(name) : path.resolve(reportsDir(team), name)
    if (path.dirname(target).toLowerCase() !== reportsDir(team).toLowerCase() || path.extname(target).toLowerCase() !== '.xlsx') throw codeError('REPORT_NOT_FOUND')
    if (!(await fs.promises.access(target).then(() => true, () => false))) throw codeError('REPORT_NOT_FOUND')
    return target
  }

  /**
   * A status manager (appointed in Optælling) acts as a manager everywhere; marked so only real managers grant that role.
   * An Optælling admin is marked `countAdmin` (may fetch the SAP stock of the day for the count document).
   */
  async function serviceUser(event) {
    const actor = await currentActor(event)
    const user = warehouseUser(actor, isAllowedTeam(actor?.activeTeam?.teamId) ? await cachedUsers(actor.activeTeam.teamId).catch(() => ({})) : {})
    if (user.role !== 'user') return user
    const role = await cachedRoleOf(user).catch(() => 'user')
    if (role === 'status-manager') return { ...user, role: 'manager', statusManager: true }
    return role === 'admin' ? { ...user, countAdmin: true } : user
  }
  const channels = []
  // SAP channels wait for SAP (and the user's F8) by design, and Finlandsforsendelser's sheet jobs wait for Excel (and
  // SAP) and its status jobs for nShift; everything else should answer within a few seconds.
  const SLOW_CALL_MS = 2000
  const waitsForSap = channel => /^(sap|pidocs|sap-check):|^counts:(preview|matdoc-lookup|team-matdoc-lookup|refetch-preview|refetch-apply|doc-fetch)$|^locations:(preview-import|lookup-document)$|^softwareload:(preview|finish|continue|pending-preview|kif-preview|kif-move)$|^finland:(load|load-sheet|write-day|fix-review|save-followup|add-manual-row|delete-not-sent-row|fetch-status|test-nshift)$/.test(channel)
  const handle = (channel, fn) => {
    channels.push(channel)
    ipcMain.handle(`warehouse:${channel}`, async (event, payload) => {
      const startedAt = Date.now()
      let userMs = 0
      try {
        const user = await serviceUser(event)
        userMs = Date.now() - startedAt
        return await fn(user, payload && typeof payload === 'object' ? payload : {}, event)
      } catch (error) {
        let root = ''
        try { root = platformRoot() } catch {}
        throw toIpcError(error, root)
      } finally {
        const elapsedMs = Date.now() - startedAt
        if (elapsedMs >= SLOW_CALL_MS && !waitsForSap(channel)) console.warn(`Lagerstyring: LANGSOM ${channel} ${elapsedMs} ms (heraf bruger ${userMs} ms)`)
      }
    })
  }
  /** The Hub person for a channel open to every team (moduleUser); the team's users are only read for a well-formed hub. */
  async function toolUser(event) {
    const actor = await currentActor(event)
    const { team } = moduleUser(actor, {})
    return moduleUser(actor, await cachedUsers(team).catch(() => ({})))
  }
  /**
   * A channel of one or more tools: open to every team that has at least one of `tools` (an empty list: every team),
   * others get WAREHOUSE_TOOL_NOT_ALLOWED. Same errors and slow-call log as `handle`.
   */
  const handleTool = (tools, channel, fn) => {
    channels.push(channel)
    ipcMain.handle(`warehouse:${channel}`, async (event, payload) => {
      const startedAt = Date.now()
      let userMs = 0
      try {
        const user = await toolUser(event)
        if (tools.length && !tools.some(tool => user.tools.includes(tool))) throw codeError('WAREHOUSE_TOOL_NOT_ALLOWED')
        userMs = Date.now() - startedAt
        return await fn(user, payload && typeof payload === 'object' ? payload : {}, event)
      } catch (error) {
        let root = ''
        try { root = platformRoot() } catch {}
        throw toIpcError(error, root)
      } finally {
        const elapsedMs = Date.now() - startedAt
        if (elapsedMs >= SLOW_CALL_MS && !waitsForSap(channel)) console.warn(`Lagerstyring: LANGSOM ${channel} ${elapsedMs} ms (heraf bruger ${userMs} ms)`)
      }
    })
  }

  // Every team opens the module. In TCD and TRR the role is Optælling's, as on the warehouse channels (serviceUser): a
  // status manager is a manager, read through the same role cache.
  handleTool([], 'me', async user => {
    const counting = isAllowedTeam(user.team)
    const role = counting && user.role === 'user' ? await cachedRoleOf(user).catch(() => 'user') : null
    return {
      email: user.email,
      fullName: user.fullName,
      role: role === 'status-manager' ? 'manager' : user.role,
      team: user.team,
      storageLocations: counting ? [...TEAMS[user.team].storageLocations] : [],
      tools: user.tools,
      // Administration in the module: the plain Hub role only, an Optælling status manager does not administer it.
      canAdminister: user.role === 'manager' || user.role === 'creator',
    }
  })
  // What waits for someone in a count changed through this PC: the Hub's bell reads its count notifications again at once.
  const noticing = fn => async (user, p, event) => {
    const result = await fn(user, p, event)
    emit('counts:changed', { team: user.team })
    return result
  }
  // Copies people paste into SAP by hand. Electron 44 resolves even when Windows refuses the clipboard, so the text is read
  // back; a refusal (or an error) is CLIPBOARD_REFUSED, never "copied" with the previous value still on the clipboard.
  const copyForPerson = async text => {
    const placed = await putOnClipboard(clipboard, text).catch(error => { console.error('Lagerstyring: clipboard write failed', error?.message || error); return false })
    if (!placed) throw codeError('CLIPBOARD_REFUSED')
  }
  // The window has no clipboard permission; text copies go through here, plain text only and size-limited.
  handle('clipboard:write', async (user, p) => {
    if (typeof p.text !== 'string' || p.text.length > 2_000_000) throw codeError('CLIPBOARD_INVALID')
    await copyForPerson(p.text)
    return { ok: true }
  })
  handleTool(['counts', 'locations', 'softwareload', 'finland'], 'sap:status', async (user, p) => ({ ...(await sap.status({ fresh: p.fresh === true })), expectedSystem: config.sapSystem }))
  handle('statuses:overview', user => counts.statusOverview(user))
  handle('statuses:active-progress', user => counts.activeProgress(user))
  handle('statuses:start', (user, p) => counts.startStatus(user, { year: p.year, quarter: p.quarter, name: p.name }))
  handle('statuses:checklist', (user, p) => counts.statusChecklist(user, p.id))
  handle('statuses:lock', (user, p) => counts.lockStatus(user, p.id, { language: p.language }))
  handle('statuses:unlock', (user, p) => counts.unlockStatus(user, p.id, { reason: p.reason }))
  handle('statuses:delete', (user, p) => counts.deleteStatus(user, p.id))
  handle('statuses:archive', (user, p) => counts.statusArchive(user, p.id))
  // Display only. Documents from before the system was stored on them belong to the configured system.
  handle('sap:show-doc', (user, p) => sapViewer.show({ system: p.system || config.sapSystem, kind: p.kind, docNo: p.docNo, year: p.year }))
  handle('counts:list', user => counts.listCounts(user))
  handle('counts:preview', (user, p) => counts.preview(user, { scope: p.scope, exclusions: Array.isArray(p.exclusions) ? p.exclusions : [] }))
  handle('counts:create', (user, p) => counts.createCount(user, { token: p.token, name: p.name }))
  handle('counts:open', (user, p) => counts.openCount(user, p.id))
  handle('counts:state', (user, p) => counts.getState(user, p.id))
  handle('counts:serials', (user, p) => counts.listSerials(user, p.id, { kind: p.kind, query: p.query, limit: p.limit }))
  handle('counts:material-serials', (user, p) => counts.materialSerials(user, p.id, { material: p.material, query: p.query, limit: p.limit }))
  handle('counts:scan', (user, p) => counts.scan(user, p.id, { serial: p.serial, place: p.place }))
  handle('counts:undo', (user, p) => counts.undo(user, p.id, { eventId: p.eventId }))
  handle('counts:remove-serial', (user, p) => counts.removeSerial(user, p.id, { serial: p.serial }))
  handle('counts:save-line', (user, p) => counts.saveLine(user, p.id, p.line && typeof p.line === 'object' ? p.line : {}))
  handle('counts:delete-line', (user, p) => counts.deleteLine(user, p.id, { lineId: p.lineId }))
  handle('counts:import', (user, p) => counts.importSerials(user, p.id, { text: p.text, serials: p.serials, place: p.place, document: p.document || null, dryRun: p.dryRun !== false }))
  handle('counts:matdoc-lookup', (user, p) => counts.lookupMatdoc(user, p.id, { document: p.document }))
  handle('counts:team-matdoc-lookup', (user, p) => counts.lookupTeamMatdoc(user, { document: p.document }))
  handle('counts:team-matdoc-import', (user, p) => counts.importTeamMatdoc(user, { document: p.document, place: p.place, serials: p.serials, countId: p.countId }))
  handle('counts:team-matdoc-export', async (user, p) => {
    const file = await writeMatdocSplitExport({ ...(await counts.teamMatdocExport(user, { document: p.document, serials: p.serials })), language: p.language === 'en' ? 'en' : 'da' }, reportsDir(user.team))
    return { file, name: path.basename(file) }
  })
  handle('counts:import-file', async (user, p, event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title: p.title || 'Vælg fil med serienumre', properties: ['openFile'], filters: [{ name: 'Excel, CSV, txt', extensions: ['xlsx', 'xlsm', 'csv', 'txt'] }] })
    if (result.canceled || !result.filePaths[0]) return null
    return readSerialFile(result.filePaths[0])
  })
  handle('counts:request-join', noticing((user, p) => counts.requestJoin(user, p.id)))
  handle('counts:decide-member', noticing((user, p) => counts.decideMember(user, p.id, { email: p.email, approve: p.approve === true })))
  handle('counts:notifications', user => counts.notifications(user))
  handle('counts:claim', (user, p) => counts.claimArea(user, p.id, { area: p.area }))
  handle('counts:release', (user, p) => counts.releaseArea(user, p.id, { area: p.area }))
  handle('counts:close', noticing((user, p) => counts.closeCount(user, p.id)))
  handle('counts:reopen', noticing((user, p) => counts.reopenCount(user, p.id)))
  handle('counts:delete', noticing((user, p) => counts.deleteCount(user, p.id)))
  handle('counts:refetch-preview', (user, p) => counts.previewRefetch(user, p.id))
  handle('counts:refetch-apply', (user, p) => counts.applyRefetch(user, p.id, { token: p.token }))
  handle('counts:approval', noticing((user, p) => counts.setApproval(user, p.id, { material: p.material, status: p.status, comment: p.comment, confirmFoundElsewhere: confirmedSerials(p.confirmFoundElsewhere) })))
  handle('counts:unpost', noticing((user, p) => counts.undoPosted(user, p.id, { material: p.material, reason: p.reason })))
  handle('counts:approve-clean', noticing((user, p) => counts.approveAllWithoutDifference(user, p.id, { confirmFoundElsewhere: confirmedSerials(p.confirmFoundElsewhere) })))
  handle('counts:material-lock', (user, p) => counts.lockMaterial(user, p.id, { material: p.material }))
  handle('counts:material-request', (user, p) => counts.requestMaterial(user, p.id, { material: p.material }))
  handle('counts:material-answer', (user, p) => counts.answerMaterialRequest(user, p.id, { material: p.material, email: p.email, allow: p.allow === true }))
  handle('counts:material-release', (user, p) => counts.releaseMaterial(user, p.id, { material: p.material }))
  handle('counts:material-submit', noticing((user, p) => counts.submitMaterial(user, p.id, { material: p.material, comment: p.comment, acceptDiff: p.acceptDiff === true })))
  handle('counts:flush', (user, p) => counts.flush(user, p.id))
  handle('counts:report', async (user, p) => {
    const file = await writeReport({ ...(await counts.reportData(user, p.id)), language: p.language === 'en' ? 'en' : 'da' }, reportsDir(user.team))
    return { file, name: path.basename(file) }
  })
  handle('counts:serial-export', async (user, p) => {
    const file = await writeSerialExport({ ...(await counts.serialExport(user, p.id, { material: p.material })), language: p.language === 'en' ? 'en' : 'da' }, reportsDir(user.team))
    return { file, name: path.basename(file) }
  })
  handle('counts:open-report', async (user, p) => {
    const failure = await shell.openPath(await reportFile(user.team, p.file))
    if (failure) throw codeError('REPORT_OPEN_FAILED')
    return { ok: true }
  })
  handle('counts:show-report', async (user, p) => {
    shell.showItemInFolder(await reportFile(user.team, p.file))
    return { ok: true }
  })
  handle('rules:get', user => counts.getRules(user))
  handle('rules:set', (user, p) => counts.setRule(user, { sloc: p.sloc, kinds: p.kinds }))
  handle('serial-rules:get', user => counts.serialRules(user))
  handle('serial-rules:set', (user, p) => counts.setSerialRule(user, { material: p.material, unrestricted: p.unrestricted === true }))
  handle('counts:copy-serials', async (user, p) => {
    const result = await counts.copySerials(user, p.id, { material: p.material, sloc: p.sloc, stockType: p.stockType, forDoc: p.forDoc === true })
    if (result.serials.length) await copyForPerson(result.serials.join('\r\n'))
    return { long: result.long, total: result.total, withoutLong: result.withoutLong.slice(0, 200), withoutLongTotal: result.withoutLong.length, lookedUp: result.lookedUp }
  })
  handle('placements:save', (user, p) => counts.savePlacement(user, { name: p.name, area: p.area, type: p.type }))
  handle('counts:doc', (user, p) => counts.countDoc(user, p.id))
  handle('counts:doc-fetch', (user, p) => counts.fetchDocStock(user, p.id, { confirmMissing: confirmedList(p.confirmMissing) }))
  handle('pidocs:list', (user, p) => piDocs.list(user, p.id))
  handle('pidocs:create', (user, p) => piDocs.create(user, p.id, { materials: Array.isArray(p.materials) ? p.materials : [], sloc: p.sloc, stockType: p.stockType }))
  handle('pidocs:print', (user, p) => piDocs.print(user, p.id, p.docId))
  handle('pidocs:count', (user, p) => piDocs.count(user, p.id, p.docId, { confirmZero: confirmedList(p.confirmZero), confirmMissing: confirmedList(p.confirmMissing) }))
  handle('pidocs:post', (user, p) => piDocs.post(user, p.id, Array.isArray(p.docIds) ? p.docIds : [], {
    confirmSerialLines: p.confirmSerialLines && typeof p.confirmSerialLines === 'object' ? { docIds: confirmedList(p.confirmSerialLines.docIds), reason: typeof p.confirmSerialLines.reason === 'string' ? p.confirmSerialLines.reason.slice(0, 300) : '' } : null,
  }))
  handle('pidocs:delete', (user, p) => piDocs.remove(user, p.id, p.docId))
  handle('pidocs:resolve', (user, p) => piDocs.resolve(user, p.id, p.docId, { outcome: p.outcome, docNo: typeof p.docNo === 'string' ? p.docNo : '', reason: typeof p.reason === 'string' ? p.reason : '' }))
  handle('pidocs:check', (user, p) => piDocs.check(user, p.id, p.docId))
  handle('pidocs:status', (user, p) => piDocs.status(user, p.id, p.docId))
  handle('pidocs:apply-sap-status', (user, p) => piDocs.applySapStatus(user, p.id, p.docId, p.expected))
  handle('roles:me', async user => ({ role: await roles.roleOf(user), locationAdmin: await roles.isLocationAdmin(user) }))
  handle('roles:list', user => roles.list(user))
  handle('roles:set-admin', async (user, p) => { try { return await roles.setAdmin(user, { email: p.email, admin: p.admin === true }) } finally { dropRoles() } })
  handle('roles:set-role', async (user, p) => { try { return await roles.setRole(user, { email: p.email, role: p.role }) } finally { dropRoles() } })
  handle('roles:set-location-admin', (user, p) => roles.setLocationAdmin(user, { email: p.email, admin: p.admin === true }))
  // Arbejdsværktøjer's admin page: the open hub's users with the roles of its own tools, for Hub managers only.
  handleTool(TOOL_IDS, 'admin:roles', user => {
    if (user.role !== 'manager' && user.role !== 'creator') throw codeError('MANAGER_ONLY')
    return roles.toolRoles(user, user.tools)
  })
  handleTool(['finland'], 'admin:set-finland-admin', (user, p) => roles.setFinlandAdmin(user, { email: p.email, admin: p.admin === true }))
  // Finlandsforsendelser (BPO and TCD): the sheet "Ordre sendt til Finland fra Danmark", ZMS_CONS_INFO and tracking.
  const finland = registerFinland({
    handleTool, sap, runScript, opener, platformRoot, roles, copyForPerson, unpacked, scriptsDir,
    sapSystem: config.sapSystem, userDataDir, storageConnected, deps: finlandDeps,
  })
  handle('sap-check:overview', user => sapChecks.overview(user))
  handle('sap-check:latest', user => sapChecks.latest(user))
  handle('sap-check:run', (user, p) => sapChecks.run(user, { scope: p.scope }))
  handle('sap-check:settings', (user, p) => sapChecks.setSettings(user, { to: p.to, cc: p.cc, language: p.language }))
  handle('sap-check:mail', (user, p) => sapChecks.createMail(user, { id: p.id, mode: p.mode, language: p.language, scope: p.scope, to: typeof p.to === 'string' ? p.to : undefined, cc: typeof p.cc === 'string' ? p.cc : undefined }))

  // Stempelkort: own clock for everyone; registrations, corrections and statistics for managers only.
  handle('timeclock:status', user => timeclock.status(user))
  // Stempelkort and a softwareload task never count the same time: starting or resuming the clock pauses the running task.
  // The answer says so (`pausedSoftwareload`), or that the pause failed and both clocks run (`softwareloadPauseFailed`).
  const withSoftwareloadPaused = async (user, clock) => {
    const paused = await softwareload.pauseIfRunning(user)
    return paused?.failed ? { ...clock, pausedSoftwareload: null, softwareloadPauseFailed: true } : { ...clock, pausedSoftwareload: paused }
  }
  handle('timeclock:start', async (user, p) => {
    const started = await timeclock.start(user, { taskId: p.taskId, taskName: p.taskName, taskColor: p.taskColor, switchTask: p.switchTask === true })
    return withSoftwareloadPaused(user, started)
  })
  handle('timeclock:pause', user => timeclock.pause(user))
  handle('timeclock:resume', async user => withSoftwareloadPaused(user, await timeclock.resume(user)))
  handle('timeclock:stop', (user, p) => timeclock.stop(user, { endAt: typeof p.endAt === 'number' ? p.endAt : undefined }))
  handle('timeclock:cancel', user => timeclock.cancel(user))
  handle('timeclock:entries', (user, p) => timeclock.entries(user, { from: p.from, to: p.to }))
  handle('timeclock:update-entry', (user, p) => timeclock.updateEntry(user, { email: p.email, id: p.id, startedAt: p.startedAt, endedAt: p.endedAt, ...(p.taskId !== undefined ? { taskId: p.taskId, taskName: p.taskName, taskColor: p.taskColor } : {}) }))
  handle('timeclock:delete-entry', (user, p) => timeclock.deleteEntry(user, { email: p.email, id: p.id }))

  // Softwareload: the own running task, then the moves in SAP. Every window hears the progress and shows only its own.
  const softwareloadProgress = user => progress => emit('softwareload-progress', { email: user.email, ...progress })
  handle('softwareload:status', user => softwareload.status(user))
  handle('softwareload:start', (user, p) => softwareload.start(user, { type: p.type, kif: p.kif === true, target: p.target, version: p.version }))
  handle('softwareload:edit', (user, p) => softwareload.edit(user, { type: p.type, kif: p.kif === true, target: p.target, version: p.version, taskId: p.taskId }))
  handle('softwareload:scan', (user, p) => softwareload.scan(user, { serial: p.serial, taskId: p.taskId }))
  handle('softwareload:unscan', (user, p) => softwareload.unscan(user, { serial: p.serial, taskId: p.taskId }))
  handle('softwareload:mark-failed', (user, p) => softwareload.markFailed(user, { serial: p.serial, note: p.note }))
  handle('softwareload:unmark-failed', (user, p) => softwareload.unmarkFailed(user, { serial: p.serial }))
  handle('softwareload:pause', user => softwareload.pause(user))
  handle('softwareload:resume', user => softwareload.resume(user))
  handle('softwareload:cancel', user => softwareload.cancel(user))
  handle('softwareload:versions', user => softwareload.versions(user))
  handle('softwareload:preview', user => softwareload.preview(user))
  // Finishing names the task, the choices and the SAP steps (`planned`) the user confirmed in the preview; a task edited
  // since is refused, and a plan SAP no longer gives moves nothing. After
  // 10 hours `endAt` says when the work really stopped, as in Stempelkort.
  handle('softwareload:finish', (user, p) => softwareload.finish(user, {
    taskId: p.taskId,
    choice: { type: p.choice?.type, kif: p.choice?.kif, target: p.choice?.target, version: p.choice?.version },
    endAt: typeof p.endAt === 'number' ? p.endAt : undefined,
    planned: p.planned,
    onProgress: softwareloadProgress(user),
  }))
  handle('softwareload:continue', (user, p) => softwareload.continueFinish(user, { taskId: p.taskId, planned: p.planned, onProgress: softwareloadProgress(user) }))
  // "Stop tiden nu, flyt i SAP senere": the time stops without SAP; the moves wait under Venter på SAP, whose
  // "Fortsæt i SAP" shows the plan from `pending-preview` and moves only the confirmed one (`planned`).
  handle('softwareload:stop', (user, p) => softwareload.stop(user, {
    taskId: p.taskId,
    choice: { type: p.choice?.type, kif: p.choice?.kif, target: p.choice?.target, version: p.choice?.version },
    endAt: typeof p.endAt === 'number' ? p.endAt : undefined,
  }))
  handle('softwareload:pending-preview', (user, p) => softwareload.pendingPreview(user, { taskId: p.taskId }))
  handle('softwareload:abandon', (user, p) => softwareload.abandon(user, { taskId: p.taskId, reason: p.reason }))
  handle('softwareload:kif-preview', (user, p) => softwareload.kifPreview(user, { serials: p.serials, document: p.document }))
  handle('softwareload:kif-move', (user, p) => softwareload.kifMove(user, { serials: p.serials, document: p.document, planned: p.planned }, { onProgress: softwareloadProgress(user) }))
  handle('softwareload:search', (user, p) => softwareload.search(user, { serial: p.serial }))
  handle('softwareload:tasks', (user, p) => softwareload.tasks(user, { from: p.from, to: p.to }))
  handle('softwareload:comments', (user, p) => softwareload.comments(user, { from: p.from, to: p.to }))
  handle('softwareload:add-comment', (user, p) => softwareload.addComment(user, { from: p.from, to: p.to, material: p.material, version: p.version, text: p.text }))
  handle('softwareload:update-comment', (user, p) => softwareload.updateComment(user, { id: p.id, from: p.from, to: p.to, material: p.material, version: p.version, text: p.text }))
  handle('softwareload:delete-comment', (user, p) => softwareload.deleteComment(user, { id: p.id }))
  // Managers delete test data and the like from the app's records; SAP is never touched.
  handle('softwareload:delete-task', (user, p) => softwareload.deleteTask(user, { taskId: p.taskId }))
  handle('softwareload:delete-kif', (user, p) => softwareload.deleteKifMove(user, { id: p.id }))

  // Placeringer: reads, then the changes; every change tells the open windows of that hub.
  const LOCATION_READS = { overview: 'overview', 'lookup-document': 'lookupDocument', suggest: 'suggest', search: 'search', 'material-card': 'materialCard', 'location-card': 'locationCard', 'pallet-card': 'palletCard', list: 'list', stamp: 'stamp', log: 'log', 'rack-card': 'rackCard', 'map-contents': 'mapContents' }
  const LOCATION_WRITES = { 'put-away': 'putAway', take: 'take', refill: 'refill', move: 'move', 'change-sloc': 'changeSloc', 'edit-pallet': 'editPallet', undo: 'undo', 'shelf-put': 'shelfPut', 'shelf-take': 'shelfTake', 'shelf-move': 'shelfMove', 'shelf-set': 'shelfSet', 'create-rack': 'createRack', 'add-shelf': 'addShelf', 'delete-locations': 'deleteLocations', 'set-active-many': 'setActiveMany', 'create-location': 'createLocation', 'create-series': 'createSeries', 'edit-location': 'editLocation', 'set-active': 'setActive', 'set-tags': 'setTags', 'apply-import': 'applyImport' }
  for (const [channel, method] of Object.entries(LOCATION_READS)) handle(`locations:${channel}`, (user, p) => locations[method](user, p))
  // The import reads the sheet and SAP for a few minutes; its steps are shown as a progress bar.
  handle('locations:preview-import', user => locations.previewImport(user, { onProgress: step => emit('locations:import-progress', { step }) }))
  const runLocations = async ({ method, user, request }) => {
    const result = await locations[method](user, request)
    emit('locations:changed', { team: user.team })
    return result
  }
  // The window sends every action at once; here they keep the order they arrived in on this PC. The daily ones are
  // written to the outbox in that order (so they survive a close or a crash at once) and run one at a time there; the
  // others (places, racks) run one at a time after every action that came before them, and a daily action waits for
  // the place/rack writes that came before it (a pallet put on a place just made), also when it is replayed later.
  // Each waits only for what arrived before it, so two writes can never wait for each other.
  const noop = () => {}
  let lastDaily = Promise.resolve()
  let lastOther = Promise.resolve()
  // Kept until the run has waited for it: an action kept while M: was busy or down is replayed after it as well.
  const runsAfter = new Map()
  // The daily actions survive M: being down: kept on this PC and replayed in order when it is back.
  // A replayed action that is no longer possible is kept in the outbox file until a window of the same team has shown it.
  const outbox = createOutbox({
    dir: localDir,
    run: async action => {
      // Without M: the Hub reads its local folder, where no team is registered: the action would be refused and lost.
      if (!storageConnected()) throw codeError('STORAGE_UNAVAILABLE')
      const earlier = runsAfter.get(action.id)
      if (earlier) {
        await earlier
        if (runsAfter.get(action.id) === earlier) runsAfter.delete(action.id)
      }
      return runLocations(action)
    },
    isStorageError: error => error?.code === 'STORAGE_UNAVAILABLE' || STORAGE_ERRORS.has(error?.code),
    // The store gives up on its locks before it writes anything, so the action is tried again a little later.
    isBusyError: error => error?.code === 'KV_LOCK_BUSY',
    // The windows on this PC show the "venter på M:" banner at once instead of at their next 15 s check.
    onQueued: action => emit('locations:queued', { team: action.user?.team }),
    onFailed: failed => emit('locations:sync-failed', { teams: [...new Set(failed.map(item => item.team))] }),
    ...outboxOptions,
  })
  const flushOutbox = async () => {
    if (outbox.pending() && storageConnected()) await outbox.flush().catch(() => {})
  }
  const outboxTimer = setInterval(flushOutbox, 30000)
  outboxTimer.unref?.()
  setTimeout(flushOutbox, 0).unref?.()
  for (const [channel, method] of Object.entries(LOCATION_WRITES)) {
    arrivals?.order(`warehouse:locations:${channel}`)
    handle(`locations:${channel}`, async (user, p, event) => {
      await arrivals?.turn(event)
      if (!QUEUED_METHODS.has(method)) {
        const running = Promise.all([lastDaily, lastOther]).then(() => runLocations({ method, user, request: p }))
        lastOther = running.then(noop, noop)
        arrivals?.leave(event)
        return running
      }
      const { label, ...rest } = p
      // The id also goes to the service, which records it in the shared data so a replay is never applied twice.
      const request = { ...rest, actionId: typeof rest.actionId === 'string' && rest.actionId ? rest.actionId.slice(0, 100) : crypto.randomUUID() }
      const earlier = lastOther
      runsAfter.set(request.actionId, earlier)
      const forget = () => { if (runsAfter.get(request.actionId) === earlier) runsAfter.delete(request.actionId) }
      // In the outbox (and on its way to the disk) when submit returns, so the next action may go on.
      const submitted = outbox.submit({ id: request.actionId, method, user, request, label: typeof label === 'string' ? label.slice(0, 200) : '' })
      lastDaily = Promise.all([lastDaily, submitted]).then(noop, noop)
      arrivals?.leave(event)
      let outcome
      try {
        outcome = await submitted
      } catch (error) {
        // Not written ahead, or refused: it never runs again.
        forget()
        throw error
      }
      if (outcome.duplicate) forget()
      return outcome.queued ? { queued: true } : outcome.duplicate ? { duplicate: true } : outcome.result
    })
  }
  const ownTeam = user => item => item.team === user.team
  handle('locations:pending', user => ({ pending: outbox.pending(), ids: outbox.pendingIds(), failures: outbox.failures(ownTeam(user)).map(({ id, method, label, name, email, code, at }) => ({ id, method, label, name, email, code, at })) }))
  handle('locations:ack-failures', async (user, p) => {
    const mine = new Set(outbox.failures(ownTeam(user)).map(item => item.id))
    await outbox.acknowledge((Array.isArray(p.ids) ? p.ids : []).filter(id => mine.has(id)))
    return { ok: true }
  })
  // Tegningen needs M: (never queued); only a publish changes the places.
  handle('locations:layout', user => layouts.layout(user))
  handle('locations:layout-draft', user => layouts.draft(user))
  handle('locations:layout-preview', user => layouts.previewPublish(user))
  handle('locations:layout-versions', user => layouts.versions(user))
  handle('locations:layout-start-draft', user => layouts.startDraft(user))
  handle('locations:layout-save-draft', (user, p) => layouts.saveDraft(user, { draft: p.draft, takeOver: p.takeOver === true }))
  handle('locations:layout-discard-draft', user => layouts.discardDraft(user))
  handle('locations:layout-publish', async (user, p) => {
    const result = await layouts.publish(user, { rev: p.rev })
    emit('locations:changed', { team: user.team })
    return result
  })
  handle('locations:layout-open-version', (user, p) => layouts.openVersion(user, { version: p.version, takeOver: p.takeOver === true }))

  console.log('Lagerstyring: SAP', config.sapSystem, fixturesDir ? `| SAP fixtures ${fixturesDir}` : '', '| placeringsark', config.placementsDir)
  // Hubert's live answers read through the same services and the same Hub user as the module (TCD/TRR, own team, read only).
  const stockAssistant = createWarehouseAssistant({ userFor: serviceUser, counts, piDocs })
  const locationsAssistant = createLocationsAssistant({ userFor: serviceUser, service: locations })
  // Placeringer first ("hvor står R162-0717?"); questions about Optælling are left to it.
  // `countRole`: the person's role in Optælling for Hubert's guide ('manager', 'status-manager', 'admin' or 'user'; null
  // outside TCD/TRR). It is the module's serviceUser with its role cache, and Hubert never waits more than 1 s for it
  // (then the guide shows the tasks of a plain user). A lookup that missed the limit is not waited on again: until it
  // settles, the next questions from that window get null at once (as roleCache does with `slow`).
  const slowRoleReads = new Map()
  const countRole = event => {
    const key = event?.sender?.id
    if (slowRoleReads.has(key)) return Promise.resolve(null)
    const read = serviceUser(event).then(user => user.statusManager ? 'status-manager' : user.countAdmin ? 'admin' : user.role === 'user' ? 'user' : 'manager', () => null)
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        slowRoleReads.set(key, read)
        read.finally(() => { if (slowRoleReads.get(key) === read) slowRoleReads.delete(key) })
        resolve(null)
      }, ASSISTANT_ROLE_LIMIT_MS)
      timer.unref?.()
      read.then(role => { clearTimeout(timer); resolve(role) })
    })
  }
  const assistant = { answer: async request => (await locationsAssistant.answer(request)) || stockAssistant.answer(request), countRole }
  return {
    channels, counts, locations, assistant,
    // For the close guard: Placeringer actions not yet on this PC's disk. One written ahead is safe and replayed at the
    // next start, so closing never waits for M: (an action still in its IPC call is waited for by main.cjs).
    hasPendingWrites: () => outbox.unwritten() > 0,
    whenWritesSettled: timeoutMs => outbox.whenWritten(timeoutMs),
    // main.cjs calls it when M: is back, so the waiting actions need not wait for the 30 s timer, nor for the back-off
    // of a folder that could not be made while M: was away.
    replayWrites: () => { opener.forget(); return flushOutbox() },
    // For the close warning: the window's person's Finlandsforsendelser changes not in the sheet yet (0 outside BPO/TCD).
    finlandPending: async event => {
      const user = await toolUser(event).catch(() => null)
      return user?.tools.includes('finland') ? finland.pending(user) : 0
    },
    // main.cjs calls it when the Hub's window is closed, so no tracking window keeps the app running.
    closeTrackingWindows: () => finland.closeWindows(),
    closeAll: () => { clearInterval(outboxTimer); return Promise.all([outbox.close(), counts.closeAll()]).then(([, closed]) => closed) },
  }
}

module.exports = { registerWarehouse, confirmedSerials, DATA_FOLDER, SHARED_FOLDER }
