const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createStore } = require('./store.cjs')
const { createGuideFeedbackService, KEY } = require('./guideFeedback.cjs')

const NOW = Date.parse('2026-12-07T10:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const member = (email, folderName, teams = [folderName]) => ({ email, userId: `user_${email}`, home: { folderName }, homeRole: 'user', teams: teams.map(code => ({ folderName: code })) })
const colleague = member('colleague@example.test', 'B')
const other = member('other@example.test', 'B')
const reader = member('reader@example.test', 'A')
const stranger = member('stranger@example.test', 'A')
const responsible = member('owner@example.test', 'B')
const guideAdmin = member('admin@example.test', 'B')
const manager = member('manager@example.test', 'B')
const legacyManager = member('legacy@example.test', 'B')
const flaggedUser = member('flagged@example.test', 'B')
const hubManager = member('hubboss@example.test', 'A', ['A', 'B'])
const managerA = member('amanager@example.test', 'A')
const adminA = member('aadmin@example.test', 'A')
const creator = { ...member('creator@example.test', 'A'), homeRole: 'creator' }
const code = expected => error => error.code === expected
let sequence = 0
const report = (fields = {}) => ({ operationId: `op-${++sequence}`, type: 'create', library: 'guides', ownerTeamCode: 'B', guideId: 'g1', stepId: 't1', feedbackType: 'wrong', comment: 'The number is wrong', ...fields })
const act = (type, fields) => ({ operationId: `op-${++sequence}`, type, ...fields })
const fix = (feedbackId, reviewRequestId = 'rr1', reviewTeamCode = 'B') => act('start-fix', { feedbackId, reviewRequestId, reviewTeamCode })
const request = (id, guideId, fields = {}) => ({ id, guideId, guideTitle: 'Synthetic packing guide', action: 'update', status: 'pending', submittedBy: 'owner@example.test', submittedAt: 1, updatedAt: 1, ...fields })

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sch-guide-feedback-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const stores = { _shared: createStore(path.join(root, '_shared')), A: createStore(path.join(root, 'A')), B: createStore(path.join(root, 'B')) }
  stores.A.set('users', {
    'reader@example.test': { email: 'reader@example.test', fullName: 'Synthetic Reader' },
    'stranger@example.test': { email: 'stranger@example.test', fullName: 'Synthetic Stranger' },
    'amanager@example.test': { email: 'amanager@example.test', fullName: 'Synthetic A Manager', role: 'manager' },
    'aadmin@example.test': { email: 'aadmin@example.test', fullName: 'Synthetic A Admin' },
  })
  stores.B.set('users', {
    'colleague@example.test': { email: 'colleague@example.test', fullName: 'Synthetic Colleague' },
    'owner@example.test': { email: 'owner@example.test', fullName: 'Synthetic Owner' },
    'admin@example.test': { email: 'admin@example.test', fullName: 'Synthetic Guide Admin' },
    'manager@example.test': { email: 'manager@example.test', fullName: 'Synthetic Manager', role: 'manager' },
    'legacy@example.test': { email: 'legacy@example.test', fullName: 'Synthetic Legacy Manager', isManager: true },
    'flagged@example.test': { email: 'flagged@example.test', fullName: 'Synthetic Flagged User', role: 'user', isManager: true },
  })
  stores.A.set('guide-admin-emails', ['reader@example.test', 'aadmin@example.test'])
  stores.B.set('guide-admin-emails', ['ADMIN@example.test'])
  stores.B.set('guide-review-requests', [request('rr1', 'g1'), request('rr-other', 'other'), request('rr-k1', 'k1')])
  stores.B.set('knowledge-review-requests', [request('kr1', 'k1')])
  stores.B.set('guides', [{
    id: 'g1', title: 'Synthetic packing guide', version: '1.03', responsibleEmail: 'owner@example.test', schemaVersion: 2,
    sections: [
      { id: 's1', heading: 'Start', steps: [{ id: 't1', text: 'Open the packing app', imageIds: [] }] },
      { id: 's2', heading: 'Pack', steps: [{ id: 't2', text: 'Scan the box', imageIds: [] }, { id: 't3', text: 'Print the label for 3 boxes', imageIds: [] }] },
    ],
  }])
  stores.B.set('guide-access-requests', [{ id: 'r1', guideId: 'g1', requestingUserEmail: 'reader@example.test', requestingTeamCode: 'A', status: 'approved', requestedAt: '2026-12-01T00:00:00Z' }])
  stores.B.set('knowledge-articles', [{ id: 'k1', title: 'Synthetic Word article', version: '2.00', preserveWordLayout: true, sections: [] }])
  stores._shared.set('shared-guides', [{
    id: 'sg1', title: 'Synthetic shared guide', version: '1.00', sharedWithTeamCodes: ['B', 'C'],
    sections: [{ id: 's1', heading: 'Shared', steps: [{ id: 't1', text: 'Shared step', imageIds: [] }] }],
  }])
  let ids = 0
  const changes = []
  const hooks = { failRead: null, beforeUpdate: null, listTeams: null, failGet: false, knownEmails: null, directoryReads: [], teamReads: [], clock: NOW }
  const readFailure = () => Object.assign(new Error('EIO: synthetic read failure'), { code: 'EIO' })
  const failing = folderName => { if (hooks.failRead === folderName) throw readFailure() }
  const service = createGuideFeedbackService({
    getStore: () => ({
      getAsync: async (key, options) => { if (hooks.failGet) throw readFailure(); return stores._shared.getAsync(key, options) },
      updateAsync: async (key, operation) => {
        if (hooks.beforeUpdate) await hooks.beforeUpdate(key, operation)
        return stores._shared.updateAsync(key, operation)
      },
    }),
    readTeamKey: async (folderName, key) => { hooks.teamReads.push(`${folderName}:${key}`); failing(folderName); return stores[folderName].getAsync(key, { skipCache: true }) },
    readSharedKey: async key => { failing('_shared'); return stores._shared.getAsync(key, { skipCache: true }) },
    listTeams: () => hooks.listTeams ? hooks.listTeams() : [{ teamId: 'a', folderName: 'A' }, { teamId: 'b', folderName: 'B' }],
    // No registry directory unless a test sets one, so the sweep of unknown people stays off.
    listKnownEmails: async options => {
      hooks.directoryReads.push(options?.fresh === true ? 'fresh' : 'cached')
      if (!hooks.knownEmails) throw readFailure()
      return hooks.knownEmails(options)
    },
    now: () => hooks.clock, makeId: () => `fb-${++ids}`, onChanged: keys => { changes.push(keys) },
    // Most tests change team data between snapshots; the shared team read memo has its own test.
    teamReadMemoMs: 0, ...options,
  })
  const stored = () => stores._shared.get(KEY, { skipCache: true })
  const editGuide = change => { const guides = stores.B.get('guides'); change(guides[0]); stores.B.set('guides', guides) }
  return { stores, service, changes, stored, hooks, editGuide, made: () => ids }
}

