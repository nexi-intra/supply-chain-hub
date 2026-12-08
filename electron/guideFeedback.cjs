// Guide feedback: anyone who can read a guide can report a wrong or unclear step (or a quoted sentence in a
// Word guide) or suggest new text. One key in the shared store, so no one writes in another team's folder.
// Everything is decided here in the main process; the renderer only sends commands.
const crypto = require('node:crypto')
const { LIBRARIES, KINDS } = require('./libraryKeys.cjs')
const { guideAccessIds } = require('./guideGrants.cjs')
const { SHARED_OWNER, OPEN, DAY, FROM, list, normalize, same, strings, findUser, isHomeManager, handlerTeams, canHandle, notifies, canApprove, reconcile, prune } = require('./guideFeedbackRules.cjs')
const { aliasFor, DELETED_NAME } = require('./sharedErasure.cjs')

const KEY = 'guide-feedback'
const ADMINS_KEY = 'guide-admin-emails'
const TYPES = ['wrong', 'unclear', 'suggestion']
const TEXT_LIMIT = 2000
const TITLE_LIMIT = 300
const REASON_LIMIT = 500
const OPEN_PER_PERSON = 5
const OPERATION_LIMIT = 500
const RETRIES = 3
const MINE_CLOSED_DAYS = 30
// Snapshots share team reads of these keys for a while; review requests are always read fresh for reconciliation.
const TEAM_READ_MEMO_MS = 30000
const MEMO_KEYS = new Set(['users', ADMINS_KEY, ...KINDS.map(kind => LIBRARIES[kind].items)])
// The registry directory must list at least this many people before anyone missing from it is pseudonymised.
const MIN_DIRECTORY = 2
const ALIAS_DOMAIN = '@slettet.invalid'
const FIELDS = {
  create: ['library', 'ownerTeamCode', 'guideId', 'stepId', 'quote', 'feedbackType', 'comment', 'proposedText'],
  'start-fix': ['feedbackId', 'reviewRequestId', 'reviewTeamCode'],
  reject: ['feedbackId', 'reason'],
  'mark-fixed': ['feedbackId'],
  reopen: ['feedbackId'],
}
const ITEM_FIELDS = ['id', 'library', 'ownerTeamCode', 'sharedWithTeamCodes', 'guideId', 'guideTitle', 'guideVersion', 'stepId', 'stepNumber', 'stepText', 'quote', 'type', 'comment', 'proposedText', 'reporterEmail', 'reporterName', 'reporterTeamCode', 'createdAt', 'status', 'reviewRequestId', 'reviewTeamCode', 'resolvedBy', 'resolvedAt', 'rejectReason']
// Line breaks and tabs are allowed in free text; other control and direction characters are not.
const UNSAFE_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

// The code is repeated in the message: only the message survives the trip to the renderer.
function fail(code, message = code) { const error = new Error(message === code ? code : `${code}: ${message}`); error.code = code; throw error }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const available = (read, message) => Promise.resolve().then(read).catch(() => fail('FEEDBACK_UNAVAILABLE', message))
const unavailable = error => error?.code === 'FEEDBACK_UNAVAILABLE'
function text(value, label, limit = TEXT_LIMIT) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || UNSAFE_TEXT.test(value)) fail('FEEDBACK_INVALID', `Invalid ${label}`)
  const result = value.trim()
  if (result.length > limit) fail('FEEDBACK_INVALID', `The ${label} is too long`)
  return result
}
function identifier(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) fail('FEEDBACK_INVALID', `Invalid ${label}`)
  return value
}
// Guide and step ids come from older imports too, so only their size and characters are checked.
function reference(value, label) {
  if (typeof value !== 'string' || !value || value.length > 200 || UNSAFE_TEXT.test(value)) fail('FEEDBACK_INVALID', `Invalid ${label}`)
  return value
}

