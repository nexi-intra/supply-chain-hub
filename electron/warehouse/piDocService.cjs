// SAP physical inventory documents of a count: create (MI31) and print (MI21) through the SAP writer, with the rules of
// core/piDocs.cjs. While SAP waits for the user's F8 the materials are reserved ('creating') so nobody creates them twice.
// What a script did is written to this PC's journal (piDocJournal.cjs) before M:, and merged into M: on the next look
// at the documents when the drive failed. A step SAP may have taken without the app knowing marks the document unknown
// (`sapUnknown`) until a manager resolves it.
const crypto = require('node:crypto')
const { planDocument, transactionFor, refusal, statusOf, NEXT, RESERVATION_MS } = require('./core/piDocs.cjs')
const { approvedWithLinesText, confirmedAll } = require('./core/countDoc.cjs')
const { createPiDocJournal } = require('./piDocJournal.cjs')

function codeError(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  return error
}

const UNKNOWN_TEXT = 'Optælling ved ikke, om SAP har gemt. Tjek dokumentet i SAP (MI03).'
const saveFailed = what => codeError('PIDOC_SAVE_FAILED', `SAP har gemt ${what}, men det kunne ikke gemmes på M:. Det er gemt på denne PC og kommer med, næste gang SAP-dokumenterne vises på denne PC.`)
const changed = () => codeError('PIDOC_CHANGED', 'Dokumentet er ændret i mellemtiden')
const DOC_NO = /^\d{9,10}$/
const RESOLUTIONS = new Set(['saved', 'missing'])
const clean = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
/** The status each step of a PI document leads to. */
const LEADS_TO = Object.freeze({ create: 'created', count: 'counted', post: 'posted' })
/** Lines that take serial numbers. Documents printed before 1.7.2 only have their transaction to say so. */
const hasSerials = line => line.serialManaged === true || line.transaction === 'ZMS_COUNT_SERIAL'

/**
 * Applies what a step did to the stored documents. Used for the write right after SAP and again when this PC's journal is
 * merged later, so both give the same result; a document whose state has moved on since is left as it is.
 * - created: the documents MI31 made replace the reservation.
 * - unknown-create: the reservation becomes a kept entry SAP may have created (when it is still the reservation).
 * - unknown: the step on an existing document may have happened (when it still has the status it had).
 * - step: fields of a step on one document, `from` the stored statuses it may have (null: any); `entered` adds materials
 *   entered. A step that moves the status to the one an unknown mark's step leads to settles the mark; any other status
 *   move leaves the mark (no longer in force) and logs it as superseded. Both are logged in `sapResolutions`.
 */
function applyChanges(all, changes) {
  for (const change of changes) {
    const current = all[change.docId]
    if (change.kind === 'created') {
      for (const doc of change.docs) if (!all[doc.id]) all[doc.id] = doc
      if (all[change.reference]?.status === 'creating') delete all[change.reference]
    } else if (change.kind === 'unknown-create') {
      if (!current || current.status === 'creating') all[change.docId] = change.doc
    } else if (change.kind === 'unknown') {
      if (current && current.status === change.sapUnknown.status) all[change.docId] = { ...current, sapUnknown: change.sapUnknown }
    } else if (change.kind === 'step') {
      // The stored status decides, not the unknown mark: SAP's real answer replaces a mark made since (another try, another PC).
      if (!current || (change.from && !change.from.includes(current.status))) continue
      const marked = Boolean(change.set?.status) && current.sapUnknown && current.sapUnknown.status === current.status
      // Only the status the unknown step leads to says SAP did it; another step (a delete) supersedes the mark, which stays.
      const settles = marked && LEADS_TO[current.sapUnknown.step] === change.set.status
      const { sapUnknown, ...rest } = current
      const log = marked ? {
        ...sapUnknown, outcome: settles ? 'saved' : 'superseded', ...(settles ? {} : { status: change.set.status }), docNo: current.docNo || null,
        reason: 'løst af journalen', resolvedBy: change.by || sapUnknown.by || null,
      } : null
      all[change.docId] = {
        ...(settles ? rest : current),
        ...change.set,
        ...(change.entered ? { entered: { ...(current.entered || {}), ...change.entered } } : {}),
        ...(log ? { sapResolutions: [...(current.sapResolutions || []), log] } : {}),
      }
    }
  }
  return all
}