test('a colleague in the owning team can report a step; identity, title, version and step text come from the guide', async t => {
  const f = fixture(t)
  const result = await f.service.command(colleague, report({
    stepId: 't3', comment: '  It is 4 boxes  ',
    reporterEmail: 'boss@example.test', reporterName: 'Boss', guideTitle: 'Forged title', stepText: 'Forged step', status: 'fixed',
  }))
  const expected = {
    id: 'fb-1', library: 'guides', ownerTeamCode: 'B', guideId: 'g1', guideTitle: 'Synthetic packing guide', guideVersion: '1.03',
    stepId: 't3', stepNumber: '2.2', stepText: 'Print the label for 3 boxes', type: 'wrong', comment: 'It is 4 boxes',
    reporterEmail: 'colleague@example.test', reporterName: 'Synthetic Colleague', reporterTeamCode: 'B',
    createdAt: new Date(NOW).toISOString(), status: 'open',
  }
  assert.deepEqual(result, expected)
  assert.deepEqual(f.stored().items, [expected])
  assert.equal(f.stored().operations.length, 1)
  assert.equal(f.stored().operations[0].feedbackId, 'fb-1')
  assert.deepEqual(f.changes, [[KEY]])
})

test('a reader with an approved grant can report; a reader without access gets FEEDBACK_FORBIDDEN', async t => {
  const f = fixture(t)
  const result = await f.service.command(reader, report())
  assert.equal(result.reporterEmail, 'reader@example.test')
  assert.equal(result.reporterName, 'Synthetic Reader')
  assert.equal(result.reporterTeamCode, 'A')
  assert.equal(result.stepNumber, '1.1')
  await assert.rejects(f.service.command(stranger, report()), code('FEEDBACK_FORBIDDEN'))
  // Claiming the guide belongs to one's own team does not help: it is looked up where it lives.
  await assert.rejects(f.service.command(stranger, report({ ownerTeamCode: 'A' })), code('FEEDBACK_NOT_FOUND'))
  await assert.rejects(f.service.command(stranger, report({ ownerTeamCode: 'Z' })), code('FEEDBACK_INVALID'))
  f.stores.B.set('guide-access-requests', [{ id: 'r1', guideId: 'g1', requestingUserEmail: 'reader@example.test', requestingTeamCode: 'A', status: 'approved', requestedAt: '2026-12-01T00:00:00Z', expiresAt: '2026-12-06T00:00:00Z' }])
  await assert.rejects(f.service.command(reader, report()), code('FEEDBACK_FORBIDDEN'))
  assert.equal(f.stored().items.length, 1)
  // The creator can open every hub, so every team's guides are readable.
  assert.equal((await f.service.command({ ...stranger, homeRole: 'creator' }, report())).reporterTeamCode, 'A')
})

test('a shared guide can be reported by a member of a participating team', async t => {
  const f = fixture(t)
  const result = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1', feedbackType: 'unclear' }))
  assert.equal(result.ownerTeamCode, '_shared')
  assert.deepEqual(result.sharedWithTeamCodes, ['B', 'C'])
  assert.equal(result.guideTitle, 'Synthetic shared guide')
  assert.equal(result.stepText, 'Shared step')
  assert.equal(result.type, 'unclear')
  await assert.rejects(f.service.command(reader, report({ ownerTeamCode: '_shared', guideId: 'sg1' })), code('FEEDBACK_FORBIDDEN'))
  // A shared guide id cannot be probed: a missing id gives the same error as one the actor cannot read.
  await assert.rejects(f.service.command(reader, report({ ownerTeamCode: '_shared', guideId: 'missing' })), code('FEEDBACK_FORBIDDEN'))
  await assert.rejects(f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'missing' })), code('FEEDBACK_FORBIDDEN'))
})

test('claiming _shared for a team guide does not find it', async t => {
  const f = fixture(t)
  await assert.rejects(f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'g1' })), code('FEEDBACK_FORBIDDEN'))
  assert.equal(f.stored(), undefined)
})

test('the stored guide title is capped at 300 characters', async t => {
  const f = fixture(t)
  f.editGuide(guide => { guide.title = 'T'.repeat(400) })
  assert.equal((await f.service.command(colleague, report())).guideTitle, 'T'.repeat(300))
})