/** Picks and checks the fields of a command. Unknown fields are ignored: identity and guide data never come from the renderer. */
function normalizeCommand(input) {
  if (!plain(input) || typeof input.type !== 'string' || !Object.hasOwn(FIELDS, input.type)) fail('FEEDBACK_INVALID', 'Invalid command')
  const command = { operationId: identifier(input.operationId, 'operationId'), type: input.type }
  if (input.type === 'create') {
    if (!KINDS.includes(input.library)) fail('FEEDBACK_INVALID', 'Invalid library')
    if (!TYPES.includes(input.feedbackType)) fail('FEEDBACK_INVALID', 'Invalid feedback type')
    Object.assign(command, { library: input.library, ownerTeamCode: reference(input.ownerTeamCode, 'ownerTeamCode'), guideId: reference(input.guideId, 'guideId'), feedbackType: input.feedbackType })
    if (input.stepId !== undefined && input.stepId !== null) command.stepId = reference(input.stepId, 'stepId')
    const quote = text(input.quote, 'quote'), proposedText = text(input.proposedText, 'proposed text')
    if (quote) command.quote = quote
    command.comment = text(input.comment, 'comment')
    if (proposedText) {
      if (command.feedbackType !== 'suggestion') fail('FEEDBACK_INVALID', 'Only a suggestion has proposed text')
      command.proposedText = proposedText
    }
    if (!command.comment && !command.proposedText) fail('FEEDBACK_INVALID', 'A comment or proposed text is required')
    return command
  }
  command.feedbackId = identifier(input.feedbackId, 'feedbackId')
  if (input.type === 'start-fix') Object.assign(command, { reviewRequestId: reference(input.reviewRequestId, 'reviewRequestId'), reviewTeamCode: reference(input.reviewTeamCode, 'reviewTeamCode') })
  if (input.type === 'reject') {
    command.reason = text(input.reason, 'reason', REASON_LIMIT)
    if (!command.reason) fail('FEEDBACK_INVALID', 'A reason is required')
  }
  return command
}

function readData(value) {
  if (value === undefined) return { items: [], operations: [] }
  const rows = entries => entries.some(entry => !plain(entry) || typeof entry.id !== 'string')
  if (!plain(value) || !Array.isArray(value.items) || !Array.isArray(value.operations) || rows(value.items) || rows(value.operations)) {
    fail('FEEDBACK_UNAVAILABLE', 'Invalid guide feedback data')
  }
  return value
}

const publicItem = item => Object.fromEntries(ITEM_FIELDS.filter(field => item[field] !== undefined).map(field => [field, structuredClone(item[field])]))

/** Where in the guide the report points: a step in a guide with steps, a quoted sentence in a Word guide. */
function locate(guide, cmd) {
  if (guide.preserveWordLayout === true) {
    if (cmd.stepId) fail('FEEDBACK_INVALID', 'A Word guide has no steps')
    if (!cmd.quote) fail('FEEDBACK_INVALID', 'Quote the sentence')
    return { quote: cmd.quote }
  }
  if (cmd.quote) fail('FEEDBACK_INVALID', 'Choose a step instead of a quote')
  if (!cmd.stepId) fail('FEEDBACK_INVALID', 'Choose a step')
  const sections = list(guide.sections)
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
    const steps = list(sections[sectionIndex]?.steps), stepIndex = steps.findIndex(step => step?.id === cmd.stepId)
    if (stepIndex === -1) continue
    const stepText = typeof steps[stepIndex].text === 'string' ? steps[stepIndex].text.slice(0, TEXT_LIMIT) : ''
    return { stepId: cmd.stepId, stepNumber: `${sectionIndex + 1}.${stepIndex + 1}`, stepText }
  }
  fail('FEEDBACK_INVALID', 'The step does not exist')
}

/**
 * `listKnownEmails(options)` gives every e-mail in the registry's user directory (a Set or other iterable); `{ fresh: true }`
 * asks for a read that bypasses any cache. Without it, or when it fails, no one is pseudonymised.
 */
