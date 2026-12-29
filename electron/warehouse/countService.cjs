// Everything a CountPoint user can do with counts, with the permission checks in one place.
// No Electron imports: main.cjs wires it to IPC, tests drive it directly.
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { TEAMS } = require('./teams.cjs')
const { storageRulesFor, suggestRulesFromStock, KINDS } = require('./core/classify.cjs')
const { buildSnapshot, indexSnapshot, summarizeSnapshot, normalizeMaterial, normalizeScope, MATERIAL_PATTERN } = require('./core/snapshot.cjs')
const { scopeStockTypes, scopeKinds, scopeOverlap, describeOverlap, TERMINAL_KINDS, ACCESSORY_KINDS } = require('./core/scopes.cjs')
const { normalizeSerial, matchSerial, activeEvents, aggregateCount, registeredSerials, foundElsewhere, applyApprovals, freezeRows, buildCountLists, computeProgress } = require('./core/countState.cjs')
const { docLinesFromSnapshot, missingAtApproval, linesAtApproval, approvedWithLinesText, lineStatus, buildCountDoc, confirmedAll } = require('./core/countDoc.cjs')
const { normalizeMatdoc } = require('./core/sapParsers.cjs')
const { matdocTarget } = require('./core/matdocTarget.cjs')
const { scannedSerial } = require('./core/serialInput.cjs')
const { differenceTotals, archiveLines } = require('./core/archive.cjs')
const { ACTIVE: ACTIVE_PIDOC, RESERVATION_MS, statusOf, serialFormat } = require('./core/piDocs.cjs')
/**
 * What has to happen to an open PI document before its count or material can change, per status (det: one, dem: more):
 * created or printed is deleted in MI02, counted can only be posted, unknown waits for a manager, a reservation for MI31.
 */
const PIDOC_ADVICE = {
  delete: ['slet det i SAP (MI02)', 'slet dem i SAP (MI02)'],
  post: ['bogfør det (Bogfør)', 'bogfør dem (Bogfør)'],
  unknown: ['en manager skal afklare det', 'en manager skal afklare dem'],
  creating: ['vent, til det er oprettet', 'vent, til de er oprettet'],
}
const adviceOf = doc => ({ unknown: 'unknown', counted: 'post', creating: 'creating' })[statusOf(doc)] || 'delete'
/** A document is named by its number; one SAP may not have made (yet) by CountPoint's reference, never by an empty number. */
const docLabel = doc => (doc.docNo && doc.status !== 'creating' ? doc.docNo : `reference ${doc.reference || doc.id}`)
const sentence = text => `${text[0].toUpperCase()}${text.slice(1)}`

/** COUNT_PIDOCS_ACTIVE: every open document, then what to do with each (one sentence when all need the same). */
function activeDocsText(items) {
  const groups = Object.keys(PIDOC_ADVICE).map(key => [key, items.filter(item => adviceOf(item.doc) === key).map(item => item.label)]).filter(([, labels]) => labels.length)
  const advice = groups.length === 1
    ? `${sentence(PIDOC_ADVICE[groups[0][0]][items.length > 1 ? 1 : 0])}.`
    : groups.map(([key, labels]) => `${sentence(PIDOC_ADVICE[key][labels.length > 1 ? 1 : 0])}: ${labels.join(', ')}.`).join(' ')
  return `Disse SAP-dokumenter er ikke bogført: ${items.map(item => item.label).join(', ')}. ${advice}`
}

/** PIDOC_ACTIVE: the open document holding a material that is reset or sent back, and what to do with it. */
function activeDocText(code, doc, withLines) {
  const status = statusOf(doc)
  if (status === 'creating') return `${code} er ved at få et SAP-dokument (${docLabel(doc)}). Vent, til det er oprettet.`
  if (status === 'unknown') return `${code} har et ukendt SAP-dokument (${docLabel(doc)}). En manager skal afklare det først.`
  if (status === 'counted') return `${code} har SAP-dokument ${doc.docNo}, som der er lagt antal på. Bogfør det (Bogfør).`
  return withLines
    ? `${code} er godkendt med tællelinjer med antal og har SAP-dokument ${doc.docNo}. Slet det i SAP (MI02), nulstil materialet, slet linjen og godkend igen.`
    : `${code} har SAP-dokument ${doc.docNo}. Slet det i SAP (MI02) først.`
}
const { createJournal, readJournals, unsentWriters, KEEPALIVE_MS } = require('./journal.cjs')

const CLAIM_IDLE_MS = 30 * 60 * 1000
// A material lock lapses after an hour without a line or scan by its holder on the material.
const LOCK_IDLE_MS = 60 * 60 * 1000
// The heartbeat of an open count (KEEPALIVE_MS) is checked every minute, also off screen; the margin absorbs timer drift.
const KEEPALIVE_TICK_MS = 60 * 1000
const KEEPALIVE_MARGIN_MS = 30 * 1000
const KEEPALIVE_CHECK_MS = 10 * 1000
const CLAIM_TOUCH_MS = 2 * 60 * 1000
const PENDING_TTL_MS = 30 * 60 * 1000
const IMPORT_MAX = 20000
const IMPORT_TEXT_MAX = 2_000_000
const QTY_MAX = 10000000
const REFRESH_MIN_MS = 1500
const OTHERS_REFRESH_MS = 10000
// "Fundet i en anden optælling": the other counts' journals are read only when a missing list, an approval or the count
// document asks, at most once a minute per status (a closed count every 10 minutes); an approval wants them 10 s fresh.
const ELSEWHERE_MS = 60000
const ELSEWHERE_CLOSED_MS = 10 * 60000
const ELSEWHERE_APPROVAL_MS = 10000
// A refetch on another PC writes the meta and the snapshot in parallel: a snapshot not there yet is read again this often.
const SNAPSHOT_RETRY_MS = 30000
// The Hub asks for count notifications every minute; answers are shown to the one who asked for 14 days.
const NOTICE_CACHE_MS = 15000
const NOTICE_MAX_AGE_MS = 14 * 24 * 3600 * 1000
const LIST_LIMIT = 500
// The list of this PC's events not on M: yet: the newest, a full day of scanning offline.
const UNSENT_LIMIT = 2000
const UNSENT_FIELDS = ['serial', 'serials', 'material', 'qty', 'place']
function unsentItem(event) {
  const item = { id: event.id, type: event.type, at: event.at }
  for (const field of UNSENT_FIELDS) if (event[field] !== undefined) item[field] = event[field]
  return item
}
// Scanning svarer fra en cachet kontekst (rettigheder, låse, claims …): højst ~5 s gammel, samme princip som den
// offline journal. En ældre kontekst opfriskes i baggrunden; scanningen venter højst SCAN_CONTEXT_WAIT_MS på den.
const SCAN_CONTEXT_FRESH_MS = 5000
const SCAN_CONTEXT_WAIT_MS = 100
// Mens der scannes, opfriskes konteksten hvert 4. s i baggrunden, så næste scanning finder den frisk og aldrig venter.
// Opvarmningen stopper 2 min efter seneste scanning; en hængende opfriskning slippes efter 10 s.
const SCAN_CONTEXT_WARM_MS = 4000
const SCAN_CONTEXT_WARM_IDLE_MS = 120_000
const SCAN_CONTEXT_HUNG_MS = 10_000

function codeError(code, message) {
  return Object.assign(new Error(message || code), { code })
}

const SERIAL_LINE_TEXT = 'Materialet har serienumre. Scan eller importér dem, eller brug Fjern serienummer.'

const lower = value => String(value || '').trim().toLowerCase()
const sameList = (list, wanted) => Array.isArray(list) && list.length === wanted.length && wanted.every(item => list.includes(item))
const clean = (value, max) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

