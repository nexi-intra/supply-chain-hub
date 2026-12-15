import { afterEach, describe, expect, it, vi } from 'vitest'
import { activeAccessGrants, groupGrantsByGuide, hasLibraryAccess, isActiveAccessRow, libraryAccessState, loadAccessRequests, reviewAccessRequest, revokeAccess } from './libraryAccess'
import type { GuideAccessRequest } from './types'

afterEach(() => vi.unstubAllGlobals())

function fixture() {
  const store = new Map<string, GuideAccessRequest[]>()
  const update = vi.fn(async (key: string, operation: { op: string; items: GuideAccessRequest[] }) => {
    const rows = store.get(key) || []
    const next = [...rows.filter((row) => !operation.items.some((item) => item.id === row.id)), ...operation.items]
    store.set(key, next)
    return next
  })
  vi.stubGlobal('window', { kv: { get: vi.fn(async (key: string) => store.get(key)), update } })
  return { store, update }
}

const request: GuideAccessRequest = {
  id: 'r1', guideId: 'k1', guideTitle: 'LocalMode result codes', requestingTeamCode: 'B', requestingUserEmail: 'user@example.test',
  requestingUserName: 'Synthetic User', status: 'pending', requestedAt: '2026-10-06T08:00:00.000Z',
}

describe('library access requests', () => {
  it('loads guide and knowledge requests from their own keys', async () => {
    const { store } = fixture()
    store.set('guide-access-requests', [{ ...request, id: 'g' }])
    store.set('knowledge-access-requests', [request])
    expect((await loadAccessRequests('guides')).map((row) => row.id)).toEqual(['g'])
    expect((await loadAccessRequests('knowledge')).map((row) => row.id)).toEqual(['r1'])
  })

  it('approves a knowledge request without an expiry', async () => {
    const { store, update } = fixture()
    store.set('knowledge-access-requests', [request])
    const now = Date.parse('2026-10-06T10:00:00.000Z')
    await reviewAccessRequest('knowledge', { ...request, expiresAt: '2026-01-01T00:00:00.000Z' }, 'approved', 'manager@example.test', now)
    expect(update).toHaveBeenCalledWith('knowledge-access-requests', expect.objectContaining({ op: 'upsert' }))
    const [row] = store.get('knowledge-access-requests') || []
    expect(row).toMatchObject({ status: 'approved', reviewedBy: 'manager@example.test', reviewedAt: '2026-10-06T10:00:00.000Z' })
    expect(row.expiresAt).toBeUndefined()
    expect(store.has('guide-access-requests')).toBe(false)
  })

  it('revokes access with who and when', async () => {
    const { store } = fixture()
    const approved: GuideAccessRequest = { ...request, status: 'approved', reviewedBy: 'manager@example.test', reviewedAt: '2026-10-06T09:00:00.000Z' }
    store.set('guide-access-requests', [approved])
    await revokeAccess('guides', approved, 'manager@example.test', Date.parse('2026-10-06T10:00:00.000Z'))
    expect(store.get('guide-access-requests')).toEqual([{ ...approved, status: 'revoked', revokedBy: 'manager@example.test', revokedAt: '2026-10-06T10:00:00.000Z' }])
  })

  it('rejects a guide request without an expiry, exactly as before', async () => {
    const { store } = fixture()
    await reviewAccessRequest('guides', request, 'rejected', 'manager@example.test', Date.parse('2026-10-06T10:00:00.000Z'))
    const [row] = store.get('guide-access-requests') || []
    expect(row).toMatchObject({ status: 'rejected', reviewedBy: 'manager@example.test', reviewedAt: '2026-10-06T10:00:00.000Z' })
    expect(row.expiresAt).toBeUndefined()
  })
})

