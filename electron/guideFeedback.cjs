// Guide feedback: anyone who can read a guide can report a wrong or unclear step (or a quoted sentence in a
// Word guide) or suggest new text. One key in the shared store, so no one writes in another team's folder.
// Everything is decided here in the main process; the renderer only sends commands.
const crypto = require('node:crypto')
const { LIBRARIES, KINDS } = require('./libraryKeys.cjs')
const { guideAccessIds } = require('./guideGrants.cjs')

const KEY = 'guide-feedback'
const SHARED_OWNER = '_shared'
const TYPES = ['wrong', 'unclear', 'suggestion']
const OPEN = ['open', 'in-review']
const TEXT_LIMIT = 2000
const OPEN_PER_PERSON = 5
const OPERATION_LIMIT = 500
const RETRIES = 3
const DAY = 24 * 60 * 60 * 1000
const MINE_CLOSED_DAYS = 30
const FIELDS = { create: ['library', 'ownerTeamCode', 'guideId', 'stepId', 'quote', 'feedbackType', 'comment', 'proposedText'] }
const ITEM_FIELDS = ['id', 'library', 'ownerTeamCode', 'sharedWithTeamCodes', 'guideId', 'guideTitle', 'guideVersion', 'stepId', 'stepNumber', 'stepText', 'quote', 'type', 'comment', 'proposedText', 'reporterEmail', 'reporterName', 'reporterTeamCode', 'createdAt', 'status', 'reviewRequestId', 'reviewTeamCode', 'resolvedBy', 'resolvedAt', 'rejectReason']
// Line breaks and tabs are allowed in free text; other control and direction characters are not.
const UNSAFE_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

// The code is repeated in the message: only the message survives the trip to the renderer.
function fail(code, message = code) { const error = new Error(message === code ? code : `${code}: ${message}`); error.code = code; throw error }
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))
const list = value => Array.isArray(value) ? value : []
const normalize = value => String(value || '').trim().toLowerCase()
const same = (a, b) => normalize(a) === normalize(b)
function text(value, label) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || UNSAFE_TEXT.test(value)) fail('FEEDBACK_INVALID', `Invalid ${label}`)
  const result = value.trim()
  if (result.length > TEXT_LIMIT) fail('FEEDBACK_INVALID', `The ${label} is too long`)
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
  }
  return command
}