function createCountService({ repo, storeFor, fetcher, placementSource = null, reportWriter = null, peekRules = async () => ({}), localCache = null, journalsDir, deviceId, now = Date.now, newId = () => crypto.randomUUID(), emit = () => {}, journalOptions = {}, setTimer = setTimeout, clearTimer = clearTimeout, onScanContextRefreshed = () => {} }) {
  const pending = new Map()
  const opened = new Map()
  const archives = new Map()

  const isManager = user => user.role === 'manager' || user.role === 'creator'
  /** Takes part in every count and decides on join requests: a manager or an Optælling admin. */
  const takesPartByRole = user => isManager(user) || user.countAdmin === true
  /** Who may fetch SAP for the count (again, or the stock of the day): the owner, a manager or an Optælling admin. */
  const canFetchDoc = (user, rights) => rights.isOwner || rights.isManager || user.countAdmin === true
  const me = user => ({ email: lower(user.email), name: user.fullName || user.email })

  function teamOf(user) {
    if (!TEAMS[user.team]) throw codeError('TEAM_NOT_ALLOWED')
    return user.team
  }

  /** The own team's rules through its store; other teams' rules are only peeked at (read only, never creates a folder). */
  async function rulesByTeam(ownTeam) {
    // In parallel: each team's rules is a round trip to M:.
    const teams = Object.keys(TEAMS)
    const stored = await Promise.all(teams.map(team => (team === ownTeam ? repo.getRules(team) : peekRules(team)).catch(() => ({}))))
    return Object.fromEntries(teams.map((team, index) => [team, storageRulesFor(team, stored[index] || {})]))
  }

  // ---------- Counts list ----------
  // Closed counts do not change until reopened, so their card details are read once.
  const closedDetails = new Map()
  async function listCounts(user) {
    return (await countCards(user)).filter(entry => !entry.creating)
  }

  /** Every count of the team, also those still being created (they hold their area, but are not opened yet). */
  async function countCards(user) {
    const team = teamOf(user)
    const counts = await repo.listCounts(team)
    const email = lower(user.email)
    const byRole = takesPartByRole(user)
    return Promise.all(counts.map(async entry => {
      if (entry.creating) return entry
      const cacheKey = `${team}:${entry.id}:${email}`
      const mayDecide = { canDecideMembers: byRole || lower(entry.owner?.email) === email }
      if (entry.status === 'closed' && closedDetails.has(cacheKey)) return { ...entry, ...closedDetails.get(cacheKey), ...mayDecide }
      const [summary, members] = await Promise.all([repo.getSummary(team, entry.id).catch(() => null), repo.getMembers(team, entry.id).catch(() => ({}))])
      const details = { summary: summary || null, members: Object.values(members).filter(member => member.status === 'approved').length, requests: Object.values(members).filter(member => member.status === 'requested').length, myStatus: byRole ? 'approved' : members[email]?.status || null }
      if (entry.status === 'closed') closedDetails.set(cacheKey, details)
      else closedDetails.delete(cacheKey)
      return { ...entry, ...details, ...mayDecide }
    }))
  }

  // ---------- Statuses: a manager starts a status, counts belong to it ----------
  async function requireActiveStatus(team) {
    const status = await repo.getActiveStatus(team)
    if (!status) throw codeError('STATUS_NONE', 'En manager skal starte en status, før der kan oprettes optællinger')
    return status
  }

  async function statusOverview(user) {
    const team = teamOf(user)
    const [statuses, all] = await Promise.all([repo.listStatuses(team), countCards(user)])
    const counts = all.filter(item => !item.creating)
    const withCounts = statuses.map(status => {
      const own = counts.filter(item => item.statusId === status.id)
      const progress = statusProgress(own)
      if (status.state !== 'open') return { ...status, counts: own, progress }
      const taken = all.filter(item => item.statusId === status.id).map(item => ({ countId: item.id, name: item.name, ownerName: item.owner.name, type: item.scope.type, slocs: item.scope.slocs, materials: item.scope.materials, stockTypes: scopeStockTypes(item.scope), kinds: scopeKinds(item.scope) }))
      return { ...status, counts: own, progress, taken }
    })
    return { active: withCounts.find(status => status.state === 'open') || null, statuses: withCounts, unassigned: counts.filter(item => !item.statusId), canManage: isManager(user) }
  }

  /** The line on the tools page: the active status and its progress, from the summaries of its own counts only. */
  async function activeProgress(user) {
    const team = teamOf(user)
    const [status, all] = await Promise.all([repo.getActiveStatus(team), repo.listCounts(team)])
    if (!status) return null
    const entries = all.filter(entry => entry.statusId === status.id && !entry.creating)
    const email = lower(user.email)
    const summaries = await Promise.all(entries.map(entry => {
      const cacheKey = `${team}:${entry.id}:${email}`
      if (entry.status !== 'closed') closedDetails.delete(cacheKey)
      else if (closedDetails.has(cacheKey)) return closedDetails.get(cacheKey).summary
      return repo.getSummary(team, entry.id).catch(() => null)
    }))
    const counts = entries.map((entry, index) => ({ id: entry.id, status: entry.status, summary: summaries[index] || null }))
    return { id: status.id, name: status.name, counts, progress: statusProgress(counts) }
  }

  function statusProgress(counts) {
    const reached = counts.reduce((sum, item) => sum + (item.summary?.reached || 0), 0)
    const total = counts.reduce((sum, item) => sum + (item.summary?.total || 0), 0)
    const valueDiff = Math.round(counts.reduce((sum, item) => sum + (item.summary?.valueDiff || 0), 0) * 100) / 100
    return { counts: counts.length, closed: counts.filter(item => item.status === 'closed').length, reached, total, percent: total ? Math.round((reached / total) * 100) : 0, valueDiff }
  }

  /** Each storage location + stock type, and each material, is counted in one count of a status only. */
  async function assertScopeFree(team, statusId, scope) {
    for (const entry of await statusCounts(team, statusId)) {
      const overlap = scopeOverlap(scope, entry.scope)
      if (overlap) throw codeError('SCOPE_TAKEN', describeOverlap(overlap, entry))
    }
  }

  async function statusCounts(team, statusId, exceptId = null) {
    return (await repo.listCounts(team)).filter(entry => entry.statusId === statusId && entry.id !== exceptId)
  }

  // ---------- Approve and lock a status (managers) ----------
  /** What still stands between the status and "Godkend og lås": open counts and materials not approved or posted. */
  async function statusChecklist(user, statusId) {
    return (await checklistData(user, statusId)).checklist
  }

  /** The checklist and the report data it was made from (so locking does not read every count twice). Counts are read in parallel. */
  async function checklistData(user, statusId, known = null) {
    const team = teamOf(user)
    const status = known || await repo.getStatus(team, statusId)
    const entries = await statusCounts(team, statusId)
    // A count still being created has no files to read yet: it is open, so the status cannot be locked meanwhile.
    const datas = await Promise.all(entries.map(entry => (entry.creating ? null : reportData(user, entry.id))))
    const items = entries.map((entry, index) => {
      const data = datas[index]
      if (!data) return { id: entry.id, name: entry.name, owner: entry.owner, open: true, materials: 0, pending: [] }
      const materials = new Map()
      for (const row of data.aggregate.rows) if (row.sapQty > 0 || row.counted > 0) materials.set(row.material, row.description)
      const pending = [...materials]
        .filter(([material]) => !['approved', 'posted'].includes(data.approvals?.[material]?.status))
        .map(([material, description]) => ({ material, description, status: data.approvals?.[material]?.status || 'open' }))
      return { id: entry.id, name: entry.name, owner: entry.owner, open: data.meta.status !== 'closed', materials: materials.size, pending }
    })
    return { status, datas, checklist: { statusId, state: status.state, ready: items.length > 0 && items.every(item => !item.open && !item.pending.length), counts: items } }
  }

  /** The final reports are written in the language of the manager who locks (Danish unless English is asked for). */
  async function lockStatus(user, statusId, { language } = {}) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan godkende og låse en status')
    const team = teamOf(user)
    const known = await repo.getStatus(team, statusId)
    if (known.state !== 'open') throw lockedError()
    // A count whose creation crashed is settled first: whole, it is in the checklist; unfinished, it is removed.
    await repo.settleStaleReservations(team, statusId)
    const { status, datas, checklist } = await checklistData(user, statusId, known)
    if (!checklist.ready) throw codeError('STATUS_NOT_READY', checklist.counts.length ? 'Alle optællinger skal være afsluttet og alle materialer godkendt eller bogført' : 'Statussen har ingen optællinger')
    if (!reportWriter) throw codeError('REPORT_UNAVAILABLE')
    const reportLanguage = language === 'en' ? 'en' : 'da'
    const counts = datas.map(data => ({ ...data, language: reportLanguage }))
    const by = me(user)
    const lockedAt = now()
    const version = (status.reports || []).length + 1
    const finalStatus = { ...status, state: 'locked', lockedBy: by, lockedAt, history: [...(status.history || []), { at: lockedAt, by, action: 'locked' }] }
    // Every report is its own Excel file: all are written at the same time. Counts with the same name would get the same
    // file name, so those are written one after the other (the writer then picks "(2)").
    const sameName = new Map()
    const writeCount = data => {
      const nameKey = String(data.meta.name || '').trim().toLowerCase()
      const run = (sameName.get(nameKey) || Promise.resolve()).catch(() => {}).then(async () => ({ countId: data.meta.id, name: data.meta.name, file: path.basename(await reportWriter.count(team, data)) }))
      sameName.set(nameKey, run)
      return run
    }
    const [countFiles, statusFile] = await Promise.all([
      Promise.all(counts.map(writeCount)),
      reportWriter.status(team, { status: finalStatus, version, counts, language: reportLanguage }),
    ])
    const file = path.basename(statusFile)
    const reports = [...(status.reports || []), { version, file, at: lockedAt, counts: countFiles }]
    return repo.updateStatus(team, statusId, { state: 'locked', lockedBy: by, lockedAt, reports }, { action: 'locked', by }, { expectState: 'open' })
  }

  /**
   * A locked status as an archive: every counted line with approval and SAP documents, and the difference (|over| + |under|)
   * per count and in total. Cached until the status is unlocked and locked again, or the approvals or SAP documents of a
   * count change (posting after locking, also on another PC): their file stamps are part of the key. The stamp is taken
   * before the archive is read, and approvals and SAP documents are read past the read cache, so an archive is never
   * kept under a stamp newer than its content.
   */
  async function statusArchive(user, statusId) {
    const team = teamOf(user)
    const status = await repo.getStatus(team, statusId)
    if (status.state !== 'locked') throw codeError('STATUS_NOT_LOCKED', 'Arkivet viser kun låste statusser')
    const entries = (await statusCounts(team, statusId)).filter(entry => !entry.creating)
    const prefix = `${team}:${statusId}:`
    const cacheKey = `${prefix}${status.lockedAt}:${await repo.followUpStamp(team, entries.map(entry => entry.id))}`
    if (archives.has(cacheKey)) return archives.get(cacheKey)
    const read = await Promise.all(entries.map(entry => reportData(user, entry.id, { fresh: true })))
    const counts = []
    const lines = []
    entries.forEach((entry, index) => {
      const data = read[index]
      const own = archiveLines({ count: { id: entry.id, name: entry.name }, rows: data.aggregate.rows, approvals: data.approvals, docs: data.piDocs })
      counts.push({ id: entry.id, name: entry.name, totals: differenceTotals(own) })
      lines.push(...own)
    })
    const result = { statusId, totals: differenceTotals(lines), counts, lines }
    // Only the newest archive of a status is kept.
    for (const key of archives.keys()) if (key.startsWith(prefix)) archives.delete(key)
    archives.set(cacheKey, result)
    return result
  }

  async function unlockStatus(user, statusId, { reason } = {}) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan låse en status op')
    const text = clean(reason, 300)
    if (text.length < 3) throw codeError('UNLOCK_REASON', 'Skriv hvorfor statussen låses op')
    return repo.updateStatus(teamOf(user), statusId, { state: 'open', lockedBy: null, lockedAt: null }, { action: 'unlocked', by: me(user), reason: text }, { expectState: 'locked', soleOpen: true })
  }

  async function startStatus(user, { year, quarter, name } = {}) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan starte en status')
    const y = Number(year)
    const q = Number(quarter)
    return repo.startStatus(teamOf(user), { name: clean(name, 80) || `Status Q${q} ${y}`, year: y, quarter: q, by: me(user) })
  }

  // ---------- New count: SAP fetch + preview, then create ----------
  /**
   * A new count is unblocked or blocked stock, and terminals or accessories. TCD keeps its accessories and blocked stock
   * in D000 only; TRR counts both on its own storage locations.
   */
  function newCountScope(team, scope) {
    const stockTypes = scope?.stockTypes ?? ['unrestricted']
    if (!Array.isArray(stockTypes) || stockTypes.length !== 1) throw codeError('SCOPE_INVALID', 'Vælg unblocked eller blocked')
    const kinds = scope?.kinds
    if (kinds !== undefined && !(sameList(kinds, TERMINAL_KINDS) || sameList(kinds, ACCESSORY_KINDS))) throw codeError('SCOPE_INVALID', 'Vælg terminaler eller tilbehør')
    const normalized = normalizeScope(team, { ...scope, stockTypes })
    const onlyD000 = normalized.type === 'slocs' && normalized.slocs.join(',') === 'D000'
    if (stockTypes[0] === 'blocked' && team === 'TCD' && !onlyD000) throw codeError('SCOPE_INVALID', 'Blocked lager tælles kun i D000')
    if (kinds && sameList(kinds, ACCESSORY_KINDS) && team === 'TCD' && !onlyD000) throw codeError('SCOPE_INVALID', 'Tilbehør tælles kun i D000')
    return normalized
  }

  /**
   * TCD keeps its accessories in D000; any elsewhere in TCD's storage locations is an error to show before counting.
   * Other teams have no such place: their storage rules mark accessories that do not belong (misplaced).
   */
  function accessoriesOutsideD000(team, snapshot) {
    if (team !== 'TCD' || !sameList(scopeKinds(snapshot.scope), ACCESSORY_KINDS)) return []
    const bySloc = new Map()
    for (const line of snapshot.stock) {
      const entry = snapshot.materials[line.m]
      if (entry.kind !== 'accessory' || line.sloc === 'D000' || !TEAMS[team].storageLocations.includes(line.sloc)) continue
      const item = bySloc.get(line.sloc) || { sloc: line.sloc, materials: new Set(), quantity: 0 }
      item.materials.add(entry.material)
      item.quantity += line.unrestricted + line.blocked
      bySloc.set(line.sloc, item)
    }
    return [...bySloc.values()].map(item => ({ sloc: item.sloc, materials: item.materials.size, quantity: item.quantity })).sort((a, b) => a.sloc.localeCompare(b.sloc))
  }

  async function preview(user, { scope, exclusions = [] } = {}) {
    const team = teamOf(user)
    const status = await requireActiveStatus(team)
    const normalized = newCountScope(team, scope)
    await assertScopeFree(team, status.id, normalized)
    const fetched = await fetcher.fetchPlant({ onProgress: step => emit('sap:fetch-progress', { step }) })
    const snapshot = buildSnapshot({ team, scope: normalized, mb52: fetched.mb52, serials: fetched.serials, rulesByTeam: await rulesByTeam(team), exclusions, fetchedAt: fetched.fetchedAt, fetchedBy: lower(user.email) })
    let sheet = null
    if (team === 'TCD' && placementSource) {
      try { sheet = await placementSource.load() } catch (error) { console.error('CountPoint: placement sheet unavailable', error.code || error.message) }
    }
    const token = crypto.randomBytes(16).toString('hex')
    for (const [key, value] of pending) {
      if (now() - value.at > PENDING_TTL_MS || (value.email === lower(user.email) && !value.countId)) pending.delete(key)
    }
    pending.set(token, { at: now(), email: lower(user.email), team, snapshot, placements: sheet?.placements || [] })
    return { token, summary: summarizeSnapshot(snapshot), accessoryOutside: accessoriesOutsideD000(team, snapshot), placementSheet: sheet ? { file: path.basename(sheet.file), placements: sheet.placements.length } : null }
  }

  async function createCount(user, { token, name } = {}) {
    const team = teamOf(user)
    const entry = pending.get(token)
    if (!entry || entry.email !== lower(user.email) || entry.team !== team) throw codeError('PREVIEW_EXPIRED', 'Hent data fra SAP igen')
    const status = await requireActiveStatus(team)
    const index = indexSnapshot(entry.snapshot)
    const inScope = new Set(entry.snapshot.stock.filter(line => line.inScope).map(line => entry.snapshot.materials[line.m].material))
    const placements = entry.placements.filter(item => inScope.has(item.material) && !index.materials.get(item.material)?.serialManaged)
    // The repository checks the area again under the index's lock (SCOPE_TAKEN), as it reserves it.
    const meta = await repo.createCount(team, { name, snapshot: entry.snapshot, placements, owner: me(user), statusId: status.id })
    pending.delete(token)
    return meta
  }

  // ---------- Open count state ----------
  /** Read from M: and keep a local copy; when M: is unreachable, use the local copy from the last time. */
  async function fromDriveOrCache(team, id, part, read) {
    let failure = null
    try {
      const value = await read()
      if (value !== undefined && value !== null) {
        if (localCache) await localCache.save(team, id, part, value).catch(error => console.error('CountPoint: local cache write failed', error.code))
        return value
      }
    } catch (error) {
      failure = error
    }
    const cached = localCache ? await localCache.load(team, id, part) : undefined
    if (cached !== undefined) return cached
    if (failure && failure.code !== 'COUNT_NOT_FOUND') throw codeError('STORAGE_UNAVAILABLE')
    throw codeError('COUNT_NOT_FOUND')
  }

  async function load(user, id) {
    const team = teamOf(user)
    const key = `${team}:${id}:${lower(user.email)}`
    let state = opened.get(key)
    if (!state) {
      // Every read is a round trip to M: (150–300 ms, more when it is busy), so they run in parallel.
      const [deleted, ...parts] = await Promise.allSettled([
        repo.isDeleted(team, id).catch(() => false),
        fromDriveOrCache(team, id, 'meta', () => repo.getMeta(team, id)),
        fromDriveOrCache(team, id, 'expected', () => repo.getSnapshot(team, id)),
        fromDriveOrCache(team, id, 'placements', () => repo.getPlacements(team, id)).catch(() => []),
        fromDriveOrCache(team, id, 'members', () => repo.getMembers(team, id).then(value => (Object.keys(value).length ? value : undefined))).catch(() => ({})),
      ])
      if (deleted.value) throw deletedError()
      const [meta, snapshot, placements, members] = parts.map(part => { if (part.status === 'rejected') throw part.reason; return part.value })
      const index = indexSnapshot(snapshot)
      const journal = createJournal({ countId: id, team, user: me(user), deviceId, localDir: journalsDir, remote: storeFor(team), now, ...journalOptions })
      await journal.load()
      state = { team, id, meta, snapshot, index, placements, members, countLists: buildCountLists({ snapshot, index, placements }), journal, chunkCache: new Map(), remoteEvents: [], aggregate: null, aggregateKey: '', found: new Map(), refreshedAt: 0, claimTouched: new Map(), othersAt: 0, othersKey: '[]', keepAliveAt: now() }
      opened.set(key, state)
      keepAliveStopped = false
      startKeepAlive()
      await refresh(state, true)
    }
    return state
  }

  /**
   * While a count is open and nothing waits, this PC sends a heartbeat every KEEPALIVE_MS (one small write, no reads),
   * so the others can tell a PC that is idle from one that has lost M:. The journal sent one at load (hence `keepAliveAt`).
   * Timed from the start of the last one: a write to M: takes seconds, and timing from its end would skip a turn.
   */
  function keepAliveDue(state) {
    const status = state.journal.status()
    if (status.pending !== 0 || now() - (state.keepAliveAt || 0) < KEEPALIVE_MS - KEEPALIVE_MARGIN_MS) return false
    if (state.meta.status === 'open') return true
    // Closed while this PC was away: one heartbeat after the close shows it holds nothing.
    return state.meta.status === 'closed' && (status.lastFlushAt || 0) < (state.meta.closedAt || 0)
  }

  function sendKeepAlive(state) {
    state.keepAliveAt = now()
    // Not awaited: a write to M: can take long.
    state.journal.flush().catch(() => {})
  }

  const keepAlive = state => { if (keepAliveDue(state)) sendKeepAlive(state) }

  /** From the timer: the count may have been deleted on another PC meanwhile, so that is checked before writing. */
  async function keepAliveOffScreen(state) {
    if (!keepAliveDue(state)) return
    // A hanging M: skips this round after 10 s; the next round asks again.
    let timer
    const timedOut = new Promise(resolve => { timer = startTimer(() => resolve('timeout'), KEEPALIVE_CHECK_MS) })
    const deleted = await Promise.race([repo.isDeleted(state.team, state.id).catch(() => false), timedOut]).finally(() => clearTimer(timer))
    if (deleted === 'timeout') return
    if (deleted) {
      await forget(state.team, state.id)
      return
    }
    if (!keepAliveStopped && keepAliveDue(state)) sendKeepAlive(state)
  }

  // Also when the count is not on screen (nothing calls refresh then). The next round is set at once, so a hanging check
  // never stops the rounds; a count whose check is still on its way is left out of the next one.
  let keepAliveTimer = null
  let keepAliveStopped = false
  function startKeepAlive() {
    if (keepAliveTimer || keepAliveStopped) return
    keepAliveTimer = startTimer(() => {
      keepAliveTimer = null
      for (const state of opened.values()) {
        if (state.keepAliveChecking) continue
        state.keepAliveChecking = true
        keepAliveOffScreen(state).catch(() => {}).finally(() => { state.keepAliveChecking = false })
      }
      if (opened.size) startKeepAlive()
    }, KEEPALIVE_TICK_MS)
  }

  async function refresh(state, force = false) {
    if (!force && now() - state.refreshedAt < REFRESH_MIN_MS) return state
    state.refreshedAt = now()
    const journals = readJournals({ remote: storeFor(state.team), countId: state.id, cache: state.chunkCache })
      .then(({ events, writers }) => { state.remoteEvents = events; state.journalWriters = writers })
      .catch(error => console.error('CountPoint: journals unavailable', error.code || error.message))
    const meta = repo.getMeta(state.team, state.id).then(value => {
      if (localCache && JSON.stringify(value) !== JSON.stringify(state.meta)) localCache.save(state.team, state.id, 'meta', value).catch(() => {})
      state.meta = value
    }).catch(() => {})
    await Promise.all([throwIfDeleted(state), journals, meta])
    keepAlive(state)
    await adoptNewSnapshot(state)
    await refreshOthers(state)
    const events = mergedEvents(state)
    const key = `${events.length}:${events.at(-1)?.id || ''}:${state.snapshot.fetchedAt}`
    if (key !== state.aggregateKey) {
      state.aggregate = aggregateCount({ snapshot: state.snapshot, index: state.index, events })
      state.found = new Map(state.aggregate.found)
      state.aggregateKey = key
      state.events = events
    }
    return state
  }

  /**
   * "Hent SAP igen" on another PC: the meta names a newer SAP fetch than the snapshot this PC holds, so every PC with the
   * count open would otherwise keep the old SAP figures until a restart. A snapshot not written yet is tried again later.
   */
  async function adoptNewSnapshot(state) {
    if (!state.meta.fetchedAt || state.meta.fetchedAt === state.snapshot.fetchedAt) return
    if (now() - (state.snapshotTriedAt || 0) < SNAPSHOT_RETRY_MS) return
    state.snapshotTriedAt = now()
    const before = state.snapshot
    let snapshot
    try {
      snapshot = await repo.getSnapshot(state.team, state.id, { fresh: true })
    } catch (error) {
      console.error('CountPoint: new SAP snapshot unavailable', error.code || error.message)
      return
    }
    // Changed meanwhile (this PC's own "Hent SAP igen"): what was read may be older, so it is never put back over it.
    if (state.snapshot !== before || !snapshot || snapshot.fetchedAt === before.fetchedAt) return
    installSnapshot(state, snapshot)
    state.snapshotTriedAt = 0
    if (localCache) localCache.save(state.team, state.id, 'expected', snapshot).catch(() => {})
  }

  function installSnapshot(state, snapshot) {
    state.snapshot = snapshot
    state.index = indexSnapshot(snapshot)
    state.countLists = buildCountLists({ snapshot, index: state.index, placements: state.placements })
    state.aggregateKey = ''
    // The new index has no list of the status's other counts yet: read it again.
    state.othersAt = 0
    state.othersKey = ''
  }

  /** The other counts of the status, so a scan that belongs to one of them says where it is counted. */
  async function refreshOthers(state) {
    if (!state.meta.statusId || now() - state.othersAt < OTHERS_REFRESH_MS) return
    try {
      const others = (await statusCounts(state.team, state.meta.statusId, state.id)).map(entry => ({ id: entry.id, name: entry.name, scope: entry.scope }))
      state.othersAt = now()
      const key = JSON.stringify(others)
      if (key === state.othersKey) return
      state.index.others = others
      state.othersKey = key
      state.aggregateKey = ''
    } catch (error) {
      console.error('CountPoint: other counts unavailable', error.code || error.message)
    }
  }

  function mergedEvents(state) {
    const byId = new Map(state.remoteEvents.map(event => [event.id, event]))
    for (const event of state.journal.events()) byId.set(event.id, event)
    return [...byId.values()].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1))
  }

  // ---------- Found in another count of the status ----------
  /** Per status: what each of its counts registered (registeredSerials), when that was read, and its journal chunk cache. */
  const elsewhereByStatus = new Map()

  /**
   * The serials the other counts of the status registered: serial -> count, place, who and when. Only read, and cached per
   * status for every count of it on this PC; never asked by the poll (getState), only by the missing lists, the approvals
   * and the count document.
   */
  async function foundElsewhereFor(state, maxAge = ELSEWHERE_MS) {
    if (!state.meta.statusId) return new Map()
    const key = `${state.team}:${state.meta.statusId}`
    let entry = elsewhereByStatus.get(key)
    if (!entry) elsewhereByStatus.set(key, (entry = { at: 0, counts: new Map(), running: null }))
    while (entry.running) await entry.running
    if (now() - entry.at >= maxAge) {
      entry.running = readElsewhere(state, entry, maxAge).finally(() => { entry.running = null })
      await entry.running
    }
    return foundElsewhere([...entry.counts].filter(([id]) => id !== state.id).map(([id, count]) => ({ id, name: count.name, serials: count.serials })))
  }

  /**
   * One read of the status: the count list, one listing of the folder for all journals, and per count only its chunks not
   * cached yet (a full chunk never changes, so each writer's last chunk). A count open on this PC and refreshed within
   * `maxAge` gives its events without reading M:; a closed count is read again after 10 minutes. Never throws: what
   * cannot be read keeps what was read before.
   */
  async function readElsewhere(state, entry, maxAge) {
    const at = now()
    try {
      const list = (await statusCounts(state.team, state.meta.statusId)).filter(item => !item.creating)
      const ids = new Set(list.map(item => item.id))
      for (const id of entry.counts.keys()) if (!ids.has(id)) entry.counts.delete(id)
      const remote = storeFor(state.team)
      let keys = null
      await Promise.all(list.map(async item => {
        const known = entry.counts.get(item.id)
        if (known && item.status === 'closed' && known.status === 'closed' && at - known.at < ELSEWHERE_CLOSED_MS) { known.name = item.name; return }
        try {
          const local = [...opened.values()].find(other => other.team === state.team && other.id === item.id && at - other.refreshedAt < maxAge)
          const chunks = known?.chunks || new Map()
          let events
          if (local) events = mergedEvents(local)
          else {
            keys ||= remote.keysAsync()
            events = (await readJournals({ remote, countId: item.id, cache: chunks, keys: await keys })).events
          }
          entry.counts.set(item.id, { name: item.name, status: item.status, at, serials: registeredSerials(events), chunks })
        } catch (error) {
          console.error('CountPoint: journals of another count unavailable', error.code || error.message)
        }
      }))
    } catch (error) {
      console.error('CountPoint: other counts unavailable', error.code || error.message)
    } finally {
      // Also after a failure: a drive that is away is asked again after the same pause, not on every list.
      entry.at = at
    }
  }

  /** The missing serials of `material` (aggregate.serials.missing) that another count of the status found. */
  function missingFoundElsewhere(state, found, material) {
    if (!found.size) return []
    return state.aggregate.serials.missing.filter(item => item.material === material && found.has(item.serial)).map(item => item.serial)
  }

  const foundElsewhereError = serials => codeError('APPROVAL_FOUND_ELSEWHERE', `Serienumre, der mangler her, er fundet i en anden optælling i statussen. Godkendes de som manglende, afskrives varer, der er fundet. Flyt dem i SAP, eller godkend alligevel. Gælder: ${[...serials].sort().join(', ')}`)

  async function access(user, state) {
    const [members, locked] = await Promise.all([repo.getMembers(state.team, state.id).catch(() => null), statusLocked(state.team, state.meta.statusId)])
    adoptMembers(state, members)
    return rightsOf(user, state, locked)
  }

  // A count always has its owner as member, so an empty answer means the drive is unreachable:
  // keep using the last known members, so counting can go on locally.
  function adoptMembers(state, fresh) {
    if (fresh && Object.keys(fresh).length) {
      if (localCache && JSON.stringify(fresh) !== JSON.stringify(state.members)) localCache.save(state.team, state.id, 'members', fresh).catch(() => {})
      state.members = fresh
    }
  }

  function rightsOf(user, state, locked) {
    const members = state.members || {}
    const email = lower(user.email)
    const member = members[email]
    const isOwner = lower(state.meta.owner.email) === email
    // Managers (also status managers) and Optælling admins take part in every count without asking; nothing is written,
    // so a new admin has access at once and loses it again with the role.
    const byRole = takesPartByRole(user)
    const approved = byRole || member?.status === 'approved'
    return { members, member, isOwner, locked, byRole, canDecideMembers: isOwner || byRole, status: approved ? 'approved' : member?.status || null, canWrite: !locked && state.meta.status === 'open' && approved, isManager: isManager(user) }
  }

  /** What the screen needs to know about the user's rights in a count. */
  function meOf(user, rights) {
    return { email: lower(user.email), isOwner: rights.isOwner, isManager: rights.isManager, canFetchSap: canFetchDoc(user, rights), status: rights.status, canWrite: rights.canWrite, byRole: rights.byRole, canDecideMembers: rights.canDecideMembers }
  }

  async function statusLocked(team, statusId) {
    if (!statusId) return false
    const status = await repo.getStatus(team, statusId).catch(() => null)
    return status?.state === 'locked'
  }

  function lockedError() {
    return codeError('STATUS_LOCKED', 'Statussen er godkendt og låst – intet kan ændres')
  }

  async function assertStatusOpen(team, meta) {
    if (await statusLocked(team, meta.statusId)) throw lockedError()
  }

  async function requireWriter(user, id) {
    const state = await load(user, id)
    await throwIfDeleted(state)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    if (state.meta.status !== 'open') throw codeError('COUNT_CLOSED', 'Optællingen er afsluttet')
    if (!rights.canWrite) throw codeError('COUNT_NOT_MEMBER', 'Du deltager ikke i optællingen')
    return { state, rights }
  }

  async function openCount(user, id) {
    const state = await load(user, id)
    const [rights, own, serialRules] = await Promise.all([
      access(user, state),
      repo.getOwnPlacements(state.team).catch(() => []),
      state.team === 'TCD' ? repo.getSerialRules(state.team).catch(() => ({})) : {},
    ])
    const areas = [...new Set([...state.countLists.map(line => line.area), ...own.map(item => item.area)].filter(Boolean))].sort((a, b) => a.localeCompare(b, 'da', { numeric: true }))
    return {
      meta: state.meta,
      statusLocked: rights.locked,
      snapshotFetchedAt: state.snapshot.fetchedAt,
      summary: summarizeSnapshot(state.snapshot),
      me: meOf(user, rights),
      countLists: state.countLists,
      materials: materialsFor(state),
      areas,
      places: placesFor(state, own),
      serialRules,
    }
  }

  function materialsFor(state) {
    const result = []
    for (const line of state.snapshot.stock) {
      if (!line.inScope) continue
      const entry = state.snapshot.materials[line.m]
      result.push({ material: entry.material, description: entry.description, kind: entry.kind, serialManaged: entry.serialManaged, sloc: line.sloc, unrestricted: line.unrestricted, blocked: line.blocked })
    }
    return result
  }

  /** Read-only view of a count for Hubert: figures, differences, approvals, material locks and area claims. Writes nothing (not even the summary). */
  async function readCount(user, id) {
    const state = await refresh(await load(user, id))
    const [approvals, claims, locks] = await Promise.all([repo.getApprovals(state.team, state.id).catch(() => ({})), repo.getClaims(state.team, state.id).catch(() => ({})), materialLocks(state)])
    const aggregate = applyApprovals(state.aggregate, approvals)
    return {
      meta: state.meta,
      rows: aggregate.rows,
      approvals,
      claims: activeClaims(claims),
      materialLocks: Object.entries(locks).map(([material, lock]) => lockView(state, material, lock)),
      progress: computeProgress({ snapshot: state.snapshot, aggregate, countLists: state.countLists, events: state.events || [], approvals, now: now() }),
    }
  }

  function placesFor(state, own) {
    const places = new Map()
    for (const item of state.placements) places.set(item.placement.toLowerCase(), { name: item.placement, area: item.area, source: 'sheet' })
    for (const item of own) places.set(item.name.toLowerCase(), { name: item.name, area: item.area, source: 'own' })
    return [...places.values()].sort((a, b) => a.name.localeCompare(b.name, 'da', { numeric: true }))
  }

  async function getState(user, id) {
    const state = await refresh(await load(user, id))
    const [rights, claims, approvals, locks] = await Promise.all([
      access(user, state),
      repo.getClaims(state.team, state.id).catch(() => ({})),
      repo.getApprovals(state.team, state.id).catch(() => ({})),
      materialLocks(state),
    ])
    const aggregate = applyApprovals(state.aggregate, approvals)
    const rows = await withNotPosted(state, aggregate.rows, approvals)
    // A material counts as posted in the progress when every line of it with stock or a count is.
    const partly = new Set(rows.filter(row => row.notPosted && (row.sapQty > 0 || row.counted > 0)).map(row => row.material))
    const progressApprovals = partly.size ? Object.fromEntries(Object.entries(approvals).map(([material, approval]) => [material, partly.has(material) ? { ...approval, status: 'approved' } : approval])) : approvals
    const progress = computeProgress({ snapshot: state.snapshot, aggregate, countLists: state.countLists, events: state.events || [], approvals: progressApprovals, now: now() })
    // Not awaited: a write to M: can take 30 s, and the count must not wait for it.
    saveSummary(state, progress, aggregate)
    return {
      meta: state.meta,
      statusLocked: rights.locked,
      snapshotFetchedAt: state.snapshot.fetchedAt,
      me: meOf(user, rights),
      progress,
      rows,
      totals: aggregate.totals,
      lines: aggregate.lines,
      moves: aggregate.moves.slice(0, LIST_LIMIT),
      movesTotal: aggregate.moves.length,
      duplicates: aggregate.duplicates.slice(-50).reverse(),
      serials: { found: aggregate.serials.found, expected: aggregate.serials.expected, missing: aggregate.serials.missing.length, extra: aggregate.serials.extra.length },
      members: Object.values(rights.members),
      claims: activeClaims(claims),
      materialLocks: Object.entries(locks).map(([material, lock]) => lockView(state, material, lock)),
      approvals,
      approvedWithSerialLines: [...approvedWithLines(state, approvals)].sort(),
      journal: state.journal.status(),
      // This PC's own events not on M: yet, so the user can see which scans are waiting.
      unsent: state.journal.unsent().slice(-UNSENT_LIMIT).map(unsentItem),
      // Other PCs that may still hold scans (from the heartbeats in the journals just read): a warning when closing and approving.
      // A closed count judges them at the close.
      unsentPcs: unsentWriters(state.journalWriters || [], { now: now(), exclude: [state.journal.writer], closedAt: state.meta.status === 'closed' ? state.meta.closedAt : null }).map(({ email, name, since, pending }) => ({ email, name, since, pending })),
      myLastEvents: state.journal.events().filter(event => event.type !== 'undo').slice(-20).reverse(),
    }
  }

  /** `notPosted` on the rows of posted materials that no posted SAP document holds (lineStatus). The documents are only read when a material is posted. */
  async function withNotPosted(state, rows, approvals) {
    if (!Object.values(approvals).some(approval => approval?.status === 'posted')) return rows
    const piDocs = Object.values(await repo.getPiDocs(state.team, state.id).catch(() => ({})))
    return rows.map(row => (approvals[row.material]?.status === 'posted' && lineStatus('posted', row, piDocs) !== 'posted' ? { ...row, notPosted: true } : row))
  }

  function saveSummary(state, progress, aggregate, force = false) {
    const last = state.summarySavedAt || 0
    const changed = progress.overall.percent !== state.summaryPercent
    if (!force && !(changed && now() - last >= 10000) && now() - last < 120000) return
    state.summarySavedAt = now()
    state.summaryPercent = progress.overall.percent
    const valueDiff = Math.round(aggregate.rows.reduce((sum, row) => sum + (row.valueDiff || 0), 0) * 100) / 100
    return repo.setSummary(state.team, state.id, { percent: progress.overall.percent, reached: progress.overall.reached, total: progress.overall.total, valueDiff, updatedAt: now() }).catch(() => {})
  }

  function activeClaims(claims) {
    return Object.entries(claims).filter(([, claim]) => claim && now() - claim.lastActivity < CLAIM_IDLE_MS).map(([area, claim]) => ({ area, ...claim }))
  }

  /** `missing` items found by another count of the status carry `foundElsewhere`; `found-elsewhere` lists only those. */
  async function listSerials(user, id, { kind = 'missing', query = '', limit = LIST_LIMIT } = {}) {
    const state = await refresh(await load(user, id))
    const missingKind = kind !== 'extra' && kind !== 'duplicates'
    const source = kind === 'extra' ? state.aggregate.serials.extra : kind === 'duplicates' ? state.aggregate.duplicates : state.aggregate.serials.missing
    const needle = String(scannedSerial(query || '')).trim().toUpperCase()
    let filtered = needle ? source.filter(item => item.serial.includes(needle) || String(item.material || '').includes(needle) || String(item.sloc || '') === needle) : source
    const found = missingKind && filtered.length ? await foundElsewhereFor(state) : new Map()
    if (kind === 'found-elsewhere') filtered = filtered.filter(item => found.has(item.serial))
    const items = filtered.slice(0, Math.min(Number(limit) || LIST_LIMIT, 2000))
    return { total: filtered.length, items: found.size ? items.map(item => (found.has(item.serial) ? { ...item, foundElsewhere: found.get(item.serial) } : item)) : items }
  }

  // ---------- Scanning and counting ----------
  async function materialSerials(user, id, { material, query = '', limit = 1000 } = {}) {
    const state = await refresh(await load(user, id))
    const code = normalizeMaterial(material)
    const entry = state.index.materials.get(code)
    if (!entry) throw codeError('MATERIAL_NOT_FOUND', 'Materialet er ikke i optællingen')
    const needle = scannedSerial(String(query || '')).replace(/\s+/g, '').toUpperCase()
    const max = Math.min(Math.max(Number(limit) || 1000, 1), 5000)
    const found = []
    const missing = []
    for (const [serial, info] of state.index.serials) {
      if (info.material !== code || !info.inScope) continue
      const who = state.found.get(serial)
      const item = { serial, sloc: info.sloc, stockType: info.stockType }
      if (who) found.push({ ...item, place: who.place, byName: who.byName, at: who.at, source: who.source, document: who.document || '' })
      else missing.push(item)
    }
    const elsewhere = state.aggregate.serials.extra.filter(item => item.material === code)
    const matches = item => !needle || item.serial.includes(needle) || String(item.place || '').toUpperCase().includes(needle)
    found.sort((a, b) => b.at - a.at)
    missing.sort((a, b) => a.serial.localeCompare(b.serial))
    const pick = list => list.filter(matches).slice(0, max)
    // A missing serial another count of the status found: "Fundet i '…' på …".
    const elsewhereFound = missing.length ? await foundElsewhereFor(state) : new Map()
    const missingItems = pick(missing).map(item => (elsewhereFound.has(item.serial) ? { ...item, foundElsewhere: elsewhereFound.get(item.serial) } : item))
    return {
      material: code, description: entry.description, kind: entry.kind, serialManaged: entry.serialManaged,
      expected: found.length + missing.length,
      totals: { found: found.length, missing: missing.length, elsewhere: elsewhere.length },
      found: pick(found), missing: missingItems,
      elsewhere: pick(elsewhere.map(item => ({ serial: item.serial, sloc: item.sloc, stockType: item.stockType, place: item.place, byName: item.byName, at: item.at, source: item.source, outcome: item.outcome }))),
    }
  }
  /** Every serial of one material in the count's scope, found and missing, sorted by serial: the "Eksport" tab's Excel file. */
  async function serialExport(user, id, { material } = {}) {
    const state = await refresh(await load(user, id))
    const code = normalizeMaterial(material)
    const entry = state.index.materials.get(code)
    if (!entry) throw codeError('MATERIAL_NOT_FOUND', 'Materialet er ikke i optællingen')
    if (!entry.serialManaged) throw codeError('MATERIAL_NOT_SERIAL', 'Materialet har ikke serienumre')
    const found = []
    const missing = []
    for (const [serial, info] of state.index.serials) {
      if (info.material !== code || !info.inScope) continue
      const who = state.found.get(serial)
      const item = { serial, material: code, sloc: info.sloc, stockType: info.stockType }
      if (who) found.push({ ...item, place: who.place, byName: who.byName, at: who.at, source: who.source, document: who.document || '' })
      else missing.push(item)
    }
    const bySerial = (a, b) => a.serial.localeCompare(b.serial)
    return { countName: state.meta.name, material: code, description: entry.description, found: found.sort(bySerial), missing: missing.sort(bySerial) }
  }

  function areaOfPlace(state, place, own = []) {
    const name = String(place || '').toLowerCase()
    if (!name) return ''
    const sheet = state.placements.find(item => item.placement.toLowerCase() === name)
    if (sheet) return sheet.area
    const ownPlace = own.find(item => item.name.toLowerCase() === name)
    return ownPlace?.area || ''
  }

  function areaContext(user, state, place, context) {
    const area = areaOfPlace(state, place, context.own)
    if (!area) return { area: '', warning: null }
    const claim = context.claims[area]
    const email = lower(user.email)
    if (claim && now() - claim.lastActivity < CLAIM_IDLE_MS) {
      if (claim.email !== email) return { area, warning: { area, byName: claim.name } }
      const touched = state.claimTouched.get(area) || 0
      if (now() - touched > CLAIM_TOUCH_MS) {
        state.claimTouched.set(area, now())
        repo.setClaim(state.team, state.id, area, { ...claim, lastActivity: now() }).catch(() => {})
      }
    }
    return { area, warning: null }
  }

  // ---------- Scan context: what a scan needs from M:, cached per open count (and so per user) ----------
  // Afvisninger (slettet, låst status, afsluttet, ikke medlem) kommer med højst ~5 s forsinkelse; en kontekst, der
  // afviser, bruges aldrig fra cachen men hentes forfra, så en netop godkendt deltager kan scanne med det samme.
  let scanContextWarned = false
  let scanContextHungWarned = false

  const startTimer = (fn, ms) => {
    const timer = setTimer(fn, ms)
    timer?.unref?.()
    return timer
  }

  function fetchScanContext(state) {
    if (state.scanFetch && state.scanFetch.gen === state.scanGen) return state.scanFetch.promise
    const gen = state.scanGen
    const at = now()
    let hung = null
    const promise = Promise.all([
      repo.isDeleted(state.team, state.id).catch(() => false),
      repo.getMembers(state.team, state.id).catch(() => null),
      statusLocked(state.team, state.meta.statusId),
      repo.getOwnPlacements(state.team).catch(() => []),
      repo.getClaims(state.team, state.id).catch(() => ({})),
      materialLocks(state),
      repo.getApprovals(state.team, state.id).catch(() => ({})),
    ]).then(([deleted, members, locked, own, claims, locks, approvals]) => {
      const context = { at, deleted, locked, own, claims, locks, approvals }
      // Et sent svar (efter invalidering eller timeout) ignoreres.
      if (state.scanGen === gen) {
        adoptMembers(state, members)
        state.scanContext = context
      }
      return context
    }).finally(() => {
      clearTimer(hung)
      if (state.scanFetch?.promise === promise) state.scanFetch = null
      onScanContextRefreshed()
    })
    // Hænger drevet, slippes single-flight-pladsen efter 10 s, så en senere scanning kan starte en ny opfriskning.
    hung = startTimer(() => {
      if (state.scanFetch?.promise !== promise) return
      state.scanFetch = null
      state.scanGen = (state.scanGen || 0) + 1
      if (!scanContextHungWarned) console.error('CountPoint: scan context refresh hung, released after', SCAN_CONTEXT_HUNG_MS, 'ms')
      scanContextHungWarned = true
    }, SCAN_CONTEXT_HUNG_MS)
    state.scanFetch = { gen, promise }
    return promise
  }

  const refreshInBackground = state => fetchScanContext(state).catch(error => {
    if (!scanContextWarned) console.error('CountPoint: scan context refresh failed', error.code || error.message)
    scanContextWarned = true
    return null
  })

  /** Holder konteksten varm mens der scannes: én timer pr. åben optælling (= pr. bruger), stopper efter 2 min uden scanning. */
  function warmScanContext(state) {
    clearTimer(state.scanWarm)
    state.scanWarm = startTimer(() => {
      state.scanWarm = null
      if (state.scanWarmStopped || now() - state.lastScanAt >= SCAN_CONTEXT_WARM_IDLE_MS) return
      refreshInBackground(state)
      warmScanContext(state)
    }, SCAN_CONTEXT_WARM_MS)
  }

  function stopScanWarm(state) {
    clearTimer(state.scanWarm)
    state.scanWarm = null
    state.scanWarmStopped = true
  }

  const contextDenies = (user, state, context) => context.deleted || state.meta.status !== 'open' || !rightsOf(user, state, context.locked).canWrite

  async function scanContext(user, state) {
    const cached = state.scanContext
    if (cached && !contextDenies(user, state, cached)) {
      if (now() - cached.at < SCAN_CONTEXT_FRESH_MS) return cached
      // Kun første scanning efter en pause rammer en forældet kontekst (opvarmningen holder den ellers frisk).
      const refreshing = refreshInBackground(state)
      let timer
      const waited = new Promise(resolve => { timer = setTimeout(resolve, SCAN_CONTEXT_WAIT_MS, null) })
      const settled = await Promise.race([refreshing, waited]).finally(() => clearTimeout(timer))
      return settled || cached
    }
    return fetchScanContext(state)
  }

  /** The same checks, in the same order and with the same errors, as requireWriter – from the scan context. */
  function requireScanWriter(user, state, context) {
    if (context.deleted) {
      forget(state.team, state.id)
      throw deletedError()
    }
    const rights = rightsOf(user, state, context.locked)
    if (rights.locked) throw lockedError()
    if (state.meta.status !== 'open') throw codeError('COUNT_CLOSED', 'Optællingen er afsluttet')
    if (!rights.canWrite) throw codeError('COUNT_NOT_MEMBER', 'Du deltager ikke i optællingen')
    return rights
  }

  /** This client changed something the scan context holds: the next scan reads it again. */
  function dropScanContext(team, id = null) {
    for (const state of opened.values()) {
      if (state.team !== team || (id !== null && state.id !== id)) continue
      state.scanContext = null
      state.scanGen = (state.scanGen || 0) + 1
    }
  }

  async function scan(user, id, { serial, place } = {}) {
    const state = await load(user, id)
    const context = await scanContext(user, state)
    requireScanWriter(user, state, context)
    const normalized = normalizeSerial(scannedSerial(serial))
    const cleanPlace = clean(place, 60)
    const result = matchSerial(normalized, state.index, state.found)
    if (result.outcome === 'invalid') return { ...result, saved: false }
    const { area, warning } = areaContext(user, state, cleanPlace, context)
    const event = await state.journal.append({ type: 'scan', serial: normalized, place: cleanPlace, area })
    if (result.outcome !== 'duplicate') state.found.set(normalized, { by: event.by, byName: event.byName, at: event.at, place: cleanPlace, source: 'scan', eventId: event.id })
    state.lastScanAt = now()
    if (!state.scanWarmStopped) warmScanContext(state)
    let materialWarning = null
    if (result.outcome === 'found' && result.material) {
      const lock = context.locks[result.material]
      if (isApprovedStatus(context.approvals[result.material])) materialWarning = { kind: 'approved', byName: '' }
      else if (lock && !mayCount(lock, lower(user.email)) && !lockExpired(state, result.material, lock)) materialWarning = { kind: 'locked', byName: lock.name }
    }
    return { ...result, saved: true, eventId: event.id, areaWarning: warning, materialWarning, journal: state.journal.status() }
  }

  /** Takes a found serial out again (wrong scan, item that is not really there). Logged in the journal and undoable. */
  async function removeSerial(user, id, { serial } = {}) {
    const { state, rights } = await requireWriter(user, id)
    await refresh(state, true)
    // The exact value first, so a serial saved long (1.6.8) can still be removed; then as scanned (24 digits → last 18).
    let normalized = normalizeSerial(serial)
    if (!(normalized && state.found.has(normalized))) normalized = normalizeSerial(scannedSerial(serial))
    const previous = normalized && state.found.get(normalized)
    if (!previous) throw codeError('SERIAL_NOT_FOUND', 'Serienummeret er ikke registreret som fundet')
    const material = state.index.serials.get(normalized)?.material
    if (material) {
      const [locks, approvals] = await Promise.all([materialLocks(state), repo.getApprovals(state.team, state.id).catch(() => ({}))])
      if (isApprovedStatus(approvals[material])) throw codeError('MATERIAL_APPROVED', `${material} er godkendt – serienumre kan ikke fjernes`)
      const lock = locks[material]
      if (lock && !mayCount(lock, lower(user.email)) && !lockExpired(state, material, lock) && !rights.isOwner) throw codeError('MATERIAL_LOCKED', `${lock.name} tæller ${material}`)
    }
    const event = await state.journal.append({ type: 'serial-remove', serial: normalized, material: material || '' })
    await refresh(state, true)
    return { serial: normalized, material: material || null, previous: { byName: previous.byName, at: previous.at, place: previous.place }, eventId: event.id }
  }

  async function undo(user, id, { eventId } = {}) {
    const { state } = await requireWriter(user, id)
    const own = state.journal.events()
    const undone = new Set(own.filter(event => event.type === 'undo').map(event => event.target))
    const target = eventId
      ? own.find(event => event.id === eventId && event.type !== 'undo')
      : [...own].reverse().find(event => ['scan', 'import', 'line', 'line-delete', 'serial-remove'].includes(event.type) && !undone.has(event.id))
    if (!target || undone.has(target.id)) throw codeError('UNDO_NOT_FOUND', 'Der er ikke noget at fortryde')
    await state.journal.append({ type: 'undo', target: target.id })
    await refresh(state, true)
    return { undone: target }
  }

  function validateLine(state, input) {
    const material = String(input.material || '').trim().toUpperCase()
    if (!MATERIAL_PATTERN.test(material)) throw codeError('LINE_INVALID', 'Ugyldigt materialenummer')
    // The count document of a serial-managed material is built from its serials only, so a quantity would be lost there.
    if (state.index.materials.get(material)?.serialManaged) throw codeError('LINE_SERIAL_MANAGED', SERIAL_LINE_TEXT)
    const qty = Number(input.qty)
    if (!Number.isInteger(qty) || qty < 0 || qty > QTY_MAX) throw codeError('LINE_INVALID', 'Antal skal være et helt tal')
    const allowed = scopeStockTypes(state.snapshot.scope)
    const requested = ['unrestricted', 'blocked'].includes(input.stockType) ? input.stockType : null
    if (requested && !allowed.includes(requested)) throw codeError('LINE_INVALID', 'Lagertypen indgår ikke i optællingen')
    const stockType = requested || allowed[0]
    const known = state.snapshot.stock.filter(line => line.inScope && state.snapshot.materials[line.m].material === material).map(line => line.sloc)
    let sloc = String(input.sloc || '').trim().toUpperCase()
    if (!sloc) sloc = known[0] || state.snapshot.scope.slocs[0]
    if (!state.snapshot.scope.slocs.includes(sloc)) throw codeError('LINE_INVALID', 'Ugyldig storage location')
    const place = clean(input.place, 60)
    if (!place) throw codeError('LINE_INVALID', 'Vælg en placering')
    return { material, qty, stockType, sloc, place, status: input.status === 'error' ? 'error' : 'counted', comment: clean(input.comment, 200) }
  }

  /** Quantity lines on a serial-managed material, saved before LINE_SERIAL_MANAGED: they count in the difference, not in the count document. */
  const serialLinesOf = (state, code) => (state.index.materials.get(code)?.serialManaged ? state.aggregate.lines.filter(line => line.material === code) : [])
  /** Approved or posted serial-managed materials whose approval held quantity lines (linesAtApproval); from the journal, not today's lines. */
  const approvedWithLines = (state, approvals) => linesAtApproval({ approvals, events: state.events || [], serialManaged: material => Boolean(state.index.materials.get(material)?.serialManaged) })
  const approvedWithLinesError = code => codeError('APPROVED_WITH_SERIAL_LINES', approvedWithLinesText(code))
  const serialLinesError = code => codeError('APPROVAL_SERIAL_LINES', `${code} har tællelinjer med antal, men materialet har serienumre. Slet linjerne under Tilbehør og tællelister, før materialet kan godkendes.`)

  async function saveLine(user, id, input = {}) {
    const { state } = await requireWriter(user, id)
    const line = validateLine(state, input)
    await takeMaterial(user, state, line.material)
    const lineId = typeof input.lineId === 'string' && /^[a-z0-9-]{3,64}$/i.test(input.lineId) ? input.lineId : `ln-${newId()}`
    const own = await repo.getOwnPlacements(state.team).catch(() => [])
    const area = clean(input.area, 12).toUpperCase() || areaOfPlace(state, line.place, own)
    const event = await state.journal.append({ type: 'line', lineId, ...line, area })
    await refresh(state, true)
    return { lineId, eventId: event.id }
  }

  async function deleteLine(user, id, { lineId } = {}) {
    const { state } = await requireWriter(user, id)
    if (typeof lineId !== 'string' || !lineId) throw codeError('LINE_INVALID')
    await state.journal.append({ type: 'line-delete', lineId })
    await refresh(state, true)
    return { ok: true }
  }

  function parseSerialList(text) {
    return String(text || '').split(/[\r\n\t,;]+/).map(item => item.trim()).filter(Boolean)
  }

  function checkSerials(state, raw) {
    const seen = new Set()
    const result = { total: raw.length, invalid: 0, repeated: 0, found: 0, blocked: 0, move: 0, duplicate: 0, otherSloc: 0, otherCount: 0, outside: 0, unknown: 0 }
    const accepted = []
    for (const value of raw) {
      const serial = normalizeSerial(value)
      if (!serial) { result.invalid += 1; continue }
      if (seen.has(serial)) { result.repeated += 1; continue }
      seen.add(serial)
      const match = matchSerial(serial, state.index, state.found)
      if (match.outcome === 'found') { result.found += 1; if (match.blocked) result.blocked += 1; if (match.move) result.move += 1 }
      else if (match.outcome === 'duplicate') result.duplicate += 1
      else if (match.outcome === 'other-sloc') result.otherSloc += 1
      else if (match.outcome === 'other-count') result.otherCount += 1
      else if (match.outcome === 'outside') result.outside += 1
      else result.unknown += 1
      if (match.outcome !== 'duplicate') accepted.push(serial)
    }
    return { result, accepted }
  }

  async function importSerials(user, id, { text, serials, place, document = null, dryRun = true } = {}) {
    const { state } = await requireWriter(user, id)
    const cleanPlace = clean(place, 60)
    if (!cleanPlace) throw codeError('IMPORT_INVALID', 'Angiv hvor serienumrene står (fx "Palle 14.2")')
    const matdoc = document ? normalizeMatdoc(document) : null
    if (document && !matdoc) throw codeError('IMPORT_INVALID', 'Ugyldigt materialedokument')
    if (typeof text === 'string' && text.length > IMPORT_TEXT_MAX) throw codeError('IMPORT_TOO_LARGE', `Højst ${IMPORT_MAX} serienumre ad gangen`)
    const raw = Array.isArray(serials) ? serials.map(String) : parseSerialList(text).map(scannedSerial)
    if (raw.length > IMPORT_MAX) throw codeError('IMPORT_TOO_LARGE', `Højst ${IMPORT_MAX} serienumre ad gangen`)
    await refresh(state, true)
    const { result, accepted } = checkSerials(state, raw)
    if (dryRun) return { dryRun: true, ...result, toImport: accepted.length }
    if (!accepted.length) throw codeError('IMPORT_EMPTY', 'Der er ingen nye serienumre at importere')
    const own = await repo.getOwnPlacements(state.team).catch(() => [])
    const event = await state.journal.append({ type: 'import', importId: newId(), place: cleanPlace, area: areaOfPlace(state, cleanPlace, own), serials: accepted, ...(matdoc ? { document: matdoc } : {}) })
    await refresh(state, true)
    return { dryRun: false, ...result, imported: accepted.length, eventId: event.id }
  }

  /** Serial numbers of a material document from SAP (ZMS_REP/ZMS_PREP), checked against the count before import. */
  async function lookupMatdoc(user, id, { document } = {}) {
    const { state } = await requireWriter(user, id)
    const fetched = await fetcher.fetchMatdoc({ team: state.team, document })
    await refresh(state, true)
    const serials = [...new Set(fetched.rows.map(row => row.serial))]
    const previous = activeEvents(state.events || []).filter(event => event.type === 'import' && event.document === fetched.document).pop()
    const checked = checkSerials(state, serials)
    return {
      document: fetched.document,
      transaction: fetched.transaction,
      serials,
      materials: matdocMaterials(fetched.rows),
      check: { dryRun: true, ...checked.result, toImport: checked.accepted.length },
      alreadyImported: previous ? { byName: previous.byName, at: previous.at, place: previous.place } : null,
    }
  }

  function matdocMaterials(rows) {
    const materials = new Map()
    for (const row of rows) {
      const entry = materials.get(row.material) || { material: row.material, description: row.description, count: 0 }
      entry.count += 1
      materials.set(row.material, entry)
    }
    return [...materials.values()].sort((a, b) => b.count - a.count || a.material.localeCompare(b.material))
  }

  // ---------- Material document for the whole team ----------
  /** Per count: the serials of its SAP figures (indexSnapshot), kept while the snapshot is the same. */
  const matdocIndexes = new Map()
  /** Per count: its journal chunk cache for importsOfDocument (a full chunk never changes). */
  const matdocChunks = new Map()

  const openedState = (team, id) => [...opened.values()].find(state => state.team === team && state.id === id) || null

  /**
   * The team's open counts with the serials of their SAP figures, read from the snapshots only. No count is opened: that
   * would start its journal and heartbeats, and this PC would look like it takes part in counts it never opened.
   * A snapshot is read only when the count list's fetchedAt (written with every "Hent SAP igen") differs from the one
   * held here, or from the count open on this PC.
   */
  async function openCountSerials(team) {
    const list = (await repo.listCounts(team)).filter(entry => entry.status === 'open' && !entry.creating)
    const ids = new Set(list.map(entry => `${team}:${entry.id}`))
    for (const cache of [matdocIndexes, matdocChunks]) for (const key of cache.keys()) if (key.startsWith(`${team}:`) && !ids.has(key)) cache.delete(key)
    return Promise.all(list.map(async entry => {
      const local = openedState(team, entry.id)
      if (local && entry.fetchedAt && local.snapshot.fetchedAt === entry.fetchedAt) return { id: entry.id, name: entry.name, fetchedAt: local.snapshot.fetchedAt, serials: local.index.serials }
      const key = `${team}:${entry.id}`
      let cached = matdocIndexes.get(key)
      if (cached && entry.fetchedAt && cached.fetchedAt === entry.fetchedAt) return { id: entry.id, name: entry.name, fetchedAt: cached.fetchedAt, serials: cached.serials }
      let snapshot
      try {
        snapshot = await repo.getSnapshot(team, entry.id)
      } catch {
        snapshot = null
      }
      // A count left out could make a pallet look like it belongs to one count only.
      if (!snapshot) throw codeError('STORAGE_UNAVAILABLE')
      if (!cached || cached.fetchedAt !== snapshot.fetchedAt) matdocIndexes.set(key, (cached = { fetchedAt: snapshot.fetchedAt, serials: indexSnapshot(snapshot).serials }))
      return { id: entry.id, name: entry.name, fetchedAt: snapshot.fetchedAt, serials: cached.serials }
    }))
  }

  /** Imports of `document` in the open counts other than `exceptId`, read from their journals without opening them. Never throws. */
  async function importsOfDocument(team, counts, document, exceptId) {
    const remote = storeFor(team)
    let keys = null
    const found = await Promise.all(counts.filter(count => count.id !== exceptId).map(async count => {
      try {
        const local = openedState(team, count.id)
        let events
        if (local && now() - local.refreshedAt < ELSEWHERE_MS) events = mergedEvents(local)
        else {
          keys ||= remote.keysAsync()
          const key = `${team}:${count.id}`
          if (!matdocChunks.has(key)) matdocChunks.set(key, new Map())
          events = (await readJournals({ remote, countId: count.id, cache: matdocChunks.get(key), keys: await keys })).events
        }
        return activeEvents(events)
          .filter(event => event.type === 'import' && event.document && normalizeMatdoc(event.document) === document)
          .map(event => ({ countName: count.name, byName: event.byName, at: event.at, place: event.place }))
      } catch (error) {
        console.error('CountPoint: journals of another count unavailable', error.code || error.message)
        return []
      }
    }))
    return found.flat().sort((a, b) => b.at - a.at)
  }

  const cleanSerials = serials => {
    if (!Array.isArray(serials)) throw codeError('IMPORT_INVALID', 'Der er ingen serienumre')
    if (serials.length > IMPORT_MAX) throw codeError('IMPORT_TOO_LARGE', `Højst ${IMPORT_MAX} serienumre ad gangen`)
    return serials.map(String)
  }

  /**
   * A material document from SAP for the whole team: which open count it belongs to (matdocTarget) and, when that is one
   * count, the same check as an import there. Only that count is opened.
   */
  async function lookupTeamMatdoc(user, { document } = {}) {
    const team = teamOf(user)
    const fetched = await fetcher.fetchMatdoc({ team, document })
    const serials = [...new Set(fetched.rows.map(row => row.serial))]
    const counts = await openCountSerials(team)
    const target = matdocTarget({ serials, counts })
    const result = { document: fetched.document, transaction: fetched.transaction, serials, materials: matdocMaterials(fetched.rows), target, openCounts: counts.length, canImport: false, reason: null, check: null, alreadyImported: null, importedElsewhere: [] }
    if (target.outcome !== 'ok') return result
    const matdoc = normalizeMatdoc(fetched.document)
    const [state, importedElsewhere] = await Promise.all([
      load(user, target.countId).then(state => refresh(state, true)),
      matdoc ? importsOfDocument(team, counts, matdoc, target.countId) : [],
    ])
    const rights = await access(user, state)
    const previous = matdoc ? activeEvents(state.events || []).filter(event => event.type === 'import' && event.document && normalizeMatdoc(event.document) === matdoc).pop() : null
    const checked = checkSerials(state, serials)
    return {
      ...result,
      canImport: rights.canWrite,
      reason: rights.canWrite ? null : rights.locked ? 'locked' : state.meta.status !== 'open' ? 'closed' : 'not-member',
      check: { dryRun: true, ...checked.result, toImport: checked.accepted.length },
      alreadyImported: previous ? { byName: previous.byName, at: previous.at, place: previous.place } : null,
      importedElsewhere,
    }
  }

  /** Imports the document in the count of the lookup; the decision is made again, so a change since then never imports it in the wrong count. */
  async function importTeamMatdoc(user, { document, place, serials, countId } = {}) {
    const team = teamOf(user)
    if (!normalizeMatdoc(document)) throw codeError('IMPORT_INVALID', 'Ugyldigt materialedokument')
    const list = cleanSerials(serials)
    const target = matdocTarget({ serials: list, counts: await openCountSerials(team) })
    if (target.outcome !== 'ok' || target.countId !== countId) throw codeError('MATDOC_TARGET_CHANGED', 'Optællingerne har ændret sig siden opslaget. Slå dokumentet op igen')
    const result = await importSerials(user, countId, { serials: list, place, document, dryRun: false })
    return { ...result, countId, countName: target.countName }
  }

  /** Every serial of the document with its storage location, stock type and count, for the Excel sheet of a refused import. */
  async function teamMatdocExport(user, { document, serials } = {}) {
    const team = teamOf(user)
    const target = matdocTarget({ serials: cleanSerials(serials), counts: await openCountSerials(team) })
    return { document: clean(document, 40), rows: target.rows }
  }

  // ---------- Members and areas ----------
  async function requestJoin(user, id) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    if (rights.member?.status === 'approved') return rights.member
    if (rights.byRole) return { email: lower(user.email), name: user.fullName || user.email, role: 'participant', status: 'approved', byRole: true }
    const value = { email: lower(user.email), name: user.fullName || user.email, role: 'participant', status: 'requested', requestedAt: now() }
    await repo.setMember(state.team, state.id, value.email, value)
    return value
  }

  async function decideMember(user, id, { email, approve } = {}) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    if (!rights.canDecideMembers) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige, en admin eller en manager kan godkende deltagere')
    const target = rights.members[lower(email)]
    if (!target || target.role === 'owner') throw codeError('MEMBER_NOT_FOUND')
    const value = { ...target, status: approve ? 'approved' : 'rejected', decidedBy: me(user), decidedAt: now() }
    await repo.setMember(state.team, state.id, target.email, value)
    return value
  }

  async function claimArea(user, id, { area } = {}) {
    const { state } = await requireWriter(user, id)
    const name = clean(area, 12).toUpperCase()
    if (!name) throw codeError('CLAIM_INVALID')
    const claims = await repo.getClaims(state.team, state.id)
    const existing = claims[name]
    if (existing && existing.email !== lower(user.email) && now() - existing.lastActivity < CLAIM_IDLE_MS) throw codeError('CLAIM_TAKEN', `${existing.name} tæller allerede område ${name}`)
    const value = { email: lower(user.email), name: user.fullName || user.email, at: now(), lastActivity: now() }
    await repo.setClaim(state.team, state.id, name, value)
    return { area: name, ...value }
  }

  async function releaseArea(user, id, { area } = {}) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    const name = clean(area, 12).toUpperCase()
    const claim = (await repo.getClaims(state.team, state.id))[name]
    if (!claim) return { ok: true }
    if (claim.email !== lower(user.email) && !rights.isOwner) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige kan frigive andres områder')
    await repo.deleteClaim(state.team, state.id, name)
    return { ok: true }
  }

  // ---------- Material locks: one counter per material, plus the helpers they allow ----------
  const isApprovedStatus = approval => ['approved', 'posted'].includes(approval?.status)
  const mayCount = (lock, email) => !lock || lock.email === email || Boolean(lock.helpers?.[email])
  const peopleOf = map => Object.entries(map || {}).map(([email, entry]) => ({ email, name: entry.name, at: entry.at }))
  const lockView = (state, material, lock) => ({ material, holder: { email: lock.email, name: lock.name }, at: lock.at, idleSince: lockExpired(state, material, lock) ? lockActivity(state, material, lock) : null, helpers: peopleOf(lock.helpers), requests: peopleOf(lock.requests) })
  const materialLocks = state => repo.getMaterialLocks(state.team, state.id).catch(() => ({}))

  /** Each person's latest line or scan per material, from the count's events; worked out again only when they change. */
  function lockActivities(state) {
    if (state.lockActivity?.events === state.events) return state.lockActivity.latest
    const latest = new Map()
    const touch = (by, material, at) => {
      if (!material) return
      const key = `${lower(by)}|${material}`
      if (!(latest.get(key) >= at)) latest.set(key, at)
    }
    for (const event of state.events || []) {
      if (event.type === 'line') touch(event.by, String(event.material || '').toUpperCase(), event.at)
      else if (event.type === 'scan') touch(event.by, state.index.serials.get(event.serial)?.material, event.at)
      else if (event.type === 'import') for (const serial of event.serials || []) touch(event.by, state.index.serials.get(serial)?.material, event.at)
    }
    state.lockActivity = { events: state.events, latest }
    return latest
  }

  /** Newest line or scan on the material by the holder or one of the helpers: anyone counting on the lock keeps it. */
  const lockActivity = (state, material, lock) => {
    const latest = lockActivities(state)
    return Math.max(lock.at || 0, ...[lock.email, ...Object.keys(lock.helpers || {})].map(email => latest.get(`${lower(email)}|${material}`) || 0))
  }
  /** A lock lapses when its holder and helpers have made no line or scan on the material for LOCK_IDLE_MS: the material is free again. */
  const lockExpired = (state, material, lock) => now() - lockActivity(state, material, lock) >= LOCK_IDLE_MS

  /** The lock that keeps `email` from counting the material, or null. One that looks idle is checked against fresh events first. */
  async function blockingLock(state, material, lock, email) {
    if (!lock || mayCount(lock, email)) return null
    if (!lockExpired(state, material, lock)) return lock
    await refresh(state, true)
    return lockExpired(state, material, lock) ? null : lock
  }

  function materialCode(state, material) {
    const code = String(material || '').trim().toUpperCase()
    if (!MATERIAL_PATTERN.test(code) || !state.index.materials.has(code)) throw codeError('MATERIAL_NOT_FOUND', 'Materialet er ikke i optællingen')
    return code
  }

  /** Takes the material for the user, or lets them in when they already hold it or were allowed. */
  async function takeMaterial(user, state, code) {
    const email = lower(user.email)
    // Read first: a write to M: takes seconds, and most choices change nothing (already yours, or someone else's).
    const [approvals, locks] = await Promise.all([repo.getApprovals(state.team, state.id).catch(() => ({})), materialLocks(state)])
    if (isApprovedStatus(approvals[code])) throw codeError('MATERIAL_APPROVED', `${code} er godkendt og tælles ikke længere`)
    const known = locks[code]
    if (known && mayCount(known, email)) return lockView(state, code, known)
    if (await blockingLock(state, code, known, email)) throw codeError('MATERIAL_LOCKED', `${known.name} tæller ${code} – anmod om at tælle med`)
    return repo.changeMaterialLocks(state.team, state.id, all => {
      const lock = all[code]
      if (lock && mayCount(lock, email)) return { all, result: lockView(state, code, lock) }
      if (lock && !lockExpired(state, code, lock)) throw codeError('MATERIAL_LOCKED', `${lock.name} tæller ${code} – anmod om at tælle med`)
      // Free, or idle for an hour: taken over, and the idle lock's helpers and requests lapse with it.
      all[code] = { email, name: user.fullName || user.email, at: now(), helpers: {}, requests: {} }
      return { all, result: lockView(state, code, all[code]) }
    })
  }

  async function lockMaterial(user, id, { material } = {}) {
    const { state } = await requireWriter(user, id)
    return takeMaterial(user, state, materialCode(state, material))
  }

  async function requestMaterial(user, id, { material } = {}) {
    const { state } = await requireWriter(user, id)
    const code = materialCode(state, material)
    const email = lower(user.email)
    // A lock that looks idle is checked against fresh events first, so a request never becomes a takeover by mistake.
    if (!(await blockingLock(state, code, (await materialLocks(state))[code], email))) return takeMaterial(user, state, code)
    const result = await repo.changeMaterialLocks(state.team, state.id, all => {
      const lock = all[code]
      if (!lock || mayCount(lock, email) || lockExpired(state, code, lock)) return { all, result: null }
      lock.requests = { ...(lock.requests || {}), [email]: { name: user.fullName || user.email, at: now() } }
      return { all, result: lockView(state, code, lock) }
    })
    return result || takeMaterial(user, state, code)
  }

  async function answerMaterialRequest(user, id, { material, email, allow } = {}) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    const code = materialCode(state, material)
    const asker = lower(email)
    return repo.changeMaterialLocks(state.team, state.id, all => {
      const lock = all[code]
      if (!lock?.requests?.[asker]) throw codeError('REQUEST_NOT_FOUND', 'Anmodningen findes ikke (længere)')
      if (lock.email !== lower(user.email) && !rights.isOwner && !rights.byRole) throw codeError('COUNT_OWNER_ONLY', 'Kun den, der tæller materialet, den ansvarlige, en admin eller en manager kan svare')
      const request = lock.requests[asker]
      delete lock.requests[asker]
      if (allow === true) lock.helpers = { ...(lock.helpers || {}), [asker]: { name: request.name, at: now() } }
      return { all, result: lockView(state, code, lock) }
    })
  }

  async function releaseMaterial(user, id, { material } = {}) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    const code = String(material || '').trim().toUpperCase()
    const email = lower(user.email)
    await repo.changeMaterialLocks(state.team, state.id, all => {
      const lock = all[code]
      if (!lock) return { all, result: null }
      if (lock.helpers?.[email] && lock.email !== email) delete lock.helpers[email]
      else if (lock.email === email || rights.isOwner || rights.byRole) delete all[code]
      else throw codeError('COUNT_OWNER_ONLY', 'Kun den, der tæller materialet, den ansvarlige, en admin eller en manager kan frigive det')
      return { all, result: null }
    })
    return { ok: true }
  }

  /** "Send til godkendelse": everything is found (or the difference is accepted); the manager is told, the lock is released. */
  async function submitMaterial(user, id, { material, comment = '', acceptDiff = false } = {}) {
    const { state, rights } = await requireWriter(user, id)
    const code = materialCode(state, material)
    const email = lower(user.email)
    const lock = await blockingLock(state, code, (await materialLocks(state))[code], email)
    if (lock && !rights.isOwner) throw codeError('MATERIAL_LOCKED', `${lock.name} tæller ${code}`)
    const approvals = await repo.getApprovals(state.team, state.id).catch(() => ({}))
    if (isApprovedStatus(approvals[code])) throw codeError('MATERIAL_APPROVED', `${code} er allerede godkendt`)
    await requireSynced(state)
    await refresh(state, true)
    if (serialLinesOf(state, code).length) throw serialLinesError(code)
    const rows = state.aggregate.rows.filter(row => row.material === code)
    const sum = key => rows.reduce((total, row) => total + (row[key] || 0), 0)
    const diff = sum('diff')
    if (diff !== 0 && acceptDiff !== true) throw codeError('SUBMIT_HAS_DIFF', `Der er en difference på ${diff > 0 ? '+' : ''}${diff} stk. på ${code}`)
    const value = { status: 'submitted', by: me(user), at: now(), sapQty: sum('sapQty'), counted: sum('counted'), diff, comment: clean(comment, 300) }
    // Two different files, so the approval and the released lock are written at the same time. The approval is checked
    // again under its lock (approved or posted on another PC meanwhile) and keeps the log of undone "Bogført i SAP" marks.
    const [submitted] = await Promise.all([
      repo.changeApprovals(state.team, state.id, all => {
        if (isApprovedStatus(all[code])) throw codeError('MATERIAL_APPROVED', `${code} er allerede godkendt`)
        all[code] = all[code]?.unposts?.length ? { ...value, unposts: all[code].unposts } : value
        return { all, result: all[code] }
      }),
      repo.changeMaterialLocks(state.team, state.id, all => { delete all[code]; return { all, result: null } }).catch(() => {}),
    ])
    return submitted
  }

  // ---------- Notifications for the Hub's bell (and Windows) ----------
  /**
   * What waits for the user in the team's open counts, worked out from the counts' own files, so an answer given on one
   * PC removes it everywhere and nothing extra is written. A short cache keeps several windows to one round of reads.
   */
  const noticeCache = new Map()
  async function notifications(user) {
    const team = teamOf(user)
    const email = lower(user.email)
    const cacheKey = `${team}:${email}:${takesPartByRole(user)}:${isManager(user)}`
    const hit = noticeCache.get(cacheKey)
    if (hit && now() - hit.at < NOTICE_CACHE_MS) return hit.value
    const open = (await repo.listCounts(team)).filter(entry => entry.status === 'open')
    const read = await Promise.all(open.map(entry => Promise.all([repo.getMembers(team, entry.id).catch(() => ({})), repo.getApprovals(team, entry.id).catch(() => ({}))])))
    const recent = at => typeof at === 'number' && now() - at < NOTICE_MAX_AGE_MS
    const value = []
    open.forEach((entry, index) => {
      const [members, approvals] = read[index]
      const count = { countId: entry.id, countName: entry.name }
      const decides = takesPartByRole(user) || lower(entry.owner?.email) === email
      for (const member of Object.values(members)) {
        if (!member || member.role === 'owner') continue
        const who = lower(member.email)
        if (member.status === 'requested' && decides && who !== email) value.push({ type: 'join-request', ...count, email: who, name: member.name || who, at: member.requestedAt || 0 })
        if (who === email && ['approved', 'rejected'].includes(member.status) && recent(member.decidedAt) && lower(member.decidedBy?.email) !== email) value.push({ type: 'join-decided', ...count, approved: member.status === 'approved', name: member.decidedBy?.name || '', at: member.decidedAt })
      }
      for (const [material, approval] of Object.entries(approvals)) {
        if (approval?.status === 'submitted' && isManager(user) && lower(approval.by?.email) !== email) value.push({ type: 'submitted', ...count, material, name: approval.by?.name || '', at: approval.at || 0, diff: typeof approval.diff === 'number' ? approval.diff : null })
        if (approval?.status === 'returned' && lower(approval.submittedBy?.email) === email && lower(approval.by?.email) !== email && recent(approval.at)) value.push({ type: 'returned', ...count, material, name: approval.by?.name || '', comment: approval.comment || '', at: approval.at })
      }
    })
    noticeCache.set(cacheKey, { at: now(), value })
    return value
  }

  // ---------- Close, reopen, re-fetch ----------
  /** This PC's scans must be on M: before others rely on them (approval, closing). */
  async function requireSynced(state) {
    const synced = await state.journal.flush()
    if (!synced.ok) throw codeError('STORAGE_UNAVAILABLE', `${synced.pending} registreringer fra denne PC er ikke sendt til M: endnu – prøv igen om lidt`)
  }

  async function ownerAction(user, id) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    if (!rights.isOwner) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige kan gøre det')
    return state
  }

  /** Fetching SAP again for the count: the owner, a manager or an Optælling admin. */
  async function sapAction(user, id) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (rights.locked) throw lockedError()
    if (!canFetchDoc(user, rights)) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige, en admin eller en manager kan hente data fra SAP igen')
    return state
  }

  async function closeCount(user, id) {
    const state = await ownerAction(user, id)
    await requireSynced(state)
    await refresh(state, true)
    const approvals = await repo.getApprovals(state.team, state.id).catch(() => ({}))
    const aggregate = applyApprovals(state.aggregate, approvals)
    const progress = computeProgress({ snapshot: state.snapshot, aggregate, countLists: state.countLists, events: state.events || [], approvals, now: now() })
    // The summary and the meta are different files: both writes run at the same time.
    const [, meta] = await Promise.all([
      saveSummary(state, progress, aggregate, true),
      repo.updateMeta(state.team, state.id, { status: 'closed', closedAt: now(), closedBy: me(user) }),
    ])
    state.meta = meta
    return state.meta
  }

  async function reopenCount(user, id) {
    const state = await ownerAction(user, id)
    state.meta = await repo.updateMeta(state.team, state.id, { status: 'open', reopenedAt: now(), reopenedBy: me(user) })
    return state.meta
  }

  async function previewRefetch(user, id) {
    const state = await sapAction(user, id)
    if (state.meta.status !== 'open') throw codeError('COUNT_CLOSED', 'Genåbn optællingen først')
    const fetched = await fetcher.fetchPlant({ onProgress: step => emit('sap:fetch-progress', { step }) })
    // The SAP export takes minutes: the differences are shown against what the count holds now (another PC may have fetched
    // meanwhile), so the snapshot is read again at once, even if a read was tried less than 30 s ago.
    state.snapshotTriedAt = 0
    await refresh(state, true)
    const snapshot = buildSnapshot({ team: state.team, scope: state.snapshot.scope, mb52: fetched.mb52, serials: fetched.serials, rulesByTeam: await rulesByTeam(state.team), exclusions: state.snapshot.excluded.manual, fetchedAt: fetched.fetchedAt, fetchedBy: lower(user.email) })
    const token = crypto.randomBytes(16).toString('hex')
    for (const [key, value] of pending) if (value.countId === state.id || now() - value.at > PENDING_TTL_MS) pending.delete(key)
    pending.set(token, { at: now(), email: lower(user.email), team: state.team, countId: state.id, snapshot, basedOn: state.meta.fetchedAt })
    const approvals = await repo.getApprovals(state.team, state.id).catch(() => ({}))
    const diff = diffSnapshots(state.snapshot, snapshot)
    for (const change of diff.changes) if (['approved', 'posted'].includes(approvals[change.material]?.status)) change.frozen = true
    return { token, diff }
  }

  async function applyRefetch(user, id, { token } = {}) {
    const state = await sapAction(user, id)
    const entry = pending.get(token)
    if (!entry || entry.countId !== state.id || entry.email !== lower(user.email) || !entry.snapshot) throw codeError('PREVIEW_EXPIRED', 'Hent data fra SAP igen')
    if (state.meta.status !== 'open') throw codeError('COUNT_CLOSED', 'Genåbn optællingen først')
    // Checked under the meta's lock, so a preview made before another PC's "Hent SAP igen" never puts older figures back.
    // The meta is written before the snapshot: a refused apply writes nothing, and other PCs wait for the snapshot.
    const { meta, indexWritten } = await repo.updateMeta(state.team, state.id, { fetchedAt: entry.snapshot.fetchedAt }, {
      check: stored => {
        if (stored.status !== 'open') throw codeError('COUNT_CLOSED', 'Genåbn optællingen først')
        // This preview's own meta is already written (the snapshot write failed): only the snapshot is left.
        if (entry.metaWritten && stored.fetchedAt === entry.snapshot.fetchedAt) return {}
        if (stored.fetchedAt !== entry.basedOn || !(entry.snapshot.fetchedAt > stored.fetchedAt)) throw codeError('REFETCH_OUTDATED', 'En anden har hentet SAP igen imens. Hent igen for at se forskellene.')
        // Set under the lock, just before the commit: if anything fails after it, the same preview can finish the job.
        entry.metaWritten = true
        return { snapshotVersion: (stored.snapshotVersion || 1) + 1 }
      },
    }).catch(error => {
      if (error.code === 'REFETCH_OUTDATED') pending.delete(token)
      throw error
    })
    state.meta = meta
    // The count list's copy of fetchedAt (never failing) is written while the snapshot is.
    await Promise.all([repo.replaceSnapshot(state.team, state.id, entry.snapshot), indexWritten])
    pending.delete(token)
    installSnapshot(state, entry.snapshot)
    if (localCache) localCache.save(state.team, state.id, 'expected', entry.snapshot).catch(() => {})
    await refresh(state, true)
    return state.meta
  }

  // ---------- Approval (managers) ----------
  const postedError = code => codeError('COUNT_MATERIAL_POSTED', `${code} er bogført i SAP og kan ikke ændres. Lav en ny optælling, hvis der skal rettes mere.`)
  /** The SAP count document (not deleted, not a reservation left by a crash) that holds the material, if any. */
  const activePiDoc = (docs, code) => Object.values(docs).find(doc => doc.status !== 'deleted' && !(doc.status === 'creating' && now() - (doc.startedAt || 0) >= RESERVATION_MS) && doc.lines?.some(line => line.material === code))

  /**
   * Approving a material whose missing serials another count of the status found is refused once (APPROVAL_FOUND_ELSEWHERE,
   * "Gælder: <serials>"): a warning, approved when every such serial is on `confirmFoundElsewhere` (the list shown).
   */
  async function setApproval(user, id, { material, status, comment = '', confirmFoundElsewhere = [] } = {}) {
    const state = status === 'approved' ? await refresh(await load(user, id), true) : await load(user, id)
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan godkende')
    await assertStatusOpen(state.team, state.meta)
    const code = normalizeMaterial(material)
    if (!['approved', 'returned', 'posted', 'reset'].includes(status)) throw codeError('APPROVAL_INVALID')
    // "Bogført i SAP" comes only from posting the SAP document (markPosted): a mark by hand kept the material off every document.
    if (status === 'posted') throw codeError('APPROVAL_INVALID', 'Bogført i SAP sættes, når SAP-dokumentet bogføres (Bogfør)')
    if (status === 'returned' && !clean(comment, 300)) throw codeError('APPROVAL_INVALID', 'Skriv hvorfor materialet sendes tilbage')
    if (status === 'returned' || status === 'reset') {
      // The numbers on an SAP count document must not change underneath it: delete the document first.
      const active = activePiDoc(await repo.getPiDocs(state.team, state.id).catch(() => ({})), code)
      if (active?.status === 'posted') throw postedError(code)
      if (active) {
        // Approved with quantity lines: a reset alone does not do; the whole way out is told at once.
        const withLines = approvedWithLines(state, { [code]: (await repo.getApprovals(state.team, state.id).catch(() => ({})))[code] }).has(code)
        throw codeError('PIDOC_ACTIVE', activeDocText(code, active, withLines))
      }
    }
    const by = me(user)
    const at = now()
    const frozen = status === 'approved' ? freezeRows(state.aggregate.rows, code, state.aggregate.serials.missing) : null
    const serialLines = status === 'approved' ? serialLinesOf(state, code) : []
    // Asked before the lock (a write to M: can take long, the warning should not wait for it); only reads.
    const elsewhere = status === 'approved' && !serialLines.length && state.aggregate.serials.missing.some(item => item.material === code) ? missingFoundElsewhere(state, await foundElsewhereFor(state, ELSEWHERE_APPROVAL_MS), code) : []
    if (elsewhere.length && !confirmedAll(elsewhere, confirmFoundElsewhere)) throw foundElsewhereError(elsewhere)
    // Checked and written under the lock: a "Bogført i SAP" from another PC that a cached read has not seen yet is never overwritten.
    const write = repo.changeApprovals(state.team, state.id, all => {
      const current = all[code]
      // Posted is final: a reset would let numbers counted afterwards be posted in SAP a second time.
      if (current?.status === 'posted') throw postedError(code)
      if (serialLines.length) throw serialLinesError(code)
      // The log of undone "Bogført i SAP" marks follows the material.
      const log = current?.unposts?.length ? { unposts: current.unposts } : {}
      all[code] = status === 'reset' ? { status: 'open', by, at, ...log }
        : status === 'approved' ? { status, comment: clean(comment, 300), by, at, frozen, ...(elsewhere.length ? { confirmedFoundElsewhere: [...elsewhere].sort() } : {}), ...log }
        // Who sent it to approval is told that it came back (the Hub's notifications).
        : { status, comment: clean(comment, 300), by, at, submittedBy: current?.status === 'submitted' ? current.by : current?.submittedBy || null, ...log }
      return { all, result: all[code] }
    })
    // Approval and material locks are different files: an approved material's lock is released in the same round.
    const [value] = await Promise.all([
      write,
      status === 'approved' ? repo.changeMaterialLocks(state.team, state.id, all => { delete all[code]; return { all, result: null } }).catch(() => {}) : null,
    ])
    return value
  }

  /**
   * Like setApproval, a material with missing serials found in another count of the status is not approved over the
   * warning the first time: APPROVAL_FOUND_ELSEWHERE lists the serials, and all are approved once they are confirmed.
   */
  async function approveAllWithoutDifference(user, id, { confirmFoundElsewhere = [] } = {}) {
    const state = await refresh(await load(user, id), true)
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan godkende')
    await assertStatusOpen(state.team, state.meta)
    const byMaterial = new Map()
    for (const row of state.aggregate.rows) {
      const entry = byMaterial.get(row.material) || { diff: false }
      if (row.diff !== 0) entry.diff = true
      byMaterial.set(row.material, entry)
    }
    const by = me(user)
    const at = now()
    // A serial-managed material with quantity lines waits until they are deleted (setApproval refuses it the same way).
    const candidates = [...byMaterial].filter(([material, entry]) => !entry.diff && !serialLinesOf(state, material).length).map(([material]) => material)
    const withMissing = new Set(state.aggregate.serials.missing.map(item => item.material))
    const found = candidates.some(material => withMissing.has(material)) ? await foundElsewhereFor(state, ELSEWHERE_APPROVAL_MS) : new Map()
    const elsewhereOf = materials => materials.flatMap(material => missingFoundElsewhere(state, found, material))
    // Told before the lock (from the approvals as read now), and checked again under it with what is approved there.
    const known = found.size ? await repo.getApprovals(state.team, state.id).catch(() => ({})) : {}
    const warned = elsewhereOf(candidates.filter(material => !['approved', 'posted'].includes(known[material]?.status)))
    if (!confirmedAll(warned, confirmFoundElsewhere)) throw foundElsewhereError(warned)
    // One locked write of the approvals with every material (was one 20-s write per material). Already approved or
    // posted materials are skipped under the lock, so an approval made meanwhile on another PC is kept.
    const approved = await repo.changeApprovals(state.team, state.id, all => {
      const chosen = candidates.filter(material => !['approved', 'posted'].includes(all[material]?.status))
      const elsewhere = elsewhereOf(chosen)
      if (!confirmedAll(elsewhere, confirmFoundElsewhere)) throw foundElsewhereError(elsewhere)
      for (const material of chosen) {
        const confirmed = missingFoundElsewhere(state, found, material).sort()
        all[material] = { status: 'approved', comment: 'Ingen difference', by, at, frozen: freezeRows(state.aggregate.rows, material, state.aggregate.serials.missing), ...(confirmed.length ? { confirmedFoundElsewhere: confirmed } : {}), ...(all[material]?.unposts?.length ? { unposts: all[material].unposts } : {}) }
      }
      return { all, result: chosen.length }
    })
    return { approved }
  }

  /**
   * "Bogført i SAP" for the materials of posted SAP documents, in one write. Only approved materials change. SAP did post
   * them, so one approved with quantity lines is marked too, and returned in `serialLines` for the warning. A material
   * already posted (by another document of it, another sloc or stock type) is kept as it is and returned in `already`.
   * Also after the status is locked: the SAP documents are the follow-up of the approval, and this only moves a material
   * from approved to posted (no numbers change).
   */
  async function markPosted(user, id, materials = []) {
    const state = await refresh(await load(user, id), true)
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan godkende')
    const codes = [...new Set(materials.map(normalizeMaterial))]
    const by = me(user)
    const at = now()
    return repo.changeApprovals(state.team, state.id, all => {
      const posted = []
      const skipped = []
      const serialLines = []
      const already = []
      const withLines = approvedWithLines(state, all)
      for (const code of codes) {
        if (all[code]?.status === 'posted') { already.push(code); continue }
        if (all[code]?.status !== 'approved') { skipped.push(code); continue }
        if (withLines.has(code)) serialLines.push(code)
        all[code] = { ...all[code], status: 'posted', postedBy: by, postedAt: at }
        posted.push(code)
      }
      return { all, result: { posted, skipped, serialLines, already } }
    })
  }

  /**
   * Undoes a wrong manual "Bogført i SAP" mark: back to approved with the frozen numbers. Who, when, why and the undone
   * post are added to the approval's `unposts` log. Never while an SAP count document (not deleted) holds the material:
   * then the document is what posts it.
   */
  async function undoPosted(user, id, { material, reason } = {}) {
    const state = await load(user, id)
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan fortryde Bogført i SAP')
    await assertStatusOpen(state.team, state.meta)
    const code = normalizeMaterial(material)
    const text = clean(reason, 300)
    if (!text) throw codeError('UNPOST_REASON', 'Skriv hvorfor Bogført i SAP fortrydes')
    // Read without a fallback: when the documents cannot be read, nothing is undone.
    const active = activePiDoc(await repo.getPiDocs(state.team, state.id), code)
    if (active) throw codeError('UNPOST_PIDOC', `${code} ligger på SAP-dokument${active.docNo ? ` ${active.docNo}` : ''}, så Bogført i SAP kan ikke fortrydes`)
    const by = me(user)
    const at = now()
    const undone = await repo.changeApprovals(state.team, state.id, all => {
      if (all[code]?.status !== 'posted') return { all, result: null }
      const { postedBy = null, postedAt = null, ...rest } = all[code]
      all[code] = { ...rest, status: 'approved', unposts: [...(rest.unposts || []), { by, at, reason: text, postedBy, postedAt }] }
      return { all, result: all[code] }
    })
    if (!undone) throw codeError('APPROVAL_INVALID', `${code} er ikke markeret som bogført i SAP`)
    return undone
  }

  // ---------- Storage rules (managers) and placements ----------
  async function getRules(user) {
    const team = teamOf(user)
    const stored = await repo.getRules(team)
    const rules = storageRulesFor(team, stored)
    let suggestions = null
    const latest = (await repo.listCounts(team))[0]
    if (latest) {
      const snapshot = await repo.getSnapshot(team, latest.id).catch(() => null)
      if (snapshot) {
        const rows = snapshot.stock.map(line => ({ material: snapshot.materials[line.m].material, sloc: line.sloc, unrestricted: line.unrestricted, blocked: line.blocked }))
        suggestions = { fromCount: latest.name, fetchedAt: snapshot.fetchedAt, bySloc: suggestRulesFromStock(rows, TEAMS[team].storageLocations) }
      }
    }
    return { team, kinds: KINDS, rules, stored, suggestions, canEdit: isManager(user) }
  }

  async function setRule(user, { sloc, kinds } = {}) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan ændre lagerregler')
    return repo.setRule(teamOf(user), String(sloc || '').toUpperCase(), { kinds, by: me(user) })
  }

  // ---------- Serial number rules (TCD): long serials for the SAP count document ----------
  async function serialRules(user) {
    const team = teamOf(user)
    if (team !== 'TCD') return { supported: false, canEdit: false, rules: [] }
    const stored = await repo.getSerialRules(team)
    const rules = Object.entries(stored).map(([material, rule]) => ({ material, ...rule })).sort((a, b) => a.material.localeCompare(b.material))
    return { supported: true, canEdit: isManager(user), rules }
  }

  async function setSerialRule(user, { material, unrestricted } = {}) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan ændre serienummerregler')
    return repo.setSerialRule(teamOf(user), material, { unrestricted: unrestricted === true, by: me(user) })
  }

  /**
   * The serials of one row (material, storage location, stock type) to copy or enter in SAP; long where the rule says so
   * for unrestricted stock, always short for blocked stock.
   * Without `forDoc` the serials found in the count; with `forDoc` the list for the count document of the day
   * (SAP's serials of the day minus the ones missing at approval).
   */
  async function copySerials(user, id, { material, sloc, stockType, forDoc = false } = {}) {
    const state = await refresh(await load(user, id))
    const code = normalizeMaterial(material)
    const type = stockType === 'blocked' ? 'blocked' : 'unrestricted'
    let short = []
    if (forDoc) {
      const { result } = await docOf(state)
      const row = result.rows.find(item => item.material === code && item.sloc === sloc && item.stockType === type)
      if (!row?.approved) throw codeError('APPROVAL_INVALID', `${code} er ikke godkendt`)
      if (row.serialLinesAtApproval) throw approvedWithLinesError(code)
      if (!row.docSerials) throw codeError('DOC_NOT_FETCHED', 'Hent dagens SAP-tal først – serienumrene til dokumentet kommer derfra')
      short = [...row.docSerials]
    } else {
      for (const [serial, info] of state.index.serials) {
        if (info.inScope && info.material === code && info.sloc === sloc && info.stockType === type && state.found.has(serial)) short.push(serial)
      }
      short.sort()
    }
    const rule = state.team === 'TCD' ? (await repo.getSerialRules(state.team).catch(() => ({})))[code] : null
    // Blocked stock always takes the short serials, whatever a stored rule says (serialFormat).
    if (serialFormat({ stockType: type, rule }) !== 'long' || !short.length) return { serials: short, long: false, total: short.length, withoutLong: [], lookedUp: 0 }
    const cache = await repo.getLongSerials(state.team).catch(() => ({}))
    const longOf = new Map(short.filter(serial => cache[serial]?.long).map(serial => [serial, cache[serial].long]))
    const missing = short.filter(serial => !longOf.has(serial))
    if (missing.length) {
      const fetched = await fetcher.fetchLongSerials({ material: code, serials: missing })
      for (const row of fetched) longOf.set(row.serial, row.long)
      // A cache for next time: the serials are copied now, the 20-s write to M: runs in the background.
      if (fetched.length) repo.saveLongSerials(state.team, fetched.map(row => ({ short: row.serial, long: row.long, material: code }))).catch(error => console.error('CountPoint: long serial cache not saved', error.code || error.message))
    }
    return { serials: short.map(serial => longOf.get(serial) || serial), long: true, total: short.length, withoutLong: short.filter(serial => !longOf.has(serial)), lookedUp: missing.length }
  }

  async function savePlacement(user, { name, area, type } = {}) {
    return repo.saveOwnPlacement(teamOf(user), { name, area, type, createdBy: me(user) })
  }

  // ---------- Count document (read-only preparation; the document itself is created in SAP) ----------
  /** `found`: the serials found in another count of the status, to mark on the rows (countDoc); not needed for the lists. */
  async function docOf(state, found = new Map()) {
    // SAP documents that cannot be read: the material's mark counts for every line, so nothing can get a second document.
    const [approvals, doc, piDocs] = await Promise.all([repo.getApprovals(state.team, state.id).catch(() => ({})), repo.getCountDoc(state.team, state.id).catch(() => null), repo.getPiDocs(state.team, state.id).catch(() => ({}))])
    const missingOf = row => missingAtApproval({ approval: approvals[row.material], row, index: state.index, found: state.found })
    const withLines = approvedWithLines(state, approvals)
    return { doc, result: buildCountDoc({ rows: applyApprovals(state.aggregate, approvals).rows, approvals, doc, piDocs: Object.values(piDocs), missingOf, withLinesAtApproval: row => withLines.has(row.material), foundElsewhere: found }) }
  }

  async function countDoc(user, id) {
    const state = await refresh(await load(user, id))
    const rights = await access(user, state)
    const { doc, result } = await docOf(state, state.aggregate.rows.some(row => row.serialManaged) ? await foundElsewhereFor(state) : new Map())
    // The serial lists stay in the main process (copySerials / SAP entry); the screen only needs the numbers.
    const rows = result.rows.map(({ docSerials, ...row }) => row)
    return { fetchedAt: doc?.fetchedAt || null, fetchedBy: doc?.by || null, canFetch: canFetchDoc(user, rights), ...(doc?.confirmedMissing ? { confirmedMissing: doc.confirmedMissing } : {}), ...result, rows }
  }

  /**
   * Also after the status is locked: the SAP figures of the day only feed the count document ("Læg antal på" refuses
   * old ones), they change nothing in the count itself.
   * Refused (DOC_STOCK_MISSING) when the new figures have no line for an approved material where SAP had stock at
   * approval: a failed or empty export would otherwise become "SAP i dag 0". `confirmMissing` is the list the user was
   * shown ("<material> <sloc>[ blocked]"); the figures are saved only when everything missing now is on it. The lines of
   * a refused export are kept here (as previewRefetch does), so confirming saves them without exporting SAP again; a
   * fetch without a confirmed list always exports anew.
   */
  async function fetchDocStock(user, id, { confirmMissing = [] } = {}) {
    const state = await load(user, id)
    const rights = await access(user, state)
    if (!canFetchDoc(user, rights)) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige, en admin eller en manager kan hente dagens SAP-tal')
    const email = lower(user.email)
    const keptOf = value => value.docStock && value.countId === state.id && value.email === email
    const kept = Array.isArray(confirmMissing) && confirmMissing.length ? [...pending].find(([, value]) => keptOf(value) && now() - value.at <= PENDING_TTL_MS) : null
    for (const [key, value] of pending) if (keptOf(value) || now() - value.at > PENDING_TTL_MS) pending.delete(key)
    // Someone saved newer figures meanwhile: those are never replaced by the older export.
    const newer = kept && ((await repo.getCountDoc(state.team, state.id).catch(() => null))?.fetchedAt || 0) > kept[1].fetchedAt
    let fetchedAt, lines
    if (kept && !newer) ({ fetchedAt, lines } = kept[1])
    else {
      const fetched = await fetcher.fetchPlant({ onProgress: step => emit('sap:fetch-progress', { step }) })
      const snapshot = buildSnapshot({ team: state.team, scope: state.snapshot.scope, mb52: fetched.mb52, serials: fetched.serials || [], rulesByTeam: await rulesByTeam(state.team), exclusions: state.snapshot.excluded.manual, fetchedAt: fetched.fetchedAt, fetchedBy: email })
      fetchedAt = fetched.fetchedAt
      lines = docLinesFromSnapshot(snapshot)
    }
    // A line with only serials (qty 0 in MB52) is "SAP i dag 0" too.
    const today = new Set(lines.filter(line => line.qty > 0).map(line => `${line.material}|${line.sloc}|${line.stockType}`))
    // Per line: a material posted on one storage location still needs its figures on the others (lineStatus).
    const [approvals, piDocs] = await Promise.all([repo.getApprovals(state.team, state.id), repo.getPiDocs(state.team, state.id).then(Object.values, () => [])])
    const missing = []
    for (const [material, approval] of Object.entries(approvals)) {
      if (!Array.isArray(approval?.frozen)) continue
      for (const row of approval.frozen) {
        if (lineStatus(approval.status, { material, sloc: row.sloc, stockType: row.stockType }, piDocs) !== 'approved') continue
        if (row.sapQty > 0 && !today.has(`${material}|${row.sloc}|${row.stockType}`)) missing.push(`${material} ${row.sloc}${row.stockType === 'blocked' ? ' blocked' : ''}`)
      }
    }
    if (!confirmedAll(missing, confirmMissing)) {
      pending.set(crypto.randomBytes(16).toString('hex'), { at: kept && !newer ? kept[1].at : now(), email, team: state.team, countId: state.id, docStock: true, fetchedAt, lines })
      throw codeError('DOC_STOCK_MISSING', `Dagens SAP-tal har ingen linje for godkendte materialer, som SAP havde på lager ved godkendelsen. Tallene er ikke gemt. Gælder: ${missing.sort().join(', ')}`)
    }
    // Kept with the figures it was given for, so "Læg antal på" does not ask about the same materials again.
    await repo.setCountDoc(state.team, state.id, { fetchedAt, by: me(user), withSerials: true, lines, ...(missing.length ? { confirmedMissing: { fetchedAt, materials: missing.sort() } } : {}) })
    return countDoc(user, id)
  }

  /** `fresh` reads the approvals and SAP documents past the store's read cache (the archive of a locked status). */
  async function reportData(user, id, { fresh = false } = {}) {
    const state = await refresh(await load(user, id), true)
    await state.journal.flush()
    const options = { fresh }
    const [stored, approvals, piDocs] = await Promise.all([repo.getMembers(state.team, state.id), repo.getApprovals(state.team, state.id, options), repo.getPiDocs(state.team, state.id, options).catch(() => ({}))])
    // Managers and Optælling admins count without being in the members file: whoever registered something took part.
    const members = { ...stored }
    for (const event of state.events || []) {
      const email = lower(event.by)
      if (email && members[email]?.status !== 'approved') members[email] = { email, name: event.byName || email, role: 'participant', status: 'approved', byRole: true }
    }
    const aggregate = applyApprovals(state.aggregate, approvals)
    // The SAP documents go into the report too ("SAP-dokumenter"): their numbers are the trail of what was posted in SAP.
    return { meta: state.meta, snapshot: state.snapshot, aggregate, members, approvals, progress: computeProgress({ snapshot: state.snapshot, aggregate, countLists: state.countLists, events: state.events || [], approvals, now: now() }), piDocs: Object.values(piDocs) }
  }

  async function flush(user, id) {
    const state = await load(user, id)
    const result = await state.journal.flush()
    await refresh(state, true)
    return result
  }

  function deletedError() {
    return codeError('COUNT_DELETED', 'Optællingen er slettet')
  }

  /** Drops the count from this PC; resolves when its journals have stopped writing (see journal.stop). */
  function forget(team, id) {
    const stopping = []
    for (const [key, state] of opened) {
      if (state.team === team && state.id === id) { stopScanWarm(state); stopping.push(state.journal.stop()); opened.delete(key) }
    }
    for (const [key, value] of pending) if (value.countId === id) pending.delete(key)
    return Promise.all(stopping)
  }

  async function throwIfDeleted(state) {
    if (!(await repo.isDeleted(state.team, state.id).catch(() => false))) return
    forget(state.team, state.id)
    throw deletedError()
  }

  async function deleteCount(user, id) {
    const team = teamOf(user)
    if (await repo.isDeleted(team, id).catch(() => false)) return { ok: true }
    const meta = await repo.getMeta(team, id)
    if (lower(meta.owner.email) !== lower(user.email) && !isManager(user)) throw codeError('COUNT_OWNER_ONLY', 'Kun den ansvarlige eller en manager kan slette optællingen')
    await assertStatusOpen(team, meta)
    const counts = [{ id, name: meta.name }]
    const posted = await sapDocTrail(team, counts, { ensure: true })
    await removeCounts(team, [id], me(user), null, { posted, recheck: () => sapDocTrail(team, counts) })
    return { ok: true }
  }

  /**
   * The SAP documents of counts about to be deleted. One still active in SAP (being created, created, printed or
   * counted) refuses the delete: its files are the only way to find it from the app. The posted ones are returned per
   * count for the tombstone. Read without a fallback and past the read cache: when the documents cannot be read, nothing
   * is deleted. `ensure` (the delete's first read) first makes sure each file exists (repo.ensurePiDocs), so the second
   * read after the tombstone never looks up a missing file that Windows has cached as "not found".
   */
  async function sapDocTrail(team, counts, { ensure = false } = {}) {
    if (ensure) await Promise.all(counts.map(entry => repo.ensurePiDocs(team, entry.id)))
    const all = await Promise.all(counts.map(entry => repo.getPiDocs(team, entry.id, { fresh: true })))
    const at = now()
    const active = []
    const posted = {}
    counts.forEach((entry, index) => {
      for (const doc of Object.values(all[index] || {})) {
        if (!doc || typeof doc !== 'object') continue
        const open = doc.status === 'creating' ? at - (doc.startedAt || 0) < RESERVATION_MS : ACTIVE_PIDOC.has(doc.status)
        if (open) active.push({ doc, label: `${docLabel(doc)}${counts.length > 1 && entry.name ? ` (${entry.name})` : ''}` })
        else if (doc.status === 'posted' && doc.docNo) (posted[entry.id] ||= []).push({ docNo: doc.docNo, year: doc.year || null, materialDoc: doc.materialDoc || null })
      }
    })
    if (active.length) throw codeError('COUNT_PIDOCS_ACTIVE', activeDocsText(active))
    return posted
  }

  async function removeCount(team, id, by) {
    await removeCounts(team, [id], by)
  }

  /**
   * One write with all tombstones (other PCs stop using the counts at once), then the files of every count are removed
   * in parallel – together with `alongside` (e.g. removing the status), which needs the tombstones first. `posted` (from
   * sapDocTrail) goes into the tombstones. `recheck` runs between the tombstones and removing anything: when it throws,
   * the index entries are put back and nothing is removed. With sapDocTrail it closes the race with a document reserved
   * on another PC meanwhile (piDocService.create checks the tombstone after its reservation).
   */
  async function removeCounts(team, ids, by, alongside = null, { posted = {}, recheck = null } = {}) {
    const stopped = Promise.all(ids.map(id => forget(team, id)))
    const marked = await repo.markDeleted(team, ids, by, posted)
    // A journal upload or local save already on its way must finish first, or it would write a file again afterwards.
    await stopped
    if (recheck) {
      try {
        await recheck()
      } catch (error) {
        // The refusal stands even when the entries cannot be put back (tried again in restoreDeleted): the files are kept.
        await repo.restoreDeleted(team, marked).catch(failure => console.error('CountPoint: tombstoned but not removed', ...ids, failure.code || failure.message))
        throw error
      }
    }
    const [, result] = await Promise.all([
      Promise.all([repo.removeCountFiles(team, ids), ...ids.map(id => (localCache ? localCache.remove(team, id).catch(() => {}) : null))]),
      alongside ? alongside() : null,
    ])
    // Local files last (fast): a journal stopped by forget() may still finish a local save meanwhile.
    const names = await fs.promises.readdir(journalsDir).catch(() => [])
    await Promise.all(names.filter(item => ids.some(id => item.startsWith(`${team}-${id}-`))).map(name => fs.promises.rm(path.join(journalsDir, name), { force: true }).catch(() => {})))
    return result
  }

  /**
   * Deletes a status and every count in it, locked or not. Saved Excel reports stay in the reports folder. Refused while
   * a count has an SAP document not posted yet; posted ones are kept in the tombstones (sapDocTrail).
   */
  async function deleteStatus(user, statusId) {
    if (!isManager(user)) throw codeError('MANAGER_ONLY', 'Kun managers kan slette en status')
    const team = teamOf(user)
    await repo.getStatus(team, statusId)
    // Counts whose creation crashed: whole ones are deleted with the others, unfinished ones lose their files too.
    const unfinished = await repo.settleStaleReservations(team, statusId)
    const counts = await statusCounts(team, statusId)
    const all = [...counts, ...unfinished.map(id => ({ id, name: '' }))]
    const posted = await sapDocTrail(team, all, { ensure: true })
    await removeCounts(team, all.map(entry => entry.id), me(user), () => repo.deleteStatus(team, statusId), { posted, recheck: () => sapDocTrail(team, all) })
    return { ok: true, counts: counts.length }
  }

  async function closeAll() {
    keepAliveStopped = true
    clearTimer(keepAliveTimer)
    keepAliveTimer = null
    const states = [...opened.values()]
    for (const state of states) stopScanWarm(state)
    // In parallel: each close is a write to M: (with the clean-exit mark), and quitting waits for them only so long.
    await Promise.all(states.map(state => state.journal.close().catch(() => {})))
    opened.clear()
  }

  /**
   * Wraps a change made through this client so the scan contexts it can affect are read again by the next scan
   * (also after a failure: a change may have been half done). `scope` 'count' = this count, 'team' = all of the team.
   */
  const changes = (fn, scope = 'count') => async (user, ...args) => {
    try {
      return await fn(user, ...args)
    } finally {
      dropScanContext(user?.team, scope === 'count' ? args[0] : null)
      noticeCache.clear()
    }
  }

  return {
    listCounts, statusOverview, activeProgress, startStatus, statusChecklist, lockStatus: changes(lockStatus, 'team'), statusArchive, unlockStatus: changes(unlockStatus, 'team'), deleteStatus: changes(deleteStatus, 'team'), preview, createCount, openCount, getState, listSerials, materialSerials, serialExport,
    scan, undo, removeSerial, saveLine: changes(saveLine), deleteLine, importSerials, lookupMatdoc, lookupTeamMatdoc, importTeamMatdoc, teamMatdocExport,
    lockMaterial: changes(lockMaterial), requestMaterial: changes(requestMaterial), answerMaterialRequest: changes(answerMaterialRequest), releaseMaterial: changes(releaseMaterial), submitMaterial: changes(submitMaterial),
    requestJoin: changes(requestJoin), decideMember: changes(decideMember), claimArea: changes(claimArea), releaseArea: changes(releaseArea),
    closeCount: changes(closeCount), reopenCount: changes(reopenCount), deleteCount: changes(deleteCount), previewRefetch, applyRefetch,
    setApproval: changes(setApproval), approveAllWithoutDifference: changes(approveAllWithoutDifference), markPosted: changes(markPosted), undoPosted: changes(undoPosted),
    getRules, setRule, serialRules, setSerialRule, copySerials, countDoc, fetchDocStock, savePlacement: changes(savePlacement, 'team'), reportData, readCount, flush, closeAll, notifications,
  }
}

