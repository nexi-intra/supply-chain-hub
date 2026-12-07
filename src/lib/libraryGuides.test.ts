import { describe, expect, it } from 'vitest'
import { filterForeignGuides, grantedForeignGuides, ownLibraryGuides } from './libraryGuides'
import type { Guide } from './guideTypes'
import type { GuideAccessRequest } from './types'

function guide(id: string, changes: Partial<Guide> = {}): Guide {
  return { id, schemaVersion: 2, title: `Guide ${id}`, category: 'Operations', tags: [], content: '', createdAt: 1, updatedAt: 1, ...changes }
}

function grant(guideId: string, changes: Partial<GuideAccessRequest> = {}): GuideAccessRequest {
  return {
    id: `r-${guideId}`, guideId, guideTitle: guideId, requestingTeamCode: 'HOME', requestingUserEmail: 'user@example.test',
    requestingUserName: 'Synthetic User', status: 'approved', requestedAt: '2026-12-01T08:00:00.000Z', ...changes,
  }
}

const teams = [{ folderName: 'A', name: 'Team A' }, { folderName: 'B', name: 'Team B' }]

describe('grantedForeignGuides', () => {
  it('keeps only guides the user or the home team has access to, with the team name', () => {
    const results = [
      [[guide('a1'), guide('a2'), guide('a3')], [grant('a1'), grant('a2', { status: 'revoked' }), grant('a3', { requestingUserEmail: 'other@example.test', scope: 'team' })]],
      [[guide('b1')], [grant('b1', { requestingUserEmail: 'USER@example.test' })]],
    ]
    const found = grantedForeignGuides(teams, results, 'user@example.test', 'HOME')
    expect(found.map(entry => [entry.guide.id, entry.teamCode, entry.teamName])).toEqual([
      ['a1', 'A', 'Team A'], ['a3', 'A', 'Team A'], ['b1', 'B', 'Team B'],
    ])
  })

  it('skips a team whose lists could not be read', () => {
    const found = grantedForeignGuides(teams, [[undefined, [grant('a1')]]], 'user@example.test', 'HOME')
    expect(found).toEqual([])
  })
})

describe('filterForeignGuides', () => {
  const entries = [
    { guide: guide('a1', { title: 'Receiving pallets' }),     teamCode: 'A', teamName: 'North' },
        { guide: guide('b1', { title: 'Returns', category: 'Warehouse' }), teamCode: 'B', teamName: 'South' },
  ]

  it('returns every entry for an empty query', () => {
    expect(filterForeignGuides(entries, '  ')).toHaveLength(2)
  })

  it('matches every word against the guide text and the team name', () => {
    expect(filterForeignGuides(entries, 'pallets').map(entry => entry.guide.id)).toEqual(['a1'])
    expect(filterForeignGuides(entries, 'warehouse south').map(entry => entry.guide.id)).toEqual(['b1'])
    expect(filterForeignGuides(entries, 'returns north')).toEqual([])
  })

  it('keeps only the selected category, also together with a query', () => {
    expect(filterForeignGuides(entries, '', 'All')).toHaveLength(2)
    expect(filterForeignGuides(entries, '', 'Warehouse').map(entry => entry.guide.id)).toEqual(['b1'])
    expect(filterForeignGuides(entries, 'returns', 'Operations')).toEqual([])
    expect(filterForeignGuides(entries, 'pallets', 'Operations').map(entry => entry.guide.id)).toEqual(['a1'])
  })
})

describe('ownLibraryGuides', () => {
  it('combines local guides with shared guides tagged with the active team', () => {
    const local = [guide('l1'), guide('l2', { sharedWithTeamCodes: ['X'] })]
    const shared = [guide('s1', { sharedWithTeamCodes: ['X'] }), guide('s2', { sharedWithTeamCodes: ['Y'] })]
    expect(ownLibraryGuides(local, shared, 'X').map(entry => entry.id)).toEqual(['l1', 's1'])
    expect(ownLibraryGuides(local, shared, undefined).map(entry => entry.id)).toEqual(['l1'])
  })
})
