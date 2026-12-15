// SAP physical inventory documents for approved materials: which materials may share a document, which
// transaction takes the count, short or long serials, and who may do which step. Pure rules; SAP is driven elsewhere.
const { approvedWithLinesText } = require('./countDoc.cjs')

const MANAGER_ROLES = new Set(['manager', 'status-manager'])
const ACTIVE = new Set(['created', 'printed', 'counted', 'unknown'])
/** Next step per status, and the role that does it. */
const NEXT = Object.freeze({ created: 'print', printed: 'count', counted: 'post' })
const ACTION_ROLE = Object.freeze({ create: 'manager', print: 'manager', post: 'manager', delete: 'manager', count: 'admin', resolve: 'manager', applySap: 'manager' })

/**
 * 'unknown': SAP may have done a step whose result the app could not read (or could not record). It is stored as the
 * status the document had, with `sapUnknown` ({ step, status, … }) beside it, because 1.6.7 shows any other status as a
 * crash; a document whose status has moved on since (an older client took the step) is what its status says.
 */
function statusOf(doc) {
  if (!doc) return undefined
  return doc.status === 'unknown' || (doc.sapUnknown && doc.sapUnknown.status === doc.status) ? 'unknown' : doc.status
}
// Same as MI31's "Maximum No. of Items" in the guide.
const MAX_LINES = 20
// A document still 'creating' after this was left by a crashed app: it holds nothing any more.
const RESERVATION_MS = 20 * 60 * 1000

function codeError(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.code = code
  return error
}

/** Blocked serial numbers go into MI04 with the quantity (verified in QS4, on in PS4 from 15.12.2026); other serial lists into ZMS_COUNT_SERIAL. */
function transactionFor({ serialManaged, stockType }) {
  return serialManaged && stockType !== 'blocked' ? 'ZMS_COUNT_SERIAL' : 'MI04'
}

/**
 * The transaction stored on a line. 1.7.0 counts a line in ZMS_COUNT_SERIAL when it says so and otherwise in MI04 with a
 * quantity only, which cannot answer SAP's serial number dialog. So a serial line keeps saying ZMS_COUNT_SERIAL, also for
 * blocked stock, and a 1.7.0 admin keeps its own path. Where 1.7.2 counts it is decided when counting (transactionFor).
 */
function storedTransaction({ serialManaged }) {
  return serialManaged ? 'ZMS_COUNT_SERIAL' : 'MI04'
}

/** Blocked stock always takes the short serials; otherwise the serial rule of the material decides. */
function serialFormat({ stockType, rule }) {
  return stockType !== 'blocked' && rule?.unrestricted === true ? 'long' : 'short'
}

const lineKey = (material, sloc, stockType) => `${material}|${sloc}|${stockType}`

/**
 * Validates a new document and returns its lines. `rows` come from buildCountDoc; `docs` are the documents of the
 * count so far. New terminals (-0): one material per document. Used terminals (-0-R) and accessories: several, but only
 * of the same kind, and never with and without serial numbers together (each document goes through one transaction).
 * Never unrestricted and blocked together.
 */
function planDocument({ rows, docs = [], materials, sloc, stockType }) {
  const wanted = [...new Set((Array.isArray(materials) ? materials : []).map(value => String(value || '').trim().toUpperCase()).filter(Boolean))]
  if (!wanted.length) throw codeError('PIDOC_EMPTY', 'Vælg mindst ét materiale')
  if (wanted.length > MAX_LINES) throw codeError('PIDOC_TOO_MANY', `Højst ${MAX_LINES} materialer pr. optællingsdokument`)
  if (stockType !== 'unrestricted' && stockType !== 'blocked') throw codeError('PIDOC_INVALID', 'Ugyldig lagertype')
  const taken = new Set(docs.filter(doc => ACTIVE.has(statusOf(doc)) || doc.status === 'posted' || doc.status === 'creating').flatMap(doc => doc.lines.map(line => lineKey(line.material, doc.sloc, doc.stockType))))
  const lines = wanted.map(material => {
    const row = rows.find(item => item.material === material && item.sloc === sloc && item.stockType === stockType)
    if (!row) throw codeError('PIDOC_INVALID', `${material} er ikke talt i ${sloc} (${stockType})`)
    if (row.status !== 'approved') throw codeError('PIDOC_NOT_APPROVED', `${material} er ikke godkendt`)
    if (row.serialLinesAtApproval) throw codeError('APPROVED_WITH_SERIAL_LINES', approvedWithLinesText(material))
    if (taken.has(lineKey(material, sloc, stockType))) throw codeError('PIDOC_EXISTS', `${material} har allerede et SAP-dokument`)
    return { material, description: row.description || '', kind: row.kind, serialManaged: row.serialManaged === true, transaction: storedTransaction(row) }
  })
  if (lines.some(line => line.kind === 'new') && lines.length > 1) throw codeError('PIDOC_ONE_NEW', 'Nye terminaler (-0) får ét dokument pr. materiale')
  if (new Set(lines.map(line => line.kind)).size > 1) throw codeError('PIDOC_MIXED', 'Brugte terminaler og tilbehør skal på hver sit dokument')
  if (new Set(lines.map(line => line.serialManaged)).size > 1) throw codeError('PIDOC_MIXED', 'Tilbehør med og uden serienumre skal på hver sit dokument')
  return { sloc, stockType, kind: lines[0].kind, transaction: lines[0].transaction, lines }
}

/** May `role` (manager | status-manager | admin | user) do `action` on `doc` now? Returns null or the reason. */
function refusal({ action, role, email, doc }) {
  const needs = ACTION_ROLE[action]
  if (!needs) return 'Ukendt handling'
  if (needs === 'manager' && !MANAGER_ROLES.has(role)) return 'Kun managers og status managers kan gøre det'
  if (needs === 'admin' && role !== 'admin') return 'Kun admins lægger antal og serienumre på'
  if (action === 'create') return null
  if (!doc) return 'Dokumentet findes ikke'
  // "Ret Optælling til SAP": whatever the status, SAP's answer decides what may be taken over (piDocService.status).
  if (action === 'applySap') return null
  const status = statusOf(doc)
  if (action === 'resolve') return status === 'unknown' ? null : 'Dokumentet venter ikke på en afklaring'
  if (status === 'unknown') return 'Optælling ved ikke, om SAP har gemt. En manager skal afklare dokumentet først'
  if (action === 'delete') return status === 'created' || status === 'printed' ? null : 'Dokumentet kan ikke slettes, når der er lagt antal på'
  if (NEXT[status] !== action) return 'Dokumentet er ikke klar til det trin'
  if (action === 'count' && String(email || '').toLowerCase() === doc.createdBy?.email) return 'Den der oprettede dokumentet må ikke lægge antal på'
  return null
}

module.exports = { transactionFor, serialFormat, planDocument, refusal, statusOf, NEXT, ACTIVE, MAX_LINES, RESERVATION_MS }