const lower = value => String(value || '').trim().toLowerCase()
const by = (user, at) => ({ email: lower(user.email), name: user.fullName || user.email, at })
const defaultReference = () => `CP${crypto.randomBytes(6).toString('hex').toUpperCase()}`
const pad = value => String(value).padStart(2, '0')
// Same as formatDateTime in the count screens (src/lib/warehouse/format.ts).
const dateTime = ms => { const date = new Date(ms); return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}` }
/** Up to five materials by name, the rest as a number. */
const names = list => (list.length > 5 ? `${list.slice(0, 5).join(', ')} og ${list.length - 5} flere` : list.join(', '))
const upper = value => String(value ?? '').trim().toUpperCase()
/** Optælling's status as the "Tjek i SAP" sentences say it. */
const APP_WORDS = Object.freeze({ created: 'oprettet', printed: 'printet', counted: 'talt', posted: 'bogført', deleted: 'slettet', unknown: 'venter på afklaring' })
// Statuses a document may still move on from: what SAP shows can be taken over from these, never back.
const OPEN_IN_APP = new Set(['created', 'printed', 'counted', 'unknown'])

/** SAP's state of a document (statusDocument): missing, deleted, posted, counted, partly (counted or posted) or active. */
function sapStateOf(sap) {
  if (!sap.exists) return 'missing'
  if (sap.deleted === 'all') return 'deleted'
  if (sap.posted === 'all') return 'posted'
  if (sap.posted === 'partly' || sap.counted === 'partly') return 'partly'
  return sap.counted === 'all' ? 'counted' : 'active'
}

/** The sentence when SAP and Optælling disagree on the status; null when they agree. SAP keeps no print status. */
function statusSentence(state, sap, app) {
  const said = word => `SAP: ${word}. Optælling: ${APP_WORDS[app] || app}.`
  if (state === 'missing') return `SAP: findes ikke${sap.message ? ` (${sap.message})` : ''}. Optælling: ${APP_WORDS[app] || app}.`
  if (state === 'partly') return said(sap.posted === 'partly' ? 'delvist bogført' : 'delvist talt')
  if (state === 'deleted') return app === 'deleted' ? null : said('slettet')
  if (state === 'posted') return app === 'posted' ? null : said('bogført')
  if (state === 'counted') return app === 'counted' ? null : said(app === 'posted' ? 'talt, ikke bogført' : 'talt')
  if (app === 'counted' || app === 'unknown') return said('ikke talt')
  if (app === 'posted') return said('ikke bogført')
  return app === 'deleted' ? said('aktivt') : null
}

/**
 * The quantities entered come from the SAP figures of the day; old ones would post SAP's movements since then as a
 * difference. They must be from today (local date) and not older than the ones the document was made from
 * (`docFetchedAt`; documents of older clients do not have it).
 */
function staleFigures({ fetchedAt, docFetchedAt, at }) {
  if (!fetchedAt) return 'Hent dagens SAP-tal, før antallet lægges på.'
  const fromToday = new Date(fetchedAt).toDateString() === new Date(at).toDateString()
  const olderThanDoc = typeof docFetchedAt === 'number' && fetchedAt < docFetchedAt
  return fromToday && !olderThanDoc ? null : `Hent dagens SAP-tal igen, før antallet lægges på. Tallene er fra ${dateTime(fetchedAt)}.`
}

function createPiDocService({ counts, repo, roles, writer, system, writeEnabled = true, now = Date.now, newReference = defaultReference, journalDir = null }) {
  const journal = createPiDocJournal(journalDir)
  /** Documents that count: everything except stale reservations of a crashed app. */
  const live = (all, at) => Object.values(all || {}).filter(doc => doc.status !== 'creating' || at - doc.startedAt < RESERVATION_MS)

  /**
   * Writes `changes` to this PC's journal first, then to M: (after `check`, which may refuse with PIDOC_CHANGED: then
   * nothing is kept). False when M: failed: the journal keeps the changes for the next look at the documents.
   */
  async function persist(user, id, changes, check = () => {}) {
    const name = journal.nameFor('pidoc')
    journal.hold(name)
    await journal.put(name, { team: user.team, countId: id, changes })
    try {
      await repo.changePiDocs(user.team, id, all => {
        check(all)
        return { all: applyChanges(all, changes) }
      })
    } catch (error) {
      journal.release(name)
      if (error?.code === 'PIDOC_CHANGED') {
        await journal.remove(name)
        throw error
      }
      console.error('CountPoint: PI document kept on this PC until M: answers', id, error?.code || error?.message)
      return false
    }
    await journal.remove(name)
    return true
  }

  /**
   * Merges what this PC's journal holds into M:, one write per count: for `id` only, or (`id` null) for every count of
   * the user's team. A deleted count's entries are kept; a count M: refuses does not hold up the others.
   */
  async function mergeJournal(user, id = null) {
    const entries = (await journal.list()).filter(({ entry }) => entry?.team === user.team && typeof entry.countId === 'string' && (id === null || entry.countId === id) && Array.isArray(entry.changes))
    if (!entries.length) return
    const byCount = new Map()
    for (const item of entries) byCount.set(item.entry.countId, [...(byCount.get(item.entry.countId) || []), item])
    let failure = null
    for (const [countId, items] of byCount) {
      try {
        if (repo.isDeleted && await repo.isDeleted(user.team, countId)) continue
        await repo.changePiDocs(user.team, countId, all => {
          for (const { entry } of items) applyChanges(all, entry.changes)
          return { all }
        })
        for (const { name } of items) await journal.remove(name)
      } catch (error) {
        failure = failure || error
      }
    }
    if (failure) throw failure
  }

  /** The documents SAP may have changed in `step` without the app knowing: kept as unknown, never lost to M: failing. */
  async function markUnknown(user, id, docs, step, status, error, extra = {}) {
    const at = now()
    const sapUnknown = { step, status, by: by(user, at), detail: clean(error?.detail || error?.code || 'unknown', 200), ...extra }
    await persist(user, id, docs.map(doc => ({ kind: 'unknown', docId: doc.id, sapUnknown }))).catch(() => false)
  }

  async function context(user, id) {
    await mergeJournal(user, id).catch(error => console.error('CountPoint: PI document journal not merged yet', id, error?.code || error?.message))
    const [doc, all, role] = await Promise.all([counts.countDoc(user, id), repo.getPiDocs(user.team, id), roles.roleOf(user)])
    return { rows: doc.rows, fetchedAt: doc.fetchedAt || null, confirmedMissing: doc.confirmedMissing || null, docs: live(all, now()), role }
  }

  /**
   * What "Læg antal på" opens in SAP for `doc`: MI04 (the quantities, and blocked serial numbers, transactionFor) or
   * ZMS_COUNT_SERIAL for the other serial numbers (MI04 only for a zero count).
   */
  function countIn(doc) {
    const serials = (doc.lines || []).some(hasSerials)
    const transaction = serials && transactionFor({ serialManaged: true, stockType: doc.stockType }) !== 'MI04' ? 'ZMS_COUNT_SERIAL' : 'MI04'
    return { transaction, serials }
  }

  function view(user, role, doc) {
    const status = statusOf(doc)
    const action = NEXT[status] || null
    return {
      ...doc,
      countIn: countIn(doc),
      status,
      next: action,
      canNext: writeEnabled && action ? refusal({ action, role, email: user.email, doc }) === null : false,
      canDelete: writeEnabled && refusal({ action: 'delete', role, email: user.email, doc }) === null,
      canResolve: refusal({ action: 'resolve', role, doc }) === null,
    }
  }

  /**
   * Materials of posted documents that still stand as approved: SAP posted them, but the "Bogført i SAP" mark was not
   * saved then (M: failed). A manager seeing the documents marks them; a failure is logged and tried again next time.
   */
  async function markMissedPostings(user, id, rows, docs, role) {
    if (role !== 'manager') return
    // Per line: the same material on another storage location is still approved after this one is posted (lineStatus).
    const keyOf = (material, sloc, stockType) => `${material}|${sloc}|${stockType}`
    const approved = new Set(rows.filter(row => row.status === 'approved').map(row => keyOf(row.material, row.sloc, row.stockType)))
    const materials = [...new Set(docs.filter(doc => doc.status === 'posted').flatMap(doc => (doc.lines || []).filter(line => approved.has(keyOf(line.material, doc.sloc, doc.stockType))).map(line => line.material)))]
    if (!materials.length) return
    await counts.markPosted(user, id, materials).catch(error => console.error('CountPoint: could not mark as posted', materials.join(', '), error?.code || error?.message))
  }

  async function list(user, id, { markMissed = false } = {}) {
    // Every count of the team, not only this one: a journalled result must not wait for its own count to be opened.
    await mergeJournal(user).catch(error => console.error('CountPoint: PI document journal not merged yet', error?.code || error?.message))
    const { rows, docs, role } = await context(user, id)
    if (markMissed) await markMissedPostings(user, id, rows, docs, role)
    return {
      system,
      writeEnabled,
      role,
      canCreate: writeEnabled && refusal({ action: 'create', role }) === null,
      docs: docs.sort((a, b) => (b.createdBy?.at || b.startedAt || 0) - (a.createdBy?.at || a.startedAt || 0)).map(doc => view(user, role, doc)),
    }
  }

  async function create(user, id, { materials, sloc, stockType } = {}) {
    const { rows, fetchedAt, docs, role } = await context(user, id)
    const reason = refusal({ action: 'create', role })
    if (reason) throw codeError('PIDOC_FORBIDDEN', reason)
    const plan = planDocument({ rows, docs, materials, sloc, stockType })
    const reference = newReference()
    const startedAt = now()
    await repo.changePiDocs(user.team, id, all => {
      planDocument({ rows, docs: live(all, startedAt), materials, sloc, stockType })
      return { all: { ...all, [reference]: { id: reference, reference, status: 'creating', startedAt, sloc: plan.sloc, stockType: plan.stockType, kind: plan.kind, lines: plan.lines, createdBy: by(user, startedAt) } } }
    })
    // Takes the reservation back; nothing is written when it is gone already (a deleted count's files may be removed).
    const takeBack = () => repo.changePiDocs(user.team, id, all => {
      if (!all[reference]) return { all: undefined }
      delete all[reference]
      return { all }
    }).catch(() => {})
    // Deleted meanwhile: a document made now could not be found from the app. Read past the read cache. A delete re-reads
    // the documents after its tombstone (removeCounts' recheck), so either it sees this reservation and stops, or this sees
    // its tombstone (both may refuse). The reservation is taken back, also when the index cannot be read: SAP is not asked.
    let deleted = false
    try {
      deleted = repo.isDeleted ? await repo.isDeleted(user.team, id, { fresh: true }) : false
    } catch (error) {
      await takeBack()
      throw error
    }
    if (deleted) {
      await takeBack()
      throw codeError('COUNT_DELETED', 'Optællingen er slettet')
    }
    /**
     * After the user's F8 SAP may have created documents with the reference: the reservation becomes a kept entry that
     * holds its materials until a manager resolves it. Stored 'created' without a document number, so 1.6.7 shows it.
     */
    const keepUnknown = async error => {
      const at = now()
      const doc = {
        id: reference, reference, status: 'created', year: String(new Date(at).getFullYear()), system, sloc: plan.sloc, stockType: plan.stockType, kind: plan.kind, transaction: plan.transaction,
        lines: plan.lines, createdBy: by(user, startedAt), startedAt, docFetchedAt: fetchedAt,
        sapUnknown: { step: 'create', status: 'created', by: by(user, at), detail: clean(error?.detail || error?.code || 'unknown', 200) },
      }
      await persist(user, id, [{ kind: 'unknown-create', docId: reference, doc }]).catch(() => false)
    }
    let result
    try {
      result = await writer.createDocument({ sloc: plan.sloc, stockType: plan.stockType, reference, materials: plan.lines.map(line => line.material) })
    } catch (error) {
      if (error?.code !== 'PIDOC_UNKNOWN') {
        await takeBack()
        throw error
      }
      await keepUnknown(error)
      throw error
    }
    // MI31 said Created, but MI22 lists nothing under the reference: what SAP made cannot be found from here.
    if (!result.docs.length) {
      const error = Object.assign(codeError('PIDOC_UNKNOWN', UNKNOWN_TEXT), { detail: `created-but-not-listed: ${result.missing.join(', ')}` })
      console.error('CountPoint: PI document state unknown', 'pidoc-create', error.detail)
      await keepUnknown(error)
      throw error
    }
    const at = now()
    const year = String(new Date(at).getFullYear())
    const made = result.docs.map(created => ({
      id: created.docNo, docNo: created.docNo, year, system, reference, status: 'created', sloc: plan.sloc, stockType: plan.stockType, kind: plan.kind, transaction: plan.transaction,
      lines: plan.lines.filter(line => created.materials.includes(line.material)), createdBy: by(user, at), docFetchedAt: fetchedAt,
    }))
    if (!(await persist(user, id, [{ kind: 'created', reference, docs: made }]))) throw saveFailed(`dokument ${made.map(doc => doc.docNo).join(', ')}`)
    return { ...(await list(user, id)), created: result.docs.map(doc => doc.docNo), missing: result.missing }
  }

  async function print(user, id, docId) {
    const { docs, role } = await context(user, id)
    const doc = docs.find(item => item.id === docId)
    const reason = refusal({ action: 'print', role, email: user.email, doc })
    if (reason) throw codeError('PIDOC_FORBIDDEN', reason)
    const result = await writer.printDocument({ docNo: doc.docNo, year: doc.year, sloc: doc.sloc })
    const at = now()
    const change = { kind: 'step', docId, from: ['created'], by: by(user, at), set: { status: 'printed', printedBy: { ...by(user, at), message: result.message } } }
    if (!(await persist(user, id, [change], all => { if (statusOf(all[docId]) !== 'created') throw changed() }))) throw saveFailed(`udskriften af ${doc.docNo}`)
    return list(user, id)
  }

  /**
   * The admin step: MI04 takes quantities and blocked serials. Other serial lists go through ZMS_COUNT_SERIAL
   * ("Antal til dokument"). Every material entered is remembered, so a later failure can be retried without repeating it.
   * The quantities are worked out again from the SAP figures of the day on every call, so these must be fresh (staleFigures).
   * An empty serial list is a Zero Count in MI04, which posts the whole book stock as a loss: unless SAP has none today
   * either, the material must be on `confirmZero` (the list the user was shown), else PIDOC_ZERO_CONFIRM. Checked
   * before anything goes into SAP.
   * A line of an approved material that SAP had stock of at approval, but that has no line in the stored
   * day figures, is entered only when it is on `confirmMissing` (as "Hent dagens SAP-tal" asks, DOC_STOCK_MISSING): the
   * figures may be an empty export saved by an older client, else PIDOC_MISSING_CONFIRM. Materials confirmed at "Hent
   * dagens SAP-tal" for these very figures (`confirmedMissing` with the same fetchedAt) are not asked about again.
   */
  async function count(user, id, docId, { confirmZero = [], confirmMissing = [] } = {}) {
    const { rows, fetchedAt, confirmedMissing, docs, role } = await context(user, id)
    const doc = docs.find(item => item.id === docId)
    const reason = refusal({ action: 'count', role, email: user.email, doc })
    if (reason) throw codeError('PIDOC_FORBIDDEN', reason)
    if (doc.system && doc.system !== system) throw codeError('PIDOC_INVALID', `Dokumentet er fra ${doc.system}, ikke ${system}`)
    const stale = staleFigures({ fetchedAt, docFetchedAt: doc.docFetchedAt, at: now() })
    if (stale) throw codeError('PIDOC_DOC_STALE', stale)
    const done = { ...(doc.entered || {}) }
    const isPrinted = all => { if (statusOf(all[docId]) !== 'printed') throw changed() }
    const remember = async (material, value) => {
      done[material] = { ...value, by: lower(user.email), at: now() }
      if (!(await persist(user, id, [{ kind: 'step', docId, from: ['printed'], entered: { [material]: done[material] } }], isPrinted))) throw saveFailed(`serienumrene for ${material} på ${doc.docNo}`)
    }
    // SAP may have saved what it was given: the document waits for a manager instead of being entered again. The materials
    // sent are kept on the mark, so a manager's "saved" enters exactly those.
    const inSap = async (step, sent) => {
      try {
        return await step()
      } catch (error) {
        if (error?.code === 'PIDOC_UNKNOWN') await markUnknown(user, id, [doc], 'count', 'printed', error, { materials: sent })
        throw error
      }
    }
    const quantities = []
    const pending = doc.lines.filter(item => !done[item.material])
    // Checked for every material before anything goes into SAP, so a document is never half entered for this reason.
    const flagged = pending.find(line => rows.some(item => item.material === line.material && item.sloc === doc.sloc && item.stockType === doc.stockType && item.serialLinesAtApproval))
    if (flagged) throw codeError('APPROVED_WITH_SERIAL_LINES', approvedWithLinesText(flagged.material))
    const rowOf = material => rows.find(item => item.material === material && item.sloc === doc.sloc && item.stockType === doc.stockType)
    // "<material> <sloc>[ blocked]", as DOC_STOCK_MISSING lists them.
    const confirmedAtFetch = new Set(confirmedMissing && confirmedMissing.fetchedAt === fetchedAt && Array.isArray(confirmedMissing.materials) ? confirmedMissing.materials : [])
    // Also serial numbers: SAP showing none today would otherwise be a Zero Count nobody was asked about.
    const missing = pending.map(line => rowOf(line.material))
      .filter(row => row?.status === 'approved' && row.sapAtApproval > 0 && row.sapToday === 0)
      .map(row => `${row.material} ${row.sloc}${row.stockType === 'blocked' ? ' blocked' : ''}`)
      .filter(key => !confirmedAtFetch.has(key))
    if (!confirmedAll(missing, confirmMissing)) throw codeError('PIDOC_MISSING_CONFIRM', `Dagens SAP-tal har ingen linje for godkendte materialer, som SAP havde på lager ved godkendelsen. Det sker, hvis eksporten fra SAP fejlede. Hent dagens SAP-tal igen, eller bekræft antallet. Gælder: ${missing.join(', ')}`)
    const serialLists = new Map()
    const serialsInMi04 = transactionFor({ serialManaged: true, stockType: doc.stockType }) === 'MI04'
    for (const line of pending) {
      if (!hasSerials(line)) continue
      const { serials, long } = await counts.copySerials(user, id, { material: line.material, sloc: doc.sloc, stockType: doc.stockType, forDoc: true })
      if (serialsInMi04 && (long || rowOf(line.material)?.docQty !== serials.length)) throw codeError('PIDOC_INVALID', `Kontrollér antal og korte serienumre for ${line.material} før MI04`)
      serialLists.set(line.material, serials)
    }
    const zero = [...serialLists].filter(([material, serials]) => !serials.length && rowOf(material)?.sapToday !== 0).map(([material]) => material)
    if (!confirmedAll(zero, confirmZero)) throw codeError('PIDOC_ZERO_CONFIRM', `Serienummerlisten er tom, men SAP har lager i dag. Antallet bliver 0, og hele lageret bogføres som tab. Gælder: ${zero.join(', ')}`)
    for (const line of pending) {
      if (serialLists.has(line.material)) {
        const serials = serialLists.get(line.material)
        if (serialsInMi04) { quantities.push({ material: line.material, qty: serials.length, serials }); continue }
        if (!serials.length) { quantities.push({ material: line.material, qty: 0 }); continue }
        const result = await inSap(() => writer.enterSerials({ docNo: doc.docNo, year: doc.year, material: line.material, serials }), [{ material: line.material, qty: serials.length }])
        // SAP's own count must be the list sent; anything else would go on to MI20 unnoticed. Counted already by an earlier
        // "Læg antal på" the app could not remember: kept when SAP has the list's number.
        if (result.counted !== serials.length) throw codeError('PIDOC_NOT_COUNTED', result.alreadyCounted ? `SAP har allerede talt ${result.counted} på ${line.material}, men listen har ${serials.length} serienumre. Tjek dokumentet i SAP (MI03)` : `SAP har talt ${result.counted} på ${line.material}, men der blev sendt ${serials.length} serienumre. Tjek dokumentet i SAP (MI03)`)
        await remember(line.material, { serials: result.serials, qty: result.counted })
      } else {
        const row = rowOf(line.material)
        if (!row || row.docQty === null) throw codeError('PIDOC_NO_QTY', `Hent dagens SAP-tal, før antallet for ${line.material} lægges på`)
        if (row.docQty < 0) throw codeError('PIDOC_NO_QTY', `Antallet for ${line.material} er negativt (${row.docQty}) – tjek materialet`)
        quantities.push({ material: line.material, qty: row.docQty })
      }
    }
    if (quantities.length) {
      await inSap(() => writer.enterCounts({ docNo: doc.docNo, year: doc.year, entries: quantities }), quantities.map(({ material, qty }) => ({ material, qty })))
      // One write for every quantity entered (was one 20-s write per material).
      const enteredAt = now()
      for (const entry of quantities) done[entry.material] = { qty: entry.qty, ...(entry.serials ? { serials: entry.serials.length } : {}), by: lower(user.email), at: enteredAt }
    }
    const at = now()
    const change = { kind: 'step', docId, from: ['printed'], by: by(user, at), set: { status: 'counted', countedBy: by(user, at) }, entered: done }
    if (!(await persist(user, id, [change], isPrinted))) throw saveFailed(`antallet på ${doc.docNo}`)
    return list(user, id)
  }

  /**
   * MI20 for one or more counted documents. MI22 decides which ones were really posted; those get the differences from the
   * MI20 list and the material document, and their materials are marked "Bogført i SAP" in CountPoint.
   * A document holding a material approved with quantity lines is refused (PIDOC_SERIAL_LINES) unless it is on
   * `confirmSerialLines.docIds` with a reason: the manager has corrected the count in SAP with MI05. The confirmation is
   * logged on the document.
   * `marked` tells which materials became "Bogført i SAP" and which were skipped (not approved, or `failed`: the mark
   * could not be written), so the screen only says "markeret" for those that were.
   */
  async function post(user, id, docIds = [], { confirmSerialLines = null } = {}) {
    const { rows, docs, role } = await context(user, id)
    const chosen = [...new Set(docIds)].map(docId => docs.find(item => item.id === docId))
    for (const doc of chosen) {
      const reason = refusal({ action: 'post', role, email: user.email, doc })
      if (reason) throw codeError('PIDOC_FORBIDDEN', reason)
    }
    if (!chosen.length) throw codeError('PIDOC_INVALID', 'Vælg mindst ét dokument')
    if (new Set(chosen.map(doc => doc.year)).size > 1) throw codeError('PIDOC_INVALID', 'Dokumenterne skal være fra samme år')
    // Counted before this rule (or by an older client): MI20 would post a quantity the manager never approved.
    const flagged = chosen.filter(doc => doc.lines.some(line => rows.some(item => item.material === line.material && item.sloc === doc.sloc && item.stockType === doc.stockType && item.serialLinesAtApproval)))
    const listed = new Set(Array.isArray(confirmSerialLines?.docIds) ? confirmSerialLines.docIds.filter(docId => typeof docId === 'string') : [])
    const unconfirmed = flagged.filter(doc => !listed.has(doc.id))
    if (unconfirmed.length) throw codeError('PIDOC_SERIAL_LINES', `Dokumentet kan ikke bogføres, fordi et materiale blev godkendt med tællelinjer med antal. Ret antallet i SAP med MI05. Bagefter kan en manager bogføre dokumentet her med en begrundelse. Gælder: ${unconfirmed.map(doc => doc.docNo).join(', ')}`)
    const confirmReason = String(confirmSerialLines?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)
    if (flagged.length && !confirmReason) throw codeError('PIDOC_INVALID', 'Skriv hvorfor dokumentet bogføres alligevel')
    const confirmed = new Set(flagged.map(doc => doc.id))
    let result
    try {
      result = await writer.postDocuments({ docNos: chosen.map(doc => doc.docNo), year: chosen[0].year })
    } catch (error) {
      // The user may have posted any of them: they wait for a manager, never "Antal lagt på" to be posted again.
      if (error?.code === 'PIDOC_UNKNOWN') await markUnknown(user, id, chosen, 'post', 'counted', error)
      throw error
    }
    const at = now()
    const unknown = result.unknown || []
    const postedMaterials = chosen.filter(item => result.posted.includes(item.docNo)).flatMap(doc => doc.lines.map(line => line.material))
    const confirmedMaterials = new Set(flagged.flatMap(doc => doc.lines.map(line => line.material)))
    // The documents and the approvals are different files: both are written at the same time. The approvals are one
    // write for every material of the posted documents ("Bogført i SAP"), not one write per material. Also after the
    // status is locked: posting is the follow-up of the approval. Which materials were marked is returned for the screen.
    const markPosted = async () => {
      if (!postedMaterials.length) return { posted: [], skipped: [] }
      try {
        const marked = await counts.markPosted(user, id, postedMaterials)
        for (const material of marked.skipped) console.error('CountPoint: could not mark as posted', material, 'APPROVAL_INVALID')
        for (const material of marked.serialLines || []) if (!confirmedMaterials.has(material)) console.error('CountPoint: posted although approved with quantity lines', material, 'APPROVED_WITH_SERIAL_LINES')
        // Marked by an earlier document of the same material (another sloc or stock type): marked, not skipped.
        return { posted: [...marked.posted, ...(marked.already || [])], skipped: marked.skipped }
      } catch (error) {
        console.error('CountPoint: could not mark as posted', postedMaterials.join(', '), error.code || error.message)
        return { posted: [], skipped: [...new Set(postedMaterials)], failed: true }
      }
    }
    // Who confirmed it, when and why: also when SAP did not post it this time. Not listed by MI22 at all: unknown.
    const changes = chosen.flatMap(doc => [
      ...(confirmed.has(doc.id) ? [{ kind: 'step', docId: doc.id, from: null, set: { serialLinesConfirmedBy: by(user, at), serialLinesConfirmedAt: at, serialLinesReason: confirmReason } }] : []),
      ...(result.posted.includes(doc.docNo) ? [{
        kind: 'step', docId: doc.id, from: ['counted'], by: by(user, at),
        set: { status: 'posted', postedBy: by(user, at), materialDoc: result.materialDocs[doc.docNo] || null, differences: result.differences.filter(item => item.docNo === doc.docNo).map(({ material, book, counted, diff, amount }) => ({ material, book, counted, diff, amount })) },
      }] : unknown.includes(doc.docNo) ? [{ kind: 'unknown', docId: doc.id, sapUnknown: { step: 'post', status: 'counted', by: by(user, at), detail: 'not-listed-in-mi22' } }] : []),
    ])
    const [saved, marked] = await Promise.all([changes.length ? persist(user, id, changes) : true, markPosted()])
    if (!saved && result.posted.length) throw saveFailed(`bogføringen af ${result.posted.join(', ')}`)
    return { ...(await list(user, id)), posted: result.posted, open: result.open, unknown, marked }
  }

  /** MI02 for a wrong document (created or printed); it frees the materials for a new document. */
  async function remove(user, id, docId) {
    const { docs, role } = await context(user, id)
    const doc = docs.find(item => item.id === docId)
    const reason = refusal({ action: 'delete', role, email: user.email, doc })
    if (reason) throw codeError('PIDOC_FORBIDDEN', reason)
    const result = await writer.deleteDocument({ docNo: doc.docNo, year: doc.year, reference: doc.reference })
    const at = now()
    const change = { kind: 'step', docId, from: null, by: by(user, at), set: { status: 'deleted', deletedBy: { ...by(user, at), message: result.message } } }
    if (!(await persist(user, id, [change]))) throw saveFailed(`sletningen af ${doc.docNo}`)
    return list(user, id)
  }

  /**
   * A manager's decision on a document SAP may or may not have (status unknown), after looking in SAP (MI03/MI22):
   * `saved` with the document number typed in (an unknown create gets that number; a count or posting must name the
   * document itself) makes it created, counted or posted as the step it came from (a count: the materials sent then are
   * entered, and it is counted once every line is, else printed so the admin enters the rest); `missing` releases an unknown create
   * (kept as deleted) and takes a count or posting back to the step before, so it can be done again. SAP is not touched.
   * Who, when, why and the step it came from are added to `sapResolutions`. A resolved posting marks its materials
   * "Bogført i SAP" as a posting does.
   */
  async function resolve(user, id, docId, { outcome, docNo, reason } = {}) {
    const { docs, role } = await context(user, id)
    const doc = docs.find(item => item.id === docId)
    const refused = refusal({ action: 'resolve', role, email: user.email, doc })
    if (refused) throw codeError('PIDOC_FORBIDDEN', refused)
    if (!RESOLUTIONS.has(outcome)) throw codeError('PIDOC_INVALID', 'Vælg om dokumentet findes i SAP')
    const text = clean(reason, 300)
    if (!text) throw codeError('PIDOC_INVALID', 'Skriv hvad SAP viser')
    const step = doc.sapUnknown?.step || 'create'
    const number = String(docNo ?? '').trim()
    if (outcome === 'saved' && !DOC_NO.test(number)) throw codeError('PIDOC_INVALID', 'Skriv SAP-dokumentnummeret (9 eller 10 cifre)')
    if (outcome === 'saved' && step !== 'create' && number !== doc.docNo) throw codeError('PIDOC_INVALID', `Dokumentnummeret er ${doc.docNo}`)
    const at = now()
    let resolvedTo = null
    await repo.changePiDocs(user.team, id, all => {
      const current = all[docId]
      if (statusOf(current) !== 'unknown') throw changed()
      const { sapUnknown = {}, ...rest } = current
      const sapResolutions = [...(current.sapResolutions || []), { ...sapUnknown, step, outcome, docNo: outcome === 'saved' ? number : null, reason: text, resolvedBy: by(user, at) }]
      const doer = sapUnknown.by || by(user, at)
      if (step === 'create' && outcome === 'saved') {
        if (all[number] && number !== docId) throw codeError('PIDOC_INVALID', `${number} er allerede et SAP-dokument i optællingen`)
        delete all[docId]
        resolvedTo = { ...rest, id: number, docNo: number, year: rest.year || String(new Date(rest.createdBy?.at || at).getFullYear()), system: rest.system || system, status: 'created', sapResolutions }
        all[number] = resolvedTo
      } else if (step === 'create') {
        resolvedTo = { ...rest, status: 'deleted', sapResolutions }
        all[docId] = resolvedTo
      } else if (step === 'count') {
        // "Saved" enters the materials SAP was given when it went unknown; the document is counted only when every line is,
        // otherwise the admin carries on with the rest. "Not saved" enters nothing.
        const sent = Array.isArray(sapUnknown.materials) ? sapUnknown.materials : []
        const entered = outcome === 'saved' && sent.length
          ? { ...(rest.entered || {}), ...Object.fromEntries(sent.map(item => [item.material, { qty: item.qty, by: doer.email, at: doer.at, resolvedBy: lower(user.email) }])) }
          : rest.entered
        const complete = outcome === 'saved' && rest.lines.every(line => entered?.[line.material])
        resolvedTo = { ...rest, ...(entered ? { entered } : {}), status: complete ? 'counted' : 'printed', ...(complete ? { countedBy: doer } : {}), sapResolutions }
        all[docId] = resolvedTo
      } else {
        resolvedTo = { ...rest, status: outcome === 'saved' ? 'posted' : 'counted', ...(outcome === 'saved' ? { postedBy: doer, materialDoc: rest.materialDoc || null, differences: rest.differences || [] } : {}), sapResolutions }
        all[docId] = resolvedTo
      }
      return { all }
    })
    if (resolvedTo?.status === 'posted') {
      const materials = resolvedTo.lines.map(line => line.material)
      await counts.markPosted(user, id, materials).catch(error => console.error('CountPoint: could not mark as posted', materials.join(', '), error?.code || error?.message))
    }
    return list(user, id)
  }

  /**
   * "Tjek i SAP": a proposal for the manager's decision on an unknown document, from what MI22 (by the document's
   * reference) and MI20 (its counted items) show. Same right as `resolve`. SAP is only read and nothing is saved: the
   * manager still decides with `resolve`. `outcome` is 'saved', 'missing' or null (the app cannot tell, e.g. several
   * documents on one reference: it never picks one of them); `reason` starts with the time of the check.
   */
  async function check(user, id, docId) {
    const { docs, role } = await context(user, id)
    const doc = docs.find(item => item.id === docId)
    const refused = refusal({ action: 'resolve', role, email: user.email, doc })
    if (refused) throw codeError('PIDOC_FORBIDDEN', refused)
    if (!doc.reference) throw codeError('PIDOC_INVALID', 'Dokumentet mangler CountPoints kode og kan ikke slås op i SAP. Tjek det i SAP (MI03)')
    const step = doc.sapUnknown?.step || 'create'
    const year = doc.year || String(new Date(doc.createdBy?.at || now()).getFullYear())
    const found = await writer.checkDocument({ reference: doc.reference, docNo: step === 'create' ? null : doc.docNo, year })
    const stamp = `Tjek i SAP ${dateTime(now())}: `
    const answer = (outcome, docNo, reason, summary) => ({ outcome, docNo, reason: clean(stamp + reason, 300), summary: clean(summary, 300) })
    // MI22 shows a posted document without any status and an open one as "Doc. Active"; any other status (e.g. deleted in
    // MI02) is neither, so the app proposes nothing for it.
    const statusText = item => `med status "${item.status}"`
    if (step === 'create') {
      const numbers = found.docs.map(item => item.docNo)
      if (numbers.length === 1) {
        const [only] = found.docs
        if (only.active || only.posted) {
          // SAP may leave a material out of the document: still the proposal, but the manager is told which one.
          const inDoc = new Set(only.materials.map(material => String(material).toUpperCase()))
          const left = [...new Set((doc.lines || []).map(line => String(line.material).toUpperCase()))].filter(material => !inDoc.has(material))
          const summary = left.length ? `SAP har oprettet dokument ${only.docNo}, men ${names(left)} er ikke med i dokumentet.` : `SAP har oprettet dokument ${only.docNo}.`
          return answer('saved', only.docNo, `MI22 viser dokument ${only.docNo} på referencen ${doc.reference}.`, summary)
        }
        return answer(null, null, `MI22 viser dokument ${only.docNo} på referencen ${doc.reference} ${statusText(only)}.`, `SAP har dokument ${only.docNo} ${statusText(only)}. Tjek det i SAP (MI03).`)
      }
      const said = found.messages?.mi22 ? ` (SAP: ${found.messages.mi22})` : ''
      // MI31 may still be open, or SAP still creating: nothing listed yet is only final once the window is closed.
      if (!numbers.length) return answer('missing', null, `MI22 viser intet dokument på referencen ${doc.reference}${said}.`, 'SAP har ikke oprettet noget dokument. Er MI31-vinduet stadig åbent, så luk det og tjek igen.')
      return answer(null, null, `MI22 viser ${numbers.length} dokumenter på referencen ${doc.reference}: ${numbers.join(', ')}.`, `SAP har ${numbers.length} dokumenter på referencen: ${numbers.join(', ')}. Optælling vælger ikke ét af dem. Tjek dem i SAP (MI03).`)
    }
    const listed = found.docs.find(item => item.docNo === doc.docNo)
    const inMi22 = !listed ? `MI22 viser ikke ${doc.docNo} på referencen ${doc.reference}.`
      : listed.active ? `MI22 viser ${doc.docNo} som aktivt.`
        : listed.posted ? `MI22 viser ${doc.docNo} uden status (bogført).`
          : `MI22 viser ${doc.docNo} ${statusText(listed)}.`
    const otherStatus = Boolean(listed) && !listed.active && !listed.posted
    const otherSummary = () => `MI22 viser ${doc.docNo} ${statusText(listed)}. Tjek dokumentet i SAP (MI03).`
    if (step === 'post') {
      if (!listed) return answer(null, doc.docNo, inMi22, `MI22 viser ikke ${doc.docNo}. Tjek dokumentet i SAP (MI03).`)
      if (listed.active) return answer('missing', doc.docNo, inMi22, `${doc.docNo} er ikke bogført i SAP.`)
      if (listed.posted) return answer('saved', doc.docNo, inMi22, `${doc.docNo} er bogført i SAP.`)
      return answer(null, doc.docNo, inMi22, otherSummary())
    }
    // A count: the materials SAP was given when it went unknown (older marks: every line).
    const recorded = Array.isArray(doc.sapUnknown?.materials) ? doc.sapUnknown.materials.map(item => item?.material).filter(Boolean) : []
    const sent = recorded.length ? recorded : doc.lines.map(line => line.material)
    const counted = new Set(found.counted.map(material => String(material).toUpperCase()))
    const hit = sent.filter(material => counted.has(String(material).toUpperCase()))
    const miss = sent.filter(material => !counted.has(String(material).toUpperCase()))
    const inMi20 = !sent.length ? `MI20 viser ${found.counted.length ? names(found.counted) : 'intet'} som talt.`
      : !miss.length ? `MI20 viser ${names(hit)} som talt.`
        : !hit.length ? `MI20 viser ingen af ${names(miss)} som talt.`
          : `MI20 viser ${names(hit)} som talt, men ikke ${names(miss)}.`
    const reason = `${inMi22} ${inMi20}`
    if (otherStatus) return answer(null, doc.docNo, reason, otherSummary())
    if ((sent.length && !miss.length) || listed?.posted) return answer('saved', doc.docNo, reason, `SAP har antallet på ${doc.docNo}.`)
    if (!sent.length) return answer(null, doc.docNo, reason, `Optælling ved ikke, hvilke materialer SAP fik. Tjek dokumentet i SAP (MI03).`)
    if (!listed) return answer(null, doc.docNo, reason, `MI22 viser ikke ${doc.docNo}. Tjek dokumentet i SAP (MI03).`)
    if (!hit.length) return answer('missing', doc.docNo, reason, `SAP har ikke antallet på ${doc.docNo}.`)
    return answer(null, doc.docNo, reason, `SAP har kun antallet for ${names(hit)} på ${doc.docNo}. Tjek dokumentet i SAP (MI03).`)
  }

  /**
   * Holds SAP's answer (statusDocument) against the stored document: the differences in plain sentences, notes on what
   * could not be compared, the items side by side, and what a manager may take over (`proposal`: 'deleted', 'counted' or
   * 'posted', only forward, never from what may be another document, a counted one only with SAP's quantities for every
   * line, a posted one only with every line on SAP's document). MI02 removes a document that is deleted before it is counted, so one SAP does not have is proposed deleted when
   * Optælling made it in this system and year and has not counted it, and one deleted in the app agrees with SAP. Serial
   * numbers SAP shows for a counted blocked document (MI04) are held against today's list (copySerials for the document).
   */
  async function compareWithSap(user, id, doc, role, sap) {
    const app = statusOf(doc)
    const state = sapStateOf(sap)
    const lines = doc.lines || []
    const sapItems = sap.exists ? sap.items || [] : []
    const byMaterial = new Map(sapItems.map(item => [upper(item.material), item]))
    const inApp = new Set(lines.map(line => upper(line.material)))
    const differences = []
    const notes = []
    // Optælling made it in this system and year, so SAP's "does not exist" is about this very document.
    const madeHere = doc.system === system && Boolean(doc.year)
    const sentence = state === 'missing' && madeHere && app === 'deleted' ? null : statusSentence(state, sap, app)
    if (sentence) differences.push(sentence)
    const sameReference = !doc.reference || !sap.reference || upper(doc.reference) === upper(sap.reference)
    if (!sameReference) differences.push(`Referencen i SAP er ${sap.reference}, men Optællings er ${doc.reference}. Nummeret kan høre til et andet dokument.`)
    if (sap.exists) {
      for (const line of lines) {
        const item = byMaterial.get(upper(line.material))
        if (!item) differences.push(`${line.material} er ikke på dokumentet i SAP.`)
        else if (item.deleted && state !== 'deleted') differences.push(`${line.material} er slettet på dokumentet i SAP.`)
      }
      for (const item of sapItems) if (!inApp.has(upper(item.material)) && !item.deleted) differences.push(`SAP har ${item.material} på dokumentet, men det har Optælling ikke.`)
    }
    const read = sap.counts?.read || 'skipped'
    if (read !== 'read' && read !== 'skipped') notes.push(`Antal og serienumre kunne ikke læses i SAP: ${sap.counts?.message || read}`)
    const serialsOf = new Map()
    const unread = new Set()
    // Only serials entered in MI04 (blocked stock) are compared: today's list may hold the long serials where MI05 shows
    // SAP's short ones, and whether MI05 shows serials entered in ZMS_COUNT_SERIAL is not verified in QS4.
    const serialsInMi04 = countIn(doc).transaction === 'MI04'
    if (read === 'read') {
      for (const line of lines) {
        const item = byMaterial.get(upper(line.material))
        if (!item || item.deleted || typeof item.counted !== 'number') continue
        const entered = doc.entered?.[line.material]
        if (typeof entered?.qty === 'number' && entered.qty !== item.counted) differences.push(`${line.material}: SAP har talt ${item.counted}, Optælling har lagt ${entered.qty} på.`)
        if (!serialsInMi04 || !hasSerials(line)) continue
        if (!Array.isArray(item.serials)) {
          if (item.counted > 0) { notes.push(`${line.material}: serienumrene kunne ikke læses i SAP. Tjek dem i MI05.`); unread.add(line.material) }
          continue
        }
        let list
        try {
          list = (await counts.copySerials(user, id, { material: line.material, sloc: doc.sloc, stockType: doc.stockType, forDoc: true })).serials
        } catch (error) {
          notes.push(`${line.material}: dagens serienummerliste kunne ikke hentes (${error?.code || error?.message}).`)
          continue
        }
        const inSap = [...new Set(item.serials.map(upper))]
        const onList = [...new Set(list.map(upper))]
        const missing = onList.filter(serial => !inSap.includes(serial))
        const extra = inSap.filter(serial => !onList.includes(serial))
        const serials = { sap: item.serials.length, list: list.length, same: !missing.length && !extra.length && item.serials.length === list.length, missing, extra }
        serialsOf.set(line.material, serials)
        if (!serials.same) differences.push(`${line.material}: ${serials.sap} serienumre i SAP og ${serials.list} på dagens liste.${missing.length ? ` Mangler i SAP: ${names(missing)}.` : ''}${extra.length ? ` Ikke på listen: ${names(extra)}.` : ''}`)
      }
    }
    const countedInSap = line => typeof byMaterial.get(upper(line.material))?.counted === 'number' && !unread.has(line.material)
    // A posted document's materials are all marked "Bogført i SAP" when a manager lists the documents (markMissedPostings,
    // also in 1.7.0), so one SAP posted without some of its lines is shown, never taken over.
    const postedInSap = line => { const item = byMaterial.get(upper(line.material)); return Boolean(item) && !item.deleted }
    // Only a document deleted before it was counted is known to disappear from SAP.
    const goneFromSap = state === 'missing' && madeHere && ['created', 'printed'].includes(doc.status)
    const proposal = !sameReference || !OPEN_IN_APP.has(app) ? null
      : state === 'deleted' || goneFromSap ? 'deleted'
        : state === 'posted' ? (lines.every(postedInSap) ? 'posted' : null)
          : state === 'counted' && app !== 'counted' && read === 'read' && lines.length && lines.every(countedInSap) ? 'counted'
            : null
    if (proposal === 'deleted' && state === 'missing') notes.push('SAP fjerner et dokument helt, når det slettes, før det er talt. Optælling kan derfor rette det til slettet.')
    const itemOf = (material, item, own) => ({
      material, inApp: own, inSap: Boolean(item), deleted: Boolean(item?.deleted), counted: item?.counted ?? null, zeroCount: Boolean(item?.zeroCount),
      entered: own && typeof doc.entered?.[material]?.qty === 'number' ? doc.entered[material].qty : null, serials: serialsOf.get(material) ?? null,
    })
    return {
      app, sap: state, message: sap.message || '', reference: { sap: sap.reference || '', app: doc.reference || '' },
      counted: sap.counted, posted: sap.posted, deleted: sap.deleted, counts: { read, message: sap.counts?.message || '' },
      items: [...lines.map(line => itemOf(line.material, byMaterial.get(upper(line.material)), true)), ...sapItems.filter(item => !inApp.has(upper(item.material))).map(item => itemOf(item.material, item, false))],
      differences, notes, proposal,
      canApply: proposal !== null && refusal({ action: 'applySap', role, email: user.email, doc }) === null,
    }
  }

  /** The stored document with an SAP number in this system, and its year; refused before SAP is asked. */
  function docInSap(docs, docId) {
    const doc = docs.find(item => item.id === docId)
    if (!doc) throw codeError('PIDOC_INVALID', 'Dokumentet findes ikke')
    if (!DOC_NO.test(String(doc.docNo || ''))) throw codeError('PIDOC_INVALID', 'Dokumentet har intet SAP-nummer endnu. En manager afklarer det under Afklar')
    if (doc.system && doc.system !== system) throw codeError('PIDOC_INVALID', `Dokumentet er fra ${doc.system}, ikke ${system}`)
    return { doc, year: doc.year || String(new Date(doc.createdBy?.at || now()).getFullYear()) }
  }

  /**
   * "Tjek i SAP" for any document with an SAP number, for everyone in the count: SAP's status beside Optælling's
   * (compareWithSap). MI05 (quantities and serial numbers) is read only while Optælling has the document open. SAP is
   * only read and nothing is saved.
   */
  async function status(user, id, docId) {
    const { docs, role } = await context(user, id)
    const { doc, year } = docInSap(docs, docId)
    const sap = await writer.statusDocument({ docNo: doc.docNo, year, counts: !['posted', 'deleted'].includes(doc.status) })
    return { docId: doc.id, docNo: doc.docNo, year, system, checkedAt: now(), ...(await compareWithSap(user, id, doc, role, sap)) }
  }

  /**
   * "Ret Optælling til SAP" (managers): SAP is read again right before, so the change rests on what SAP shows now, and
   * its `proposal` is taken over: deleted (frees the materials), counted with SAP's quantities, or posted (the materials
   * are marked "Bogført i SAP"; only proposed when SAP has every line). `expected` is the proposal the manager saw; SAP showing another one now is
   * refused (PIDOC_CHANGED). Only statuses 1.7.0 knows are written, so both can run on the same files, and an unknown mark
   * is settled; a status that stays (an unknown posting SAP has not done) keeps who counted and what was entered. A
   * document changed meanwhile is refused (PIDOC_CHANGED). Who, when, from which status and what SAP showed are added to
   * `sapChecks`; not to `sapResolutions`, which clients before 1.7.2 write out as resolved unknown steps.
   */
  async function applySapStatus(user, id, docId, expected = null) {
    const { docs, role } = await context(user, id)
    const { doc, year } = docInSap(docs, docId)
    const refused = refusal({ action: 'applySap', role, email: user.email, doc })
    if (refused) throw codeError('PIDOC_FORBIDDEN', refused)
    const sap = await writer.statusDocument({ docNo: doc.docNo, year, counts: !['posted', 'deleted'].includes(doc.status) })
    const seen = await compareWithSap(user, id, doc, role, sap)
    if (!seen.proposal) throw codeError('PIDOC_INVALID', clean(`SAP viser ikke noget, Optælling kan rette dokumentet til. ${seen.notes.join(' ')}`, 500))
    if (expected && expected !== seen.proposal) throw codeError('PIDOC_CHANGED', 'SAP viser nu noget andet end før. Tryk Tjek i SAP igen')
    const at = now()
    const who = by(user, at)
    const reason = clean(`Tjek i SAP ${dateTime(at)}: ${seen.differences.join(' ')}`, 500)
    const quantities = Object.fromEntries(seen.items.filter(item => item.inApp && typeof item.counted === 'number').map(item => [item.material, { qty: item.counted, by: who.email, at, fromSap: true }]))
    await repo.changePiDocs(user.team, id, all => {
      const current = all[docId]
      if (!current || current.status !== doc.status || statusOf(current) !== seen.app) throw changed()
      const { sapUnknown, ...rest } = current
      const log = {
        outcome: seen.proposal, from: current.status, ...(sapUnknown ? { unknown: sapUnknown } : {}),
        sap: { state: seen.sap, counted: sap.counted, posted: sap.posted, deleted: sap.deleted, reference: seen.reference.sap }, docNo: current.docNo, reason, resolvedBy: who,
      }
      const next = seen.proposal === current.status ? {}
        : seen.proposal === 'deleted' ? { status: 'deleted', deletedBy: { ...who, message: 'Slettet i SAP' } }
          : seen.proposal === 'counted' ? { status: 'counted', countedBy: who, entered: { ...(rest.entered || {}), ...quantities } }
            : { status: 'posted', postedBy: who, materialDoc: rest.materialDoc || null, differences: rest.differences || [] }
      all[docId] = { ...rest, ...next, sapChecks: [...(rest.sapChecks || []), log] }
      return { all }
    })
    // A posted proposal needs every line on SAP's document and none deleted there (compareWithSap).
    if (seen.proposal === 'posted') {
      const materials = (doc.lines || []).map(line => line.material)
      await counts.markPosted(user, id, materials).catch(error => console.error('CountPoint: could not mark as posted', materials.join(', '), error?.code || error?.message))
    }
    return { ...(await list(user, id)), applied: seen.proposal }
  }

  return { list: (user, id) => list(user, id, { markMissed: true }), create, print, count, post, remove, resolve, check, status, applySapStatus }
}

module.exports = { createPiDocService }