test('a failing team read hides only that team\'s reports; the feedback key, the team list and the home users must be readable', async t => {
  const f = fixture(t)
  f.stores.A.set('guides', [{ id: 'ga1', title: 'Synthetic A guide', version: '1.00', schemaVersion: 2, sections: [{ id: 's1', heading: 'Start', steps: [{ id: 't1', text: 'A step', imageIds: [] }] }] }])
  const onB = await f.service.command(reader, report())
  await f.service.command(manager, fix(onB.id))
  const onA = await f.service.command(reader, report({ ownerTeamCode: 'A', guideId: 'ga1' }))
  const writes = []
  f.hooks.beforeUpdate = key => { writes.push(key) }
  f.hooks.failRead = 'B'
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_UNAVAILABLE'))
  // The home team's users identify the actor, so a manager in B gets nothing.
  await assert.rejects(f.service.snapshot(manager), code('FEEDBACK_UNAVAILABLE'))
  // The report on B's guide is left out and stays in review; everything else still shows.
  assert.deepEqual((await f.service.snapshot(creator)).toHandle.map(entry => entry.id), [onA.id])
  assert.deepEqual((await f.service.snapshot(reader)).mine.map(entry => [entry.id, entry.status]), [[onB.id, 'in-review'], [onA.id, 'open']])
  assert.deepEqual(writes, [])
  f.hooks.failRead = '_shared'
  await assert.rejects(f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' })), code('FEEDBACK_UNAVAILABLE'))
  f.hooks.failRead = null
  f.hooks.failGet = true
  await assert.rejects(f.service.snapshot(reader), code('FEEDBACK_UNAVAILABLE'))
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_UNAVAILABLE'))
  f.hooks.failGet = false
  f.hooks.listTeams = () => { throw Object.assign(new Error('EIO: synthetic list failure'), { code: 'EIO' }) }
  await assert.rejects(f.service.snapshot(reader), code('FEEDBACK_UNAVAILABLE'))
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_UNAVAILABLE'))
  assert.equal(f.stored().items.length, 2)
})

test('reconciliation leaves a report in review when its review team is not registered; a read list without the request reopens it', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  await f.service.command(manager, fix(item.id))
  const link = () => { const { status, reviewRequestId, reviewTeamCode } = f.stored().items[0]; return { status, reviewRequestId, reviewTeamCode } }
  const writes = []
  f.hooks.beforeUpdate = key => { writes.push(key) }
  // A briefly missing platform folder lists no teams at all (registry.listTeams gives {} on ENOENT).
  f.hooks.listTeams = () => ({})
  await f.service.snapshot(reader)
  f.hooks.listTeams = () => [{ teamId: 'a', folderName: 'A' }]
  await f.service.snapshot(reader)
  assert.deepEqual(link(), { status: 'in-review', reviewRequestId: 'rr1', reviewTeamCode: 'B' })
  assert.deepEqual(writes, [])
  f.hooks.listTeams = null
  f.stores.B.set('guide-review-requests', [request('rr-other', 'other')])
  await f.service.snapshot(reader)
  assert.deepEqual(link(), { status: 'open', reviewRequestId: undefined, reviewTeamCode: undefined })
  assert.deepEqual(writes, [KEY])
})

test('the creator can handle every report but is notified only as a real Guide Admin or manager', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  f.editGuide(guide => { delete guide.responsibleEmail })
  assert.deepEqual((await f.service.snapshot(creator)).toHandle, [{ ...item, notify: false }])
  assert.deepEqual((await f.service.snapshot({ ...creator, teams: [{ folderName: 'A' }, { folderName: 'B' }] })).toHandle, [{ ...item, notify: true }])
  f.stores.B.set('guide-admin-emails', ['admin@example.test', 'creator@example.test'])
  assert.deepEqual((await f.service.snapshot(creator)).toHandle, [{ ...item, notify: true }])
})

test('start-fix only links a review request in a team that handles the report, also for the actor\'s home team', async t => {
  const f = fixture(t)
  f.stores.A.set('guide-review-requests', [request('rrA', 'g1'), request('rrA-shared', 'sg1')])
  const item = await f.service.command(reader, report())
  await assert.rejects(f.service.command(manager, fix(item.id, 'rrA', 'A')), code('FEEDBACK_INVALID'))
  // The creator's home team is A, but A does not handle B's guide.
  await assert.rejects(f.service.command(creator, fix(item.id, 'rrA', 'A')), code('FEEDBACK_INVALID'))
  assert.equal(f.stored().items[0].status, 'open')
  assert.equal((await f.service.command(creator, fix(item.id, 'rr1', 'B'))).reviewTeamCode, 'B')
  const shared = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' }))
  await assert.rejects(f.service.command(guideAdmin, fix(shared.id, 'rrA-shared', 'A')), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(creator, fix(shared.id, 'rrA-shared', 'A')), code('FEEDBACK_INVALID'))
  const guides = f.stores._shared.get('shared-guides')
  guides[0].sharedWithTeamCodes = ['B', 'C', 'A']
  f.stores._shared.set('shared-guides', guides)
  assert.equal((await f.service.command(guideAdmin, fix(shared.id, 'rrA-shared', 'A'))).reviewTeamCode, 'A')
})

test('reconciliation copies reviewedBy into resolvedBy only when it looks like an e-mail', async t => {
  const f = fixture(t)
  const reviewers = ['Reviewer@example.test', `${'r'.repeat(240)}@example.test`, 'not-an-email', `${'x'.repeat(320)}@example.test`, 'bad\u0007@example.test', 42]
  f.stores.B.set('guide-review-requests', reviewers.map((_, index) => request(`rr-${index}`, 'g1')))
  const ids = []
  for (let index = 0; index < reviewers.length; index++) {
    ids.push((await f.service.command(index < 5 ? reader : colleague, report())).id)
    await f.service.command(manager, fix(ids[index], `rr-${index}`))
  }
  f.stores.B.set('guide-review-requests', reviewers.map((reviewedBy, index) => request(`rr-${index}`, 'g1', { status: 'approved', reviewedBy })))
  await f.service.snapshot(reader)
  const byId = Object.fromEntries(f.stored().items.map(item => [item.id, item]))
  assert.deepEqual(ids.map(id => [byId[id].status, byId[id].resolvedBy]), [
    ['fixed', 'reviewer@example.test'], ['fixed', `${'r'.repeat(240)}@example.test`],
    ['fixed', undefined], ['fixed', undefined], ['fixed', undefined], ['fixed', undefined],
  ])
})

test('reconciliation to fixed takes resolvedAt from a valid reviewedAt, otherwise now', async t => {
  const f = fixture(t)
  const approvedAt = Date.parse('2026-12-05T09:30:00Z')
  const reviewedAts = [approvedAt, '2026-12-04T08:00:00.000Z', 'not a date', -5, undefined, Number.NaN]
  f.stores.B.set('guide-review-requests', reviewedAts.map((_, index) => request(`rr-${index}`, 'g1')))
  const ids = []
  for (let index = 0; index < reviewedAts.length; index++) {
    ids.push((await f.service.command(index < 5 ? reader : colleague, report())).id)
    await f.service.command(manager, fix(ids[index], `rr-${index}`))
  }
  f.stores.B.set('guide-review-requests', reviewedAts.map((reviewedAt, index) => request(`rr-${index}`, 'g1', { status: 'approved', reviewedBy: 'manager@example.test', reviewedAt })))
  await f.service.snapshot(reader)
  const byId = Object.fromEntries(f.stored().items.map(item => [item.id, item]))
  const now = new Date(NOW).toISOString()
  assert.deepEqual(ids.map(id => byId[id].resolvedAt), ['2026-12-05T09:30:00.000Z', '2026-12-04T08:00:00.000Z', now, now, now, now])
})