function diffSnapshots(before, after) {
  const lines = snapshot => {
    const result = new Map()
    for (const line of snapshot.stock) if (line.inScope) result.set(`${snapshot.materials[line.m].material}|${line.sloc}`, line)
    return result
  }
  const a = lines(before)
  const b = lines(after)
  const changes = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const [material, sloc] = key.split('|')
    const old = a.get(key) || { unrestricted: 0, blocked: 0 }
    const next = b.get(key) || { unrestricted: 0, blocked: 0 }
    if (old.unrestricted !== next.unrestricted || old.blocked !== next.blocked) changes.push({ material, sloc, before: { unrestricted: old.unrestricted, blocked: old.blocked }, after: { unrestricted: next.unrestricted, blocked: next.blocked } })
  }
  const serialSet = snapshot => new Set([...indexSnapshot(snapshot).serials].filter(([, info]) => info.inScope).map(([serial]) => serial))
  const sa = serialSet(before)
  const sb = serialSet(after)
  let added = 0
  let removed = 0
  for (const serial of sb) if (!sa.has(serial)) added += 1
  for (const serial of sa) if (!sb.has(serial)) removed += 1
  return { changes: changes.sort((x, y) => x.material.localeCompare(y.material) || x.sloc.localeCompare(y.sloc)), serials: { added, removed } }
}

module.exports = { createCountService, diffSnapshots, CLAIM_IDLE_MS }
