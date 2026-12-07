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
const code = expected => error => error.code === expected
let sequence = 0
const report = (fields = {}) => ({ operationId: `op-${++sequence}`, type: 'create', library: 'guides', ownerTeamCode: 'B', guideId: 'g1', stepId: 't1', feedbackType: 'wrong', comment: 'The number is wrong', ...fields })

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sch-guide-feedback-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const stores = { _shared: createStore(path.join(root, '_shared')), A: createStore(path.join(root, 'A')), B: createStore(path.join(root, 'B')) }
  stores.A.set('users', {
    'reader@example.test': { email: 'reader@example.test', fullName: 'Synthetic Reader' },
    'stranger@example.test': { email: 'stranger@example.test', fullName: 'Synthetic Stranger' },
  })
  stores.B.set('users', { 'colleague@example.test': { email: 'colleague@example.test', fullName: 'Synthetic Colleague' } })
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
  const service = createGuideFeedbackService({
    getStore: () => stores._shared,
    readTeamKey: (folderName, key) => stores[folderName].getAsync(key, { skipCache: true }),
    readSharedKey: key => stores._shared.getAsync(key, { skipCache: true }),
    listTeams: () => [{ teamId: 'a', folderName: 'A' }, { teamId: 'b', folderName: 'B' }],
    now: () => NOW, makeId: () => `fb-${++ids}`, onChanged: keys => { changes.push(keys) },
  })
  const stored = () => stores._shared.get(KEY, { skipCache: true })
  return { stores, service, changes, stored, made: () => ids }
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
  await assert.rejects(f.service.command(colleague, report({ ownerTeamCode: '_shared', guideId: 'missing' })), code('FEEDBACK_NOT_FOUND'))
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