test('invalid operation rows give FEEDBACK_UNAVAILABLE', async t => {
  const f = fixture(t)
  for (const operations of [[null], [{ id: 5 }], ['op-1'], [[]]]) {
    f.stores._shared.set(KEY, { items: [], operations })
    await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_UNAVAILABLE'))
    await assert.rejects(f.service.snapshot(colleague), code('FEEDBACK_UNAVAILABLE'))
  }
  // A stored report with an unknown library cannot be handled, and is left out of toHandle.
  f.stores._shared.set(KEY, { items: [{ id: 'bad', library: 'files', ownerTeamCode: 'B', guideId: 'g1', status: 'in-review', reviewRequestId: 'rr1', reviewTeamCode: 'B' }], operations: [] })
  await assert.rejects(f.service.command(manager, act('mark-fixed', { feedbackId: 'bad' })), code('FEEDBACK_UNAVAILABLE'))
  assert.deepEqual((await f.service.snapshot(manager)).toHandle, [])
})

test('a Word guide report needs a quote and no step', async t => {
  const f = fixture(t)
  const word = fields => report({ library: 'knowledge', guideId: 'k1', stepId: undefined, quote: '  The deadline is Friday  ', ...fields })
  const result = await f.service.command(colleague, word())
  assert.equal(result.quote, 'The deadline is Friday')
  assert.equal(result.library, 'knowledge')
  assert.equal(result.guideVersion, '2.00')
  for (const key of ['stepId', 'stepNumber', 'stepText']) assert.equal(Object.hasOwn(result, key), false)
  await assert.rejects(f.service.command(colleague, word({ stepId: 't1' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, word({ quote: '   ' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, word({ quote: 'x'.repeat(2001) })), code('FEEDBACK_INVALID'))
  // And the other way round: a guide with steps needs an existing step and takes no quote.
  await assert.rejects(f.service.command(colleague, report({ quote: 'A sentence' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ stepId: undefined })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ stepId: 'gone' })), code('FEEDBACK_INVALID'))
  assert.equal(f.stored().items.length, 1)
})

test('limits: comment/proposedText 2000, one of them required, proposedText only for suggestion, at most 5 open per person per guide', async t => {
  const f = fixture(t)
  await assert.rejects(f.service.command(colleague, report({ comment: 'x'.repeat(2001) })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ feedbackType: 'suggestion', proposedText: 'x'.repeat(2001) })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ comment: '  ' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ proposedText: 'New text' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ feedbackType: 'typo' })), code('FEEDBACK_INVALID'))
  await assert.rejects(f.service.command(colleague, report({ library: 'files' })), code('FEEDBACK_INVALID'))
  assert.equal(f.stored(), undefined)

  assert.equal((await f.service.command(colleague, report({ comment: 'x'.repeat(2000) }))).comment.length, 2000)
  const suggestion = await f.service.command(colleague, report({ feedbackType: 'suggestion', comment: undefined, proposedText: 'Open the new packing app' }))
  assert.equal(suggestion.comment, '')
  assert.equal(suggestion.proposedText, 'Open the new packing app')
  for (let index = 0; index < 3; index++) await f.service.command(colleague, report({ stepId: 't2' }))
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_LIMIT'))
  assert.equal((await f.service.command(reader, report())).reporterEmail, 'reader@example.test')
  assert.equal((await f.service.command(colleague, report({ library: 'knowledge', guideId: 'k1', stepId: undefined, quote: 'A sentence' }))).guideId, 'k1')
})

test('the same operationId twice returns the same item and stores one row', async t => {
  const f = fixture(t)
  const input = report()
  const first = await f.service.command(colleague, input)
  const second = await f.service.command(colleague, structuredClone(input))
  assert.deepEqual(second, first)
  assert.equal(f.stored().items.length, 1)
  assert.equal(f.stored().operations.length, 1)
  assert.equal(f.made(), 1)
  assert.equal(f.changes.length, 1)
})

test('a reused operationId with other content gives FEEDBACK_OPERATION_CONFLICT', async t => {
  const f = fixture(t)
  const input = report()
  await f.service.command(colleague, input)
  await assert.rejects(f.service.command(colleague, { ...input, comment: 'Something else' }), code('FEEDBACK_OPERATION_CONFLICT'))
  await assert.rejects(f.service.command(reader, input), code('FEEDBACK_OPERATION_CONFLICT'))
  assert.equal(f.stored().items.length, 1)
})

test('snapshot.mine lists only my own items', async t => {
  const f = fixture(t)
  const mine = await f.service.command(colleague, report())
  await f.service.command(reader, report())
  assert.deepEqual(await f.service.snapshot(colleague), { toHandle: [], mine: [mine] })
  assert.deepEqual((await f.service.snapshot(reader)).mine.map(item => item.reporterEmail), ['reader@example.test'])
  assert.deepEqual(await f.service.snapshot(other), { toHandle: [], mine: [] })
})

test('snapshot.mine keeps a closed item for 30 days after the decision', async t => {
  const f = fixture(t)
  const closed = (id, days) => ({ ...structuredClone(f.stored().items[0]), id, status: 'fixed', resolvedBy: 'owner@example.test', resolvedAt: new Date(NOW - days * DAY).toISOString() })
  await f.service.command(colleague, report())
  f.stores._shared.set(KEY, { ...f.stored(), items: [...f.stored().items, closed('recent', 29), closed('old', 31)] })
  assert.deepEqual((await f.service.snapshot(colleague)).mine.map(item => item.id), ['fb-1', 'recent'])
})

test('closed items do not count toward the 5 open reports per person', async t => {
  const f = fixture(t)
  const items = []
  for (let index = 0; index < 5; index++) items.push(await f.service.command(colleague, report()))
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_LIMIT'))
  await f.service.command(manager, act('reject', { feedbackId: items[0].id, reason: 'Not a mistake' }))
  await f.service.command(manager, act('mark-fixed', { feedbackId: items[1].id }))
  await f.service.command(colleague, report())
  await f.service.command(colleague, report())
  await assert.rejects(f.service.command(colleague, report()), code('FEEDBACK_LIMIT'))
})