function createGuideFeedbackService({ getStore, readTeamKey, readSharedKey, listTeams, listKnownEmails, now = Date.now, makeId = crypto.randomUUID, onChanged, teamReadMemoMs = TEAM_READ_MEMO_MS } = {}) {
  if ([getStore, readTeamKey, readSharedKey, listTeams].some(dependency => typeof dependency !== 'function')) throw new TypeError('Invalid guide feedback service dependencies')

  // Team reads shared across snapshots (MEMO_KEYS only). A failed read is forgotten at once.
  const memo = new Map()
  function remembered(teamCode, key) {
    const id = `${teamCode}\n${key}`, at = now(), hit = memo.get(id)
    if (hit && at >= hit.at && at - hit.at < teamReadMemoMs) return hit.value
    const value = Promise.resolve().then(() => readTeamKey(teamCode, key))
    memo.set(id, { at, value })
    value.catch(() => { if (memo.get(id)?.value === value) memo.delete(id) })
    return value
  }

  /**
   * Reads team and shared keys once per command or snapshot. A failing read is FEEDBACK_UNAVAILABLE; an unregistered team has no data.
   * A snapshot (`memoize`) may reuse a recent team read of the MEMO_KEYS; a command always reads fresh.
   */
  function reader(registered, memoize) {
    const cache = new Map()
    const load = (id, read) => {
      if (!cache.has(id)) cache.set(id, available(read, 'The guide data could not be read'))
      return cache.get(id)
    }
    const teamRead = (teamCode, key) => memoize && MEMO_KEYS.has(key) ? remembered(teamCode, key) : readTeamKey(teamCode, key)
    return {
      team: async (teamCode, key) => registered.includes(teamCode) ? load(`team\n${teamCode}\n${key}`, () => teamRead(teamCode, key)) : undefined,
      shared: key => load(`shared\n${key}`, () => readSharedKey(key)),
    }
  }

  async function context(actor, { memoize = false } = {}) {
    if (!plain(actor) || typeof actor.email !== 'string' || !actor.email.trim() || !plain(actor.home) || typeof actor.home.folderName !== 'string' || !actor.home.folderName || !Array.isArray(actor.teams)) {
      fail('AUTH_REQUIRED', 'An authenticated employee is required')
    }
    const registered = list(await available(listTeams, 'The team list could not be read')).map(team => team?.folderName).filter(code => typeof code === 'string')
    const creator = actor.homeRole === 'creator'
    // The creator can open every hub; everyone else reads the hubs the auth actor lists.
    const memberTeamCodes = actor.teams.map(team => team?.folderName).filter(code => registered.includes(code))
    const teamCodes = creator ? registered : memberTeamCodes
    const email = normalize(actor.email), homeTeamCode = actor.home.folderName, read = reader(registered, memoize)
    const homeUsers = await read.team(homeTeamCode, 'users')
    return {
      email, homeTeamCode, teamCodes, memberTeamCodes, registered, creator, homeUsers, read,
      homeManager: isHomeManager(actor.homeRole, homeUsers, email), roleManager: isHomeManager(undefined, homeUsers, email),
    }
  }

  function stamp() {
    const value = now()
    if (!Number.isFinite(value)) fail('FEEDBACK_INVALID', 'Invalid clock')
    return new Date(value).toISOString()
  }
  const newId = () => identifier(makeId(), 'generated id')
  const fingerprintOf = (email, command) => crypto.createHash('sha256').update(JSON.stringify({ email, command })).digest('hex')

  /** Finds the guide where it lives and checks that the actor may read it. Access is checked before existence. */
  async function readableGuide(ctx, cmd) {
    const keys = LIBRARIES[cmd.library]
    if (cmd.ownerTeamCode === SHARED_OWNER) {
      const guide = list(await ctx.read.shared(keys.shared)).find(item => item?.id === cmd.guideId)
      const sharedWithTeamCodes = strings(guide?.sharedWithTeamCodes)
      // A missing shared guide gives the same answer as one the actor cannot read, so ids cannot be probed.
      if (!guide || !sharedWithTeamCodes.some(code => ctx.teamCodes.includes(code))) fail('FEEDBACK_FORBIDDEN', 'You cannot read this guide')
      return { guide, sharedWithTeamCodes }
    }
    if (!ctx.registered.includes(cmd.ownerTeamCode)) fail('FEEDBACK_INVALID', 'Unknown team')
    const readable = ctx.teamCodes.includes(cmd.ownerTeamCode) || guideAccessIds(await ctx.read.team(cmd.ownerTeamCode, keys.requests), ctx.email, ctx.homeTeamCode, now()).has(cmd.guideId)
    if (!readable) fail('FEEDBACK_FORBIDDEN', 'You cannot read this guide')
    const guide = list(await ctx.read.team(cmd.ownerTeamCode, keys.items)).find(item => item?.id === cmd.guideId)
    if (!guide) fail('FEEDBACK_NOT_FOUND', 'The guide does not exist')
    return { guide }
  }

  function reporterName(ctx) {
    const user = findUser(ctx.homeUsers, ctx.email)
    return typeof user?.fullName === 'string' && user.fullName.trim() ? user.fullName.trim() : ctx.email
  }

  /** The guide as it is now (null when it is gone); reports keep the title and step text from when they were made. */
  async function currentGuide(ctx, item) {
    const keys = LIBRARIES[item.library]
    const guides = item.ownerTeamCode === SHARED_OWNER ? await ctx.read.shared(keys.shared) : await ctx.read.team(item.ownerTeamCode, keys.items)
    return list(guides).find(guide => plain(guide) && guide.id === item.guideId) || null
  }

  /** Who handles a report: the guide's current responsible person (while still a user in a handling team) and the Guide Admins and managers of the handling teams. */
  async function handling(ctx, item) {
    const guide = await currentGuide(ctx, item)
    const teams = handlerTeams(item, guide).filter(code => ctx.registered.includes(code))
    const admins = Object.fromEntries(await Promise.all(teams.map(async code => [code, list(await ctx.read.team(code, ADMINS_KEY))])))
    const facts = { responsibleEmail: typeof guide?.responsibleEmail === 'string' ? normalize(guide.responsibleEmail) : '', teams, admins }
    return { ...facts, responsibleActive: await responsibleActive(ctx, facts) }
  }

  async function responsibleActive(ctx, facts) {
    if (!facts.responsibleEmail) return false
    const users = await Promise.all(facts.teams.map(code => ctx.read.team(code, 'users')))
    return users.some(entries => findUser(entries, facts.responsibleEmail))
  }

  const reviewRequests = (ctx, library, teamCode) => ctx.read.team(teamCode, LIBRARIES[library].reviewRequests)
  const findRequest = (requests, id) => list(requests).find(request => plain(request) && request.id === id)

  async function mayHandle(ctx, item, cmd) {
    if (canHandle(ctx, await handling(ctx, item))) return true
    if (cmd.type !== 'mark-fixed' || item.status !== 'in-review' || typeof item.reviewTeamCode !== 'string' || !ctx.registered.includes(item.reviewTeamCode)) return false
    const request = findRequest(await reviewRequests(ctx, item.library, item.reviewTeamCode), item.reviewRequestId)
    return Boolean(request) && canApprove(ctx, request, item.reviewTeamCode, { [item.reviewTeamCode]: list(await ctx.read.team(item.reviewTeamCode, ADMINS_KEY)) })
  }

  /** Reads what a create needs from outside the feedback key (guide, users). Runs once per command. */
  async function prepareCreate(ctx, cmd) {
    const { guide, sharedWithTeamCodes } = await readableGuide(ctx, cmd)
    return {
      library: cmd.library, ownerTeamCode: cmd.ownerTeamCode, ...(sharedWithTeamCodes ? { sharedWithTeamCodes } : {}),
      guideId: cmd.guideId, guideTitle: typeof guide.title === 'string' ? guide.title.slice(0, TITLE_LIMIT) : '', ...(typeof guide.version === 'string' ? { guideVersion: guide.version } : {}),
      ...locate(guide, cmd), type: cmd.feedbackType, comment: cmd.comment, ...(cmd.proposedText ? { proposedText: cmd.proposedText } : {}),
      reporterEmail: ctx.email, reporterName: reporterName(ctx), reporterTeamCode: ctx.homeTeamCode,
    }
  }

  /** Applies one command to `data` (mutated); returns the stored item. Who may act is checked before the state. */
  async function apply(ctx, data, cmd, prepared, at) {
    if (cmd.type === 'create') {
      const openOwn = data.items.filter(item => item.library === cmd.library && item.ownerTeamCode === cmd.ownerTeamCode && item.guideId === cmd.guideId && same(item.reporterEmail, ctx.email) && OPEN.includes(item.status))
      if (openOwn.length >= OPEN_PER_PERSON) fail('FEEDBACK_LIMIT', 'You already have 5 open reports on this guide')
      const item = { id: newId(), ...prepared, createdAt: at, status: 'open' }
      data.items.push(item)
      return item
    }
    const index = data.items.findIndex(item => item.id === cmd.feedbackId)
    if (index === -1) fail('FEEDBACK_NOT_FOUND', 'The report does not exist')
    const item = data.items[index]
    if (!KINDS.includes(item.library)) fail('FEEDBACK_UNAVAILABLE', 'Invalid guide feedback data')
    if (!(await mayHandle(ctx, item, cmd))) fail('FEEDBACK_FORBIDDEN', 'You cannot handle this report')
    if (!FROM[cmd.type].includes(item.status)) fail('FEEDBACK_STATE', `A report that is ${item.status} cannot change this way`)
    let next
    if (cmd.type === 'start-fix') {
      // The request must live in one of the teams that handle the report; the actor's home team counts only when it is one of them.
      const teams = (await handling(ctx, item)).teams
      const request = teams.includes(cmd.reviewTeamCode) && ctx.registered.includes(cmd.reviewTeamCode) ? findRequest(await reviewRequests(ctx, item.library, cmd.reviewTeamCode), cmd.reviewRequestId) : null
      if (!request || request.guideId !== item.guideId) fail('FEEDBACK_INVALID', 'The review request does not exist for this guide')
      next = { ...item, status: 'in-review', reviewRequestId: cmd.reviewRequestId, reviewTeamCode: cmd.reviewTeamCode }
    } else if (cmd.type === 'reject') {
      next = { ...item, status: 'rejected', rejectReason: cmd.reason, resolvedBy: ctx.email, resolvedAt: at }
    } else if (cmd.type === 'mark-fixed') {
      next = { ...item, status: 'fixed', resolvedBy: ctx.email, resolvedAt: at }
    } else {
      const { reviewRequestId, reviewTeamCode, ...rest } = item
      next = { ...rest, status: 'open' }
    }
    data.items[index] = next
    return next
  }

  /** The registry's e-mails in lower case; null when the directory cannot be read or is too small to trust. */
  async function knownEmails(options) {
    if (typeof listKnownEmails !== 'function') return null
    try {
      const value = await listKnownEmails(options)
      if (!value || typeof value === 'string' || typeof value[Symbol.iterator] !== 'function') return null
      const known = new Set([...value].filter(email => typeof email === 'string').map(normalize).filter(Boolean))
      return known.size >= MIN_DIRECTORY ? known : null
    } catch {
      return null
    }
  }

  /**
   * People erased or renamed on a client that does not know this key (1.7.0) are still named here. Every e-mail that is
   * no longer in the registry becomes the same pseudonym `eraseSharedUserData` uses, and their reports lose the name.
   * A miss in a cached directory is confirmed with a fresh read; the acting user and existing pseudonyms are never touched.
   */
  async function sweepUnknown(data, actorEmail) {
    const candidate = value => typeof value === 'string' && value.includes('@') && !normalize(value).endsWith(ALIAS_DOMAIN) && normalize(value) !== actorEmail
    const emails = [...data.items.flatMap(item => [item.reporterEmail, item.resolvedBy]), ...data.operations.map(operation => operation.actorEmail)]
    const candidates = [...new Set(emails.filter(candidate).map(normalize))]
    if (candidates.length === 0) return
    let known = await knownEmails()
    if (known && candidates.some(email => !known.has(email))) known = await knownEmails({ fresh: true })
    if (!known) return
    const gone = value => candidate(value) && !known.has(normalize(value))
    if (!candidates.some(gone)) return
    data.items = data.items.map(item => {
      if (!gone(item.reporterEmail) && !gone(item.resolvedBy)) return item
      const next = { ...item }
      if (gone(item.reporterEmail)) Object.assign(next, { reporterEmail: aliasFor(normalize(item.reporterEmail)), reporterName: DELETED_NAME })
      if (gone(item.resolvedBy)) next.resolvedBy = aliasFor(normalize(item.resolvedBy))
      return next
    })
    data.operations = data.operations.map(operation => gone(operation.actorEmail) ? { ...operation, actorEmail: aliasFor(normalize(operation.actorEmail)) } : operation)
  }

  /**
   * Writes with compare-and-set; closed reports past their time are dropped and people no longer in the registry are
   * pseudonymised on every write. Returns false on a conflict.
   */
  async function write(store, actual, data, at, actorEmail) {
    data.items = prune(data.items, Date.parse(at))
    await sweepUnknown(data, actorEmail)
    try {
      await store.updateAsync(KEY, { op: 'compareAndSet', expected: actual, value: data })
    } catch (error) {
      if (error.code === 'KV_CONFLICT') return false
      throw error
    }
    if (onChanged) { try { await onChanged([KEY]) } catch {} }
    return true
  }

  async function command(actor, input) {
    let captured
    try { captured = structuredClone(input) } catch { fail('FEEDBACK_INVALID', 'Invalid command payload') }
    const ctx = await context(actor)
    const cmd = normalizeCommand(captured)
    const fingerprint = fingerprintOf(ctx.email, cmd)
    const store = await getStore()
    let prepared
    for (let attempt = 0; ; attempt++) {
      const actual = await available(() => store.getAsync(KEY, { skipCache: true }), 'The guide feedback could not be read')
      const data = structuredClone(readData(actual))
      const known = data.operations.find(operation => operation.id === cmd.operationId)
      if (known) {
        if (!same(known.actorEmail, ctx.email) || known.fingerprint !== fingerprint) fail('FEEDBACK_OPERATION_CONFLICT', 'Operation ID is already used')
        const item = data.items.find(entry => entry.id === known.feedbackId)
        return item ? publicItem(item) : { id: known.feedbackId }
      }
      if (cmd.type === 'create' && prepared === undefined) prepared = await prepareCreate(ctx, cmd)
      const at = stamp()
      const result = await apply(ctx, data, cmd, prepared, at)
      data.operations = [...data.operations, { id: cmd.operationId, actorEmail: ctx.email, fingerprint, at, feedbackId: result.id }].slice(-OPERATION_LIMIT)
      if (await write(store, actual, data, at, ctx.email)) return publicItem(data.items.find(item => item.id === result.id) || result)
      if (attempt >= RETRIES - 1) fail('FEEDBACK_CONFLICT', 'The feedback changed while saving')
    }
  }

  /**
   * Brings reports in review in line with their review request (approved, still open, or gone). Returns true when something changed.
   * Only a request list that was read and lacks the request counts as a deleted request. A review team that is not
   * registered (the platform folder may be briefly missing) or cannot be read leaves the report as it is.
   */
  async function reconcileAll(ctx, data, at) {
    // The teams' request lists are read in parallel; each list is read once per snapshot.
    const updates = await Promise.all(data.items.map(async item => {
      if (item.status !== 'in-review' || !KINDS.includes(item.library) || typeof item.reviewTeamCode !== 'string' || !ctx.registered.includes(item.reviewTeamCode)) return null
      let requests
      try {
        requests = await reviewRequests(ctx, item.library, item.reviewTeamCode)
      } catch (error) {
        if (unavailable(error)) return null
        throw error
      }
      return Array.isArray(requests) ? reconcile(item, findRequest(requests, item.reviewRequestId), at) : null
    }))
    let changed = false
    updates.forEach((next, index) => { if (next) { data.items[index] = next; changed = true } })
    return changed
  }

  async function snapshot(actor) {
    const ctx = await context(actor, { memoize: true })
    const store = await getStore()
    let data
    for (let attempt = 0; ; attempt++) {
      const actual = await available(() => store.getAsync(KEY, { skipCache: true }), 'The guide feedback could not be read')
      data = structuredClone(readData(actual))
      const at = stamp()
      // A snapshot that keeps losing the race still shows the reconciled view; the next one saves it.
      if (!(await reconcileAll(ctx, data, at)) || await write(store, actual, data, at, ctx.email) || attempt >= RETRIES - 1) break
    }
    const handled = await Promise.all(data.items.map(async item => {
      if (!OPEN.includes(item.status) || !KINDS.includes(item.library)) return null
      // A report whose team cannot be read is left out; the other reports and `mine` still show.
      try {
        const facts = await handling(ctx, item)
        return canHandle(ctx, facts) ? { ...publicItem(item), notify: notifies(ctx, facts) } : null
      } catch (error) {
        if (!unavailable(error)) throw error
        return null
      }
    }))
    const toHandle = handled.filter(Boolean)
    const closedSince = now() - MINE_CLOSED_DAYS * DAY
    const mine = data.items.filter(item => same(item.reporterEmail, ctx.email) && (OPEN.includes(item.status) || Date.parse(item.resolvedAt) >= closedSince))
    return { toHandle, mine: mine.map(publicItem) }
  }

  return { snapshot, command }
}

module.exports = { createGuideFeedbackService, KEY }