function readData(value) {
  if (value === undefined) return { items: [], operations: [] }
  if (!plain(value) || !Array.isArray(value.items) || !Array.isArray(value.operations) || value.items.some(item => !plain(item) || typeof item.id !== 'string')) {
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

function createGuideFeedbackService({ getStore, readTeamKey, readSharedKey, listTeams, now = Date.now, makeId = crypto.randomUUID, onChanged } = {}) {
  if ([getStore, readTeamKey, readSharedKey, listTeams].some(dependency => typeof dependency !== 'function')) throw new TypeError('Invalid guide feedback service dependencies')

  async function context(actor) {
    if (!plain(actor) || typeof actor.email !== 'string' || !actor.email.trim() || !plain(actor.home) || typeof actor.home.folderName !== 'string' || !actor.home.folderName || !Array.isArray(actor.teams)) {
      fail('AUTH_REQUIRED', 'An authenticated employee is required')
    }
    const registered = list(await listTeams()).map(team => team?.folderName).filter(code => typeof code === 'string')
    // The creator can open every hub; everyone else reads the hubs the auth actor lists.
    const teamCodes = actor.homeRole === 'creator' ? registered : actor.teams.map(team => team?.folderName).filter(code => registered.includes(code))
    return { email: normalize(actor.email), homeTeamCode: actor.home.folderName, teamCodes, registered }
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
      const guide = list(await readSharedKey(keys.shared)).find(item => item?.id === cmd.guideId)
      if (!guide) fail('FEEDBACK_NOT_FOUND', 'The guide does not exist')
      const sharedWithTeamCodes = [...new Set(list(guide.sharedWithTeamCodes).filter(code => typeof code === 'string'))]
      if (!sharedWithTeamCodes.some(code => ctx.teamCodes.includes(code))) fail('FEEDBACK_FORBIDDEN', 'You cannot read this guide')
      return { guide, sharedWithTeamCodes }
    }
    if (!ctx.registered.includes(cmd.ownerTeamCode)) fail('FEEDBACK_INVALID', 'Unknown team')
    const readable = ctx.teamCodes.includes(cmd.ownerTeamCode) || guideAccessIds(await readTeamKey(cmd.ownerTeamCode, keys.requests), ctx.email, ctx.homeTeamCode, now()).has(cmd.guideId)
    if (!readable) fail('FEEDBACK_FORBIDDEN', 'You cannot read this guide')
    const guide = list(await readTeamKey(cmd.ownerTeamCode, keys.items)).find(item => item?.id === cmd.guideId)
    if (!guide) fail('FEEDBACK_NOT_FOUND', 'The guide does not exist')
    return { guide }
  }

  async function reporterName(ctx) {
    const users = await readTeamKey(ctx.homeTeamCode, 'users')
    const user = plain(users) ? Object.entries(users).find(([key, value]) => same(value?.email || key, ctx.email))?.[1] : null
    return typeof user?.fullName === 'string' && user.fullName.trim() ? user.fullName.trim() : ctx.email
  }

  /** Reads what a command needs from outside the feedback key (guides, users). Runs once per command. */
  async function prepare(ctx, cmd) {
    if (cmd.type === 'create') {
      const { guide, sharedWithTeamCodes } = await readableGuide(ctx, cmd)
      return {
        library: cmd.library, ownerTeamCode: cmd.ownerTeamCode, ...(sharedWithTeamCodes ? { sharedWithTeamCodes } : {}),
        guideId: cmd.guideId, guideTitle: typeof guide.title === 'string' ? guide.title : '', ...(typeof guide.version === 'string' ? { guideVersion: guide.version } : {}),
        ...locate(guide, cmd), type: cmd.feedbackType, comment: cmd.comment, ...(cmd.proposedText ? { proposedText: cmd.proposedText } : {}),
        reporterEmail: ctx.email, reporterName: await reporterName(ctx), reporterTeamCode: ctx.homeTeamCode,
      }
    }
    return null
  }

  /** Applies one command to `data` (mutated); returns the stored item. */
  function apply(ctx, data, cmd, prepared, at) {
    switch (cmd.type) {
      case 'create': {
        const openOwn = data.items.filter(item => item.library === cmd.library && item.ownerTeamCode === cmd.ownerTeamCode && item.guideId === cmd.guideId && same(item.reporterEmail, ctx.email) && OPEN.includes(item.status))
        if (openOwn.length >= OPEN_PER_PERSON) fail('FEEDBACK_LIMIT', 'You already have 5 open reports on this guide')
        const item = { id: newId(), ...prepared, createdAt: at, status: 'open' }
        data.items.push(item)
        return item
      }
      default:
        return fail('FEEDBACK_INVALID', 'Invalid command')
    }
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
      const actual = await store.getAsync(KEY, { skipCache: true })
      const data = structuredClone(readData(actual))
      const known = data.operations.find(operation => operation.id === cmd.operationId)
      if (known) {
        if (!same(known.actorEmail, ctx.email) || known.fingerprint !== fingerprint) fail('FEEDBACK_OPERATION_CONFLICT', 'Operation ID is already used')
        const item = data.items.find(entry => entry.id === known.feedbackId)
        return item ? publicItem(item) : { id: known.feedbackId }
      }
      if (prepared === undefined) prepared = await prepare(ctx, cmd)
      const at = stamp()
      const result = apply(ctx, data, cmd, prepared, at)
      data.operations = [...data.operations, { id: cmd.operationId, actorEmail: ctx.email, fingerprint, at, feedbackId: result.id }].slice(-OPERATION_LIMIT)
      try {
        await store.updateAsync(KEY, { op: 'compareAndSet', expected: actual, value: data })
      } catch (error) {
        if (error.code === 'KV_CONFLICT') {
          if (attempt < RETRIES - 1) continue
          fail('FEEDBACK_CONFLICT', 'The feedback changed while saving')
        }
        throw error
      }
      if (onChanged) { try { await onChanged([KEY]) } catch {} }
      return publicItem(result)
    }
  }

  async function snapshot(actor) {
    const ctx = await context(actor)
    const data = readData(await (await getStore()).getAsync(KEY, { skipCache: true }))
    const closedSince = now() - MINE_CLOSED_DAYS * DAY
    const mine = data.items.filter(item => same(item.reporterEmail, ctx.email) && (OPEN.includes(item.status) || Date.parse(item.resolvedAt) >= closedSince))
    return { toHandle: [], mine: mine.map(publicItem) }
  }

  return { snapshot, command }
}

module.exports = { createGuideFeedbackService, KEY }