test('a plain colleague cannot reject, start-fix, mark-fixed or reopen', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  const fixing = await f.service.command(reader, report({ stepId: 't2' }))
  await f.service.command(manager, fix(fixing.id))
  const attempts = [
    act('reject', { feedbackId: item.id, reason: 'Not a mistake' }),
    fix(item.id),
    act('mark-fixed', { feedbackId: item.id }),
    act('mark-fixed', { feedbackId: fixing.id }),
    act('reopen', { feedbackId: fixing.id }),
  ]
  // A colleague, the reporter, a user with a stray isManager flag and the Guide Admin or manager of another team.
  for (const actor of [colleague, reader, flaggedUser, adminA, managerA]) {
    for (const input of attempts) await assert.rejects(f.service.command(actor, { ...input, operationId: `op-${++sequence}` }), code('FEEDBACK_FORBIDDEN'), `${actor.email} ${input.type}`)
    assert.deepEqual((await f.service.snapshot(actor)).toHandle, [], actor.email)
  }
  assert.deepEqual(f.stored().items.map(entry => entry.status), ['open', 'in-review'])
})

test('the responsible person, a Guide Admin and a manager can handle; only the responsible is notified when set', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  assert.deepEqual((await f.service.snapshot(responsible)).toHandle, [{ ...item, notify: true }])
  for (const actor of [guideAdmin, manager, legacyManager, hubManager, creator]) {
    assert.deepEqual((await f.service.snapshot(actor)).toHandle, [{ ...item, notify: false }], actor.email)
  }
  const second = await f.service.command(reader, report({ stepId: 't2' }))
  const third = await f.service.command(reader, report({ stepId: 't3' }))
  assert.equal((await f.service.command(responsible, fix(item.id))).status, 'in-review')
  assert.equal((await f.service.command(hubManager, act('reopen', { feedbackId: item.id }))).status, 'open')
  assert.equal((await f.service.command(legacyManager, fix(item.id))).status, 'in-review')
  assert.equal((await f.service.command(guideAdmin, act('reject', { feedbackId: second.id, reason: 'Already correct' }))).status, 'rejected')
  assert.equal((await f.service.command(creator, act('mark-fixed', { feedbackId: third.id }))).status, 'fixed')
  // A shared guide is handled by the Guide Admins and managers of the teams it is shared with.
  const shared = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' }))
  assert.deepEqual((await f.service.snapshot(guideAdmin)).toHandle.map(entry => [entry.id, entry.status, entry.notify]), [[item.id, 'in-review', false], [shared.id, 'open', true]])
  assert.deepEqual((await f.service.snapshot(managerA)).toHandle, [])
  assert.equal((await f.service.command(manager, act('reject', { feedbackId: shared.id, reason: 'Fine as it is' }))).status, 'rejected')
})

test('without a responsible person (or with one who left), Guide Admins and managers are notified', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  const notified = async actor => (await f.service.snapshot(actor)).toHandle.map(entry => [entry.id, entry.notify])
  f.editGuide(guide => { delete guide.responsibleEmail })
  for (const actor of [guideAdmin, manager, legacyManager, hubManager]) assert.deepEqual(await notified(actor), [[item.id, true]], actor.email)
  assert.deepEqual(await notified(responsible), [])
  f.editGuide(guide => { guide.responsibleEmail = 'Gone@example.test' })
  for (const actor of [guideAdmin, manager]) assert.deepEqual(await notified(actor), [[item.id, true]], actor.email)
  // The person still named as responsible but no longer a user in the owning team can neither see nor handle the report.
  const gone = member('gone@example.test', 'A')
  assert.deepEqual(await notified(gone), [])
  for (const input of [fix(item.id), act('reject', { feedbackId: item.id, reason: 'No' }), act('mark-fixed', { feedbackId: item.id })]) {
    await assert.rejects(f.service.command(gone, input), code('FEEDBACK_FORBIDDEN'), input.type)
  }
  // The responsible person moved to team A: no longer in B's users, so B's Guide Admins and managers take over.
  f.editGuide(guide => { guide.responsibleEmail = 'OWNER@example.test' })
  const users = f.stores.B.get('users')
  delete users['owner@example.test']
  f.stores.B.set('users', users)
  const moved = member('owner@example.test', 'A')
  assert.deepEqual(await notified(moved), [])
  await assert.rejects(f.service.command(moved, fix(item.id)), code('FEEDBACK_FORBIDDEN'))
  assert.deepEqual(await notified(guideAdmin), [[item.id, true]])
  users['owner@example.test'] = { email: 'owner@example.test', fullName: 'Synthetic Owner' }
  f.stores.B.set('users', users)
  assert.deepEqual(await notified(responsible), [[item.id, true]])
  assert.deepEqual(await notified(guideAdmin), [[item.id, false]])
  assert.equal(f.stored().items[0].status, 'open')
})

test('reject needs a 1-500 character reason and stores rejectReason, resolvedBy, resolvedAt', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  for (const reason of [undefined, '', '   ', 'x'.repeat(501), 42, 'Bad\u202ereason']) {
    await assert.rejects(f.service.command(guideAdmin, act('reject', { feedbackId: item.id, reason })), code('FEEDBACK_INVALID'), String(reason))
  }
  const result = await f.service.command(guideAdmin, act('reject', { feedbackId: item.id, reason: `  ${'x'.repeat(500)}  ` }))
  const expected = { ...item, status: 'rejected', rejectReason: 'x'.repeat(500), resolvedBy: 'admin@example.test', resolvedAt: new Date(NOW).toISOString() }
  assert.deepEqual(result, expected)
  assert.deepEqual(f.stored().items, [expected])
  assert.deepEqual((await f.service.snapshot(reader)).mine, [expected])
  assert.deepEqual((await f.service.snapshot(guideAdmin)).toHandle, [])
})

