const test = require('node:test')
const assert = require('node:assert/strict')
const { guideAccessIds, isActiveGrant, countWaitingAccessRequests, trackOf } = require('./guideGrants.cjs')
const now = Date.parse('2026-09-15T00:00:00Z')
const grant = { guideId: 'g', requestingUserEmail: 'user@example.test', requestingTeamCode: 'A', status: 'approved', requestedAt: '2026-09-01T00:00:00Z', expiresAt: '2026-09-16T00:00:00Z' }
const read = rows => [...guideAccessIds(rows, 'USER@example.test', 'A', now)]
test('shared grant control accepts only own account/home team and unexpired approval', () => {
  assert.deepEqual(read([grant]), ['g'])
  for (const change of [{ requestingUserEmail: 'other@example.test' }, { requestingTeamCode: 'B' }, { expiresAt: 'invalid' }, { expiresAt: '2026-09-14T00:00:00Z' }, { status: 'pending' }]) assert.deepEqual(read([{ ...grant, ...change }]), [])
})
test('a newer rejection or pending revision revokes an older approval regardless of array order', () => {
  for (const status of ['rejected', 'pending']) {
    const newer = { ...grant, status, requestedAt: '2026-09-02T00:00:00Z' }
    assert.deepEqual(read([grant, newer]), []); assert.deepEqual(read([newer, grant]), [])
  }
})
test('ties use the last recorded request and do not revive an earlier approval', () => {
  assert.deepEqual(read([grant, { ...grant, status: 'rejected' }]), [])
})
test('legacy approval without expiry retains its original behavior but malformed permission storage grants nothing', () => {
  assert.deepEqual(read([{ ...grant, expiresAt: undefined }]), ['g'])
  assert.deepEqual(read({}), [])
})
const teamApproved = { ...grant, scope: 'team', requestingUserEmail: 'colleague@example.test' }
test('team grant gives every member of the home team access', () => {
  assert.deepEqual(read([teamApproved]), ['g'])
})
test('team grant for another team gives nothing', () => {
  assert.deepEqual(read([{ ...teamApproved, requestingTeamCode: 'B' }]), [])
})
test('a newer personal pending request does not cancel a team approval', () => {
  assert.deepEqual(read([teamApproved, { ...grant, status: 'pending', requestedAt: '2026-09-03T00:00:00Z' }]), ['g'])
})
test('my own newer team pending request does not cancel my personal approval', () => {
  assert.deepEqual(read([grant, { ...grant, scope: 'team', status: 'pending', requestedAt: '2026-09-03T00:00:00Z' }]), ['g'])
})
test('without a home folder nothing is granted, not even a team row lacking requestingTeamCode', () => {
  assert.deepEqual([...guideAccessIds([{ ...teamApproved, requestingTeamCode: undefined }], 'user@example.test', undefined, now)], [])
})
test('isActiveGrant defaults to the current time', () => {
  assert.equal(isActiveGrant({ ...grant, expiresAt: '2999-01-01T00:00:00Z' }), true)
  assert.equal(isActiveGrant({ ...grant, expiresAt: '2000-01-01T00:00:00Z' }), false)
})
test('a revoked row ends access on its own track only', () => {
  assert.deepEqual(read([grant, { ...grant, status: 'revoked', requestedAt: '2026-09-02T00:00:00Z' }]), [])
  assert.deepEqual(read([{ ...teamApproved, status: 'revoked' }, grant]), ['g'])
  assert.deepEqual(read([teamApproved, { ...grant, status: 'revoked', requestedAt: '2026-09-02T00:00:00Z' }]), ['g'])
})
test('an approval without expiresAt is permanent', () => {
  assert.deepEqual([...guideAccessIds([{ ...grant, expiresAt: undefined }], 'user@example.test', 'A', Date.parse('2030-01-01T00:00:00Z'))], ['g'])
})
test('trackOf puts own personal rows on the user track and team rows on the team track', () => {
  assert.equal(trackOf(grant, 'USER@example.test'), 'user')
  assert.equal(trackOf({ ...grant, scope: 'user' }, 'user@example.test'), 'user')
  assert.equal(trackOf(teamApproved, 'user@example.test'), 'team')
  assert.equal(trackOf({ ...grant, scope: 'admin' }, 'user@example.test'), null)
  assert.equal(trackOf(grant, 'other@example.test'), null)
})
test('countWaitingAccessRequests skips dismissed and decided rows', () => {
  const rows = [{ ...grant, id: 'r1', status: 'pending' }, { ...grant, id: 'r2', status: 'pending' }, { ...grant, id: 'r3' }]
  assert.equal(countWaitingAccessRequests(rows, new Set(['access-request-guides-r2']), 'guides'), 1)
})