describe('access rule', () => {
  const now = Date.parse('2026-09-15T00:00:00Z')
  const grant: GuideAccessRequest = {
    id: 'a1', guideId: 'g', guideTitle: 'Synthetic guide', requestingTeamCode: 'A', requestingUserEmail: 'user@example.test',
    requestingUserName: 'Synthetic User', status: 'approved', requestedAt: '2026-09-01T00:00:00Z', expiresAt: '2026-09-16T00:00:00Z',
  }
  const teamApproved: GuideAccessRequest = { ...grant, id: 't1', scope: 'team', requestingUserEmail: 'colleague@example.test' }
  const read = (rows: GuideAccessRequest[]) => hasLibraryAccess(rows, 'g', 'USER@example.test', 'A', now)

  it('accepts only own account/home team and unexpired approval', () => {
    expect(read([grant])).toBe(true)
    for (const change of [{ requestingUserEmail: 'other@example.test' }, { requestingTeamCode: 'B' }, { expiresAt: 'invalid' }, { expiresAt: '2026-09-14T00:00:00Z' }, { status: 'pending' as const }, { guideId: 'other' }]) {
      expect(read([{ ...grant, ...change }])).toBe(false)
    }
  })

  it('a newer rejection or pending revision revokes an older approval regardless of array order', () => {
    for (const status of ['rejected', 'pending'] as const) {
      const newer = { ...grant, status, requestedAt: '2026-09-02T00:00:00Z' }
      expect(read([grant, newer])).toBe(false)
      expect(read([newer, grant])).toBe(false)
    }
  })

  it('ties use the last recorded request and do not revive an earlier approval', () => {
    expect(read([grant, { ...grant, status: 'rejected' }])).toBe(false)
    expect(read([{ ...grant, status: 'rejected' }, grant])).toBe(true)
  })

  it('legacy approval without expiry retains its original behavior but malformed permission storage grants nothing', () => {
    expect(read([{ ...grant, expiresAt: undefined }])).toBe(true)
    expect(read({} as unknown as GuideAccessRequest[])).toBe(false)
  })

  it('team grant gives every member of the home team access', () => {
    expect(read([teamApproved])).toBe(true)
  })

  it('team grant for another team gives nothing', () => {
    expect(read([{ ...teamApproved, requestingTeamCode: 'B' }])).toBe(false)
  })

  it('a newer personal pending request does not cancel a team approval', () => {
    expect(read([teamApproved, { ...grant, status: 'pending', requestedAt: '2026-09-03T00:00:00Z' }])).toBe(true)
  })

  it('my own newer team pending request does not cancel my personal approval', () => {
    expect(read([grant, { ...grant, scope: 'team', status: 'pending', requestedAt: '2026-09-03T00:00:00Z' }])).toBe(true)
  })

  it('without a home team nothing is granted, not even a team row lacking requestingTeamCode', () => {
    expect(hasLibraryAccess([{ ...teamApproved, requestingTeamCode: undefined as unknown as string }], 'g', 'user@example.test', undefined, now)).toBe(false)
    expect(hasLibraryAccess([grant], 'g', 'user@example.test', undefined, now)).toBe(false)
  })

  it('a row with an unknown scope belongs to no track', () => {
    expect(read([{ ...grant, scope: 'admin' as unknown as 'team' }])).toBe(false)
  })

  it('isActiveAccessRow defaults to the current time', () => {
    expect(isActiveAccessRow({ ...grant, expiresAt: '2999-01-01T00:00:00Z' })).toBe(true)
    expect(isActiveAccessRow({ ...grant, expiresAt: '2000-01-01T00:00:00Z' })).toBe(false)
  })

  it('a revoked row ends access on its own track only', () => {
    expect(read([grant, { ...grant, status: 'revoked', requestedAt: '2026-09-02T00:00:00Z' }])).toBe(false)
    expect(read([{ ...teamApproved, status: 'revoked' }, grant])).toBe(true)
    expect(read([teamApproved, { ...grant, status: 'revoked', requestedAt: '2026-09-02T00:00:00Z' }])).toBe(true)
  })

  it('an approval without expiresAt is permanent', () => {
    expect(hasLibraryAccess([{ ...grant, expiresAt: undefined }], 'g', 'user@example.test', 'A', Date.parse('2030-01-01T00:00:00Z'))).toBe(true)
  })

  it('libraryAccessState matches e-mail case-insensitively', () => {
    const pending = { ...grant, status: 'pending' as const, expiresAt: undefined }
    expect(libraryAccessState([pending], 'g', 'USER@example.test', 'A', now)).toEqual({ hasAccess: false, personal: pending, team: undefined })
    expect(libraryAccessState([{ ...grant, requestingUserEmail: ' USER@Example.test ' }], 'g', 'user@example.test', 'A', now).hasAccess).toBe(true)
  })

  it('libraryAccessState reports personal pending and team approved separately', () => {
    const pending = { ...grant, status: 'pending' as const, requestedAt: '2026-09-03T00:00:00Z' }
    expect(libraryAccessState([teamApproved, grant, pending], 'g', 'user@example.test', 'A', now)).toEqual({ hasAccess: true, personal: pending, team: teamApproved })
  })

  it('libraryAccessState treats an expired newest approval as no row', () => {
    const expired = { ...grant, expiresAt: '2026-09-14T00:00:00Z' }
    expect(libraryAccessState([{ ...grant, status: 'rejected', requestedAt: '2026-08-01T00:00:00Z' }, expired], 'g', 'user@example.test', 'A', now))
      .toEqual({ hasAccess: false, personal: undefined, team: undefined })
  })

  it('activeAccessGrants drops revoked, expired and superseded rows', () => {
    const permanent = { ...grant, id: 'p1', expiresAt: undefined }
    const otherTeam = { ...permanent, id: 'p2', requestingTeamCode: 'B' }
    const superseded = { ...permanent, id: 's1', requestingUserEmail: 'other@example.test' }
    const supersededBy = { ...superseded, id: 's2', requestingUserEmail: 'OTHER@example.test', status: 'revoked' as const, requestedAt: '2026-09-02T00:00:00Z' }
    const expiredTeam = { ...teamApproved, id: 't2', guideId: 'h', expiresAt: '2026-09-14T00:00:00Z' }
    const revokedTeam = { ...teamApproved, id: 't3', status: 'revoked' as const }
    const unknownScope = { ...permanent, id: 'u1', guideId: 'u', scope: 'admin' as unknown as 'team' }
    expect(activeAccessGrants([permanent, otherTeam, superseded, supersededBy, expiredTeam, teamApproved, revokedTeam, unknownScope], now).map((row) => row.id))
      .toEqual(['p1', 'p2'])
    expect(activeAccessGrants([revokedTeam, teamApproved], now).map((row) => row.id)).toEqual(['t1'])
  })
})

describe('groupGrantsByGuide', () => {
  const grant: GuideAccessRequest = {
    id: 'a1', guideId: 'g1', guideTitle: 'Old title', requestingTeamCode: 'B', requestingUserEmail: 'user@example.test',
    requestingUserName: 'Synthetic User', status: 'approved', requestedAt: '2026-09-01T00:00:00Z',
  }

  it('skips grants for guides that no longer exist', () => {
    expect(groupGrantsByGuide([{ ...grant, guideId: 'removed' }], [{ id: 'g1', title: 'Guide one' }])).toEqual([])
  })

  it('uses the current guide title, not the title stored on the request', () => {
    const team = { ...grant, id: 'a2', scope: 'team' as const }
    const other = { ...grant, id: 'a3', guideId: 'g2' }
    expect(groupGrantsByGuide([grant, other, team], [{ id: 'g1', title: 'Renamed guide' }, { id: 'g2', title: 'Guide two' }])).toEqual([
      { guideId: 'g1', title: 'Renamed guide', grants: [grant, team] },
      { guideId: 'g2', title: 'Guide two', grants: [other] },
    ])
  })
})