test('start-fix checks that the review request exists in reviewTeamCode for the same guide', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  for (const [reviewRequestId, reviewTeamCode] of [['missing', 'B'], ['rr-other', 'B'], ['rr1', 'A'], ['rr1', 'Z'], ['kr1', 'B']]) {
    await assert.rejects(f.service.command(manager, fix(item.id, reviewRequestId, reviewTeamCode)), code('FEEDBACK_INVALID'), `${reviewRequestId} ${reviewTeamCode}`)
  }
  await assert.rejects(f.service.command(manager, act('start-fix', { feedbackId: item.id, reviewRequestId: 'rr1' })), code('FEEDBACK_INVALID'))
  assert.deepEqual(await f.service.command(manager, fix(item.id)), { ...item, status: 'in-review', reviewRequestId: 'rr1', reviewTeamCode: 'B' })
  // A Knowledge Base article is fixed through the knowledge review requests, never the guide ones.
  const article = await f.service.command(colleague, report({ library: 'knowledge', guideId: 'k1', stepId: undefined, quote: 'A sentence' }))
  await assert.rejects(f.service.command(manager, fix(article.id, 'rr-k1')), code('FEEDBACK_INVALID'))
  assert.equal((await f.service.command(manager, fix(article.id, 'kr1'))).reviewRequestId, 'kr1')
})

test('states: open to in-review to fixed, open to fixed, and closed items cannot change', async t => {
  const f = fixture(t)
  const first = await f.service.command(reader, report())
  const second = await f.service.command(reader, report())
  const third = await f.service.command(reader, report())
  assert.equal((await f.service.command(manager, fix(first.id))).status, 'in-review')
  await assert.rejects(f.service.command(manager, fix(first.id)), code('FEEDBACK_STATE'))
  const fixed = await f.service.command(manager, act('mark-fixed', { feedbackId: first.id }))
  assert.deepEqual(fixed, { ...first, status: 'fixed', reviewRequestId: 'rr1', reviewTeamCode: 'B', resolvedBy: 'manager@example.test', resolvedAt: new Date(NOW).toISOString() })
  assert.equal((await f.service.command(manager, act('mark-fixed', { feedbackId: second.id }))).status, 'fixed')
  await assert.rejects(f.service.command(manager, act('reopen', { feedbackId: third.id })), code('FEEDBACK_STATE'))
  assert.equal((await f.service.command(manager, act('reject', { feedbackId: third.id, reason: 'No' }))).status, 'rejected')
  for (const id of [first.id, second.id, third.id]) {
    for (const input of [fix(id), act('reject', { feedbackId: id, reason: 'No' }), act('mark-fixed', { feedbackId: id }), act('reopen', { feedbackId: id })]) {
      await assert.rejects(f.service.command(manager, input), code('FEEDBACK_STATE'), `${id} ${input.type}`)
    }
  }
  await assert.rejects(f.service.command(manager, act('mark-fixed', { feedbackId: 'missing' })), code('FEEDBACK_NOT_FOUND'))
  assert.deepEqual(f.stored().items.map(item => item.status), ['fixed', 'fixed', 'rejected'])
})

test('the approver of the linked review request may mark it fixed, but not a Guide Admin who submitted it', async t => {
  const f = fixture(t)
  f.stores.A.set('guide-review-requests', [request('rrA', 'sg1', { submittedBy: 'aadmin@example.test' })])
  const linked = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' }))
  const other = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' }))
  const open = await f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'sg1' }))
  // The guide was shared with A when the fix started in A's review; A has since left the sharing.
  const share = teams => { const guides = f.stores._shared.get('shared-guides'); guides[0].sharedWithTeamCodes = teams; f.stores._shared.set('shared-guides', guides) }
  share(['B', 'C', 'A'])
  await f.service.command(creator, fix(linked.id, 'rrA', 'A'))
  await f.service.command(creator, fix(other.id, 'rrA', 'A'))
  share(['B', 'C'])
  for (const actor of [adminA, stranger]) await assert.rejects(f.service.command(actor, act('mark-fixed', { feedbackId: linked.id })), code('FEEDBACK_FORBIDDEN'), actor.email)
  await assert.rejects(f.service.command(reader, act('mark-fixed', { feedbackId: open.id })), code('FEEDBACK_FORBIDDEN'))
  await assert.rejects(f.service.command(reader, act('reopen', { feedbackId: linked.id })), code('FEEDBACK_FORBIDDEN'))
  assert.equal((await f.service.command(reader, act('mark-fixed', { feedbackId: linked.id }))).resolvedBy, 'reader@example.test')
  assert.equal((await f.service.command(managerA, act('mark-fixed', { feedbackId: other.id }))).resolvedBy, 'amanager@example.test')
})

test('snapshot reconciles in-review items with their review request using compareAndSet', async t => {
  const f = fixture(t)
  const cases = { approved: 'fixed', deleted: 'fixed', draft: 'in-review', changes: 'in-review', pending: 'in-review', gone: 'open', withdrawn: 'open' }
  f.stores.B.set('guide-review-requests', Object.keys(cases).map(name => request(`rr-${name}`, 'g1')))
  const ids = {}
  for (const name of Object.keys(cases)) {
    const actor = Object.keys(ids).length < 4 ? reader : colleague
    ids[name] = (await f.service.command(actor, report())).id
    await f.service.command(manager, fix(ids[name], `rr-${name}`))
  }
  f.stores.B.set('guide-review-requests', [
    request('rr-approved', 'g1', { status: 'approved', reviewedBy: 'Manager@example.test' }),
    request('rr-deleted', 'g1', { action: 'delete', status: 'approved' }),
    request('rr-draft', 'g1', { status: 'draft' }),
    request('rr-changes', 'g1', { status: 'changes_requested' }),
    request('rr-pending', 'g1'),
    request('rr-withdrawn', 'g1', { status: 'withdrawn' }),
  ])
  const writes = []
  f.hooks.beforeUpdate = (key, operation) => { writes.push([key, operation.op]) }
  f.changes.length = 0
  const snapshot = await f.service.snapshot(reader)
  assert.deepEqual(writes, [[KEY, 'compareAndSet']])
  assert.deepEqual(f.changes, [[KEY]])
  const byId = Object.fromEntries(f.stored().items.map(item => [item.id, item]))
  assert.deepEqual(Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, byId[id].status])), cases)
  assert.equal(byId[ids.approved].resolvedBy, 'manager@example.test')
  assert.equal(byId[ids.approved].resolvedAt, new Date(NOW).toISOString())
  assert.equal(Object.hasOwn(byId[ids.deleted], 'resolvedBy'), false)
  for (const name of ['gone', 'withdrawn']) {
    assert.equal(Object.hasOwn(byId[ids[name]], 'reviewRequestId'), false)
    assert.equal(Object.hasOwn(byId[ids[name]], 'reviewTeamCode'), false)
  }
  assert.deepEqual(snapshot.mine.map(item => item.status), ['fixed', 'fixed', 'in-review', 'in-review'])
  // Nothing more to reconcile, so the next snapshot does not write.
  await f.service.snapshot(manager)
  assert.equal(writes.length, 1)
  // A draft that is sent again and approved closes the report (Review-fokus 4).
  f.stores.B.set('guide-review-requests', [request('rr-draft', 'g1', { status: 'approved' })])
  await f.service.snapshot(manager)
  assert.equal(f.stored().items.find(item => item.id === ids.draft).status, 'fixed')
})

test('a deleted step or renamed guide keeps the stored stepText and guideTitle in toHandle', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report({ stepId: 't3' }))
  f.editGuide(guide => { guide.title = 'Renamed guide'; guide.sections[1].steps.pop() })
  const [listed] = (await f.service.snapshot(responsible)).toHandle
  assert.deepEqual(listed, { ...item, notify: true })
  assert.equal(listed.guideTitle, 'Synthetic packing guide')
  assert.equal(listed.stepText, 'Print the label for 3 boxes')
  assert.equal((await f.service.command(responsible, fix(item.id))).status, 'in-review')
  // Even with the guide gone, the team's Guide Admins still see the report and are notified.
  f.stores.B.set('guides', [])
  assert.deepEqual((await f.service.snapshot(guideAdmin)).toHandle.map(entry => [entry.id, entry.guideTitle, entry.notify]), [[item.id, 'Synthetic packing guide', true]])
  assert.equal((await f.service.command(guideAdmin, act('reopen', { feedbackId: item.id }))).status, 'open')
})

test('closed items older than 180 days are pruned on the next write', async t => {
  const f = fixture(t)
  await f.service.command(reader, report())
  const base = f.stored().items[0]
  const row = (id, fields) => ({ ...structuredClone(base), id, ...fields })
  const closedAt = days => ({ status: 'rejected', rejectReason: 'No', resolvedBy: 'owner@example.test', resolvedAt: new Date(NOW - days * DAY).toISOString() })
  f.stores._shared.set(KEY, { ...f.stored(), items: [
    ...f.stored().items, row('old', closedAt(181)), row('recent', closedAt(179)), row('old-fixed', { ...closedAt(200), status: 'fixed' }),
    row('old-open', { createdAt: new Date(NOW - 400 * DAY).toISOString() }),
  ] })
  await f.service.snapshot(reader)
  assert.equal(f.stored().items.length, 5)
  await f.service.command(colleague, report())
  assert.deepEqual(f.stored().items.map(item => item.id), ['fb-1', 'recent', 'old-open', 'fb-2'])
})

test('a concurrent write is retried via compareAndSet', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  let attempts = 0
  f.hooks.beforeUpdate = () => {
    // Another client writes in between, so this compareAndSet fails with KV_CONFLICT and the command reads again.
    if (++attempts === 1) f.stores._shared.set(KEY, { ...f.stored(), items: [...f.stored().items, { ...f.stored().items[0], id: 'concurrent' }] })
  }
  const result = await f.service.command(manager, act('reject', { feedbackId: item.id, reason: 'Already correct' }))
  assert.equal(attempts, 2)
  assert.equal(result.status, 'rejected')
  assert.deepEqual(f.stored().items.map(entry => [entry.id, entry.status]), [[item.id, 'rejected'], ['concurrent', 'open']])
  f.hooks.beforeUpdate = () => { f.stores._shared.set(KEY, { ...f.stored(), operations: [...f.stored().operations, { id: `other-${++attempts}`, actorEmail: 'x@example.test', fingerprint: 'x', at: 'x', feedbackId: 'x' }] }) }
  await assert.rejects(f.service.command(manager, act('mark-fixed', { feedbackId: 'concurrent' })), code('FEEDBACK_CONFLICT'))
})

const { aliasFor, DELETED_NAME } = require('./sharedErasure.cjs')
const EVERYONE = ['colleague', 'other', 'reader', 'stranger', 'owner', 'admin', 'manager', 'legacy', 'flagged', 'hubboss', 'amanager', 'aadmin', 'creator'].map(name => `${name}@example.test`)
const directoryWithout = (...gone) => async () => new Set(EVERYONE.filter(email => !gone.includes(email)).map(email => email.toUpperCase()))

test('a reporter, resolver or actor no longer in the registry is pseudonymised on the next write', async t => {
  const f = fixture(t)
  const erased = await f.service.command(reader, report())
  const resolved = await f.service.command(colleague, report({ stepId: 't2' }))
  await f.service.command(manager, act('reject', { feedbackId: resolved.id, reason: 'Already correct' }))
  const kept = await f.service.command(colleague, report({ stepId: 't3' }))
  // A 1.7.0 client erased the reader and the manager (or changed their e-mail) without knowing this key.
  f.hooks.knownEmails = directoryWithout('reader@example.test', 'manager@example.test')
  f.changes.length = 0
  await f.service.command(guideAdmin, act('reject', { feedbackId: kept.id, reason: 'Fine as it is' }))
  const byId = Object.fromEntries(f.stored().items.map(item => [item.id, item]))
  assert.equal(byId[erased.id].reporterEmail, aliasFor('reader@example.test'))
  assert.equal(byId[erased.id].reporterName, DELETED_NAME)
  assert.equal(byId[erased.id].comment, 'The number is wrong')
  assert.equal(byId[resolved.id].resolvedBy, aliasFor('manager@example.test'))
  // Known people stay as they are.
  assert.equal(byId[resolved.id].reporterEmail, 'colleague@example.test')
  assert.equal(byId[resolved.id].reporterName, 'Synthetic Colleague')
  assert.equal(byId[kept.id].reporterName, 'Synthetic Colleague')
  assert.equal(byId[kept.id].resolvedBy, 'admin@example.test')
  assert.deepEqual(f.stored().operations.map(operation => operation.actorEmail), [
    aliasFor('reader@example.test'), 'colleague@example.test', aliasFor('manager@example.test'), 'colleague@example.test', 'admin@example.test',
  ])
  const text = JSON.stringify(f.stored()).toLowerCase()
  for (const gone of ['reader@example.test', 'manager@example.test', 'synthetic reader']) assert.ok(!text.includes(gone), gone)
  assert.deepEqual(f.changes, [[KEY]])
  // The pseudonyms are left alone by later writes.
  const before = structuredClone(f.stored().items)
  await f.service.command(colleague, report())
  assert.deepEqual(f.stored().items.slice(0, 3), before)
})

test('the acting user is never pseudonymised, and the reconciling write in a snapshot sweeps too', async t => {
  const f = fixture(t)
  const item = await f.service.command(reader, report())
  const other = await f.service.command(colleague, report())
  await f.service.command(manager, fix(item.id))
  // Neither the reader nor the colleague is in the directory, but the reader is the one acting now.
  f.hooks.knownEmails = directoryWithout('reader@example.test', 'colleague@example.test')
  f.stores.B.set('guide-review-requests', [request('rr1', 'g1', { status: 'approved', reviewedBy: 'manager@example.test' })])
  const snapshot = await f.service.snapshot(reader)
  const byId = Object.fromEntries(f.stored().items.map(entry => [entry.id, entry]))
  assert.deepEqual([byId[item.id].status, byId[item.id].reporterEmail, byId[item.id].reporterName], ['fixed', 'reader@example.test', 'Synthetic Reader'])
  assert.deepEqual([byId[other.id].reporterEmail, byId[other.id].reporterName], [aliasFor('colleague@example.test'), DELETED_NAME])
  assert.deepEqual(snapshot.mine.map(entry => entry.id), [item.id])
  assert.equal(f.stored().operations.filter(operation => operation.actorEmail === 'reader@example.test').length, 1)
})

test('an empty, tiny, failing or stale directory pseudonymises no one', async t => {
  const f = fixture(t)
  await f.service.command(reader, report())
  const resolved = await f.service.command(colleague, report())
  await f.service.command(manager, act('reject', { feedbackId: resolved.id, reason: 'No' }))
  const unchanged = () => f.stored().items.map(({ reporterEmail, reporterName, resolvedBy }) => ({ reporterEmail, reporterName, resolvedBy }))
  const original = unchanged()
  const operations = () => f.stored().operations.slice(0, 3).map(operation => operation.actorEmail)
  const directories = [
    null,
    async () => new Set(),
    async () => new Set(['admin@example.test']),
    async () => { throw new Error('EIO: synthetic directory failure') },
    async () => ['', ' ', 42],
    async () => 'reader@example.test',
  ]
  for (const directory of directories) {
    f.hooks.knownEmails = directory
    // Each round is two writes; rejecting its own report keeps the admin under the open report limit.
    const created = await f.service.command(guideAdmin, report())
    await f.service.command(guideAdmin, act('reject', { feedbackId: created.id, reason: 'Duplicate' }))
    assert.deepEqual(unchanged().slice(0, 2), original, String(directory))
    assert.deepEqual(operations(), ['reader@example.test', 'colleague@example.test', 'manager@example.test'], String(directory))
  }
  // A cached directory that misses someone created a moment ago is read again before anyone is pseudonymised.
  f.hooks.directoryReads.length = 0
  f.hooks.knownEmails = async options => options?.fresh ? new Set(EVERYONE) : (await directoryWithout('reader@example.test')())
  await f.service.command(guideAdmin, report({ stepId: 't2' }))
  assert.deepEqual(f.hooks.directoryReads, ['cached', 'fresh'])
  assert.deepEqual(unchanged().slice(0, 2), original)
  // With everyone known, the cached read is enough.
  f.hooks.directoryReads.length = 0
  f.hooks.knownEmails = async () => new Set(EVERYONE)
  await f.service.command(guideAdmin, report({ stepId: 't3' }))
  assert.deepEqual(f.hooks.directoryReads, ['cached'])
})

test('snapshots share recent team reads of guides, Guide Admins and users; review requests and commands read fresh', async t => {
  const f = fixture(t, { teamReadMemoMs: 30000 })
  const reviewed = await f.service.command(colleague, report())
  await f.service.command(manager, fix(reviewed.id))
  const open = await f.service.command(colleague, report({ stepId: 't2' }))
  f.hooks.teamReads.length = 0
  const first = await f.service.snapshot(guideAdmin)
  for (const key of ['B:users', 'B:guides', 'B:guide-admin-emails', 'B:guide-review-requests']) assert.ok(f.hooks.teamReads.includes(key), key)
  assert.equal(new Set(f.hooks.teamReads).size, f.hooks.teamReads.length)
  f.hooks.teamReads.length = 0
  assert.deepEqual(await f.service.snapshot(guideAdmin), first)
  assert.deepEqual(f.hooks.teamReads, ['B:guide-review-requests'])
  f.hooks.teamReads.length = 0
  await f.service.command(guideAdmin, act('reject', { feedbackId: open.id, reason: 'Already correct' }))
  for (const key of ['B:users', 'B:guides', 'B:guide-admin-emails']) assert.ok(f.hooks.teamReads.includes(key), key)
  f.hooks.clock += 30000
  f.hooks.teamReads.length = 0
  await f.service.snapshot(guideAdmin)
  for (const key of ['B:users', 'B:guides', 'B:guide-admin-emails']) assert.ok(f.hooks.teamReads.includes(key), key)
})

test('a failed team read is not remembered by the next snapshot', async t => {
  const f = fixture(t, { teamReadMemoMs: 30000 })
  const item = await f.service.command(colleague, report())
  f.hooks.failRead = 'B'
  assert.deepEqual((await f.service.snapshot(guideAdmin).catch(error => error.code)), 'FEEDBACK_UNAVAILABLE')
  f.hooks.failRead = null
  f.hooks.teamReads.length = 0
  assert.deepEqual((await f.service.snapshot(guideAdmin)).toHandle.map(entry => entry.id), [item.id])
  assert.ok(f.hooks.teamReads.includes('B:users'))
})
