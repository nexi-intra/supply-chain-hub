import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { hasLibraryAccess, type AccessRow } from './libraryAccess'

// The access rule exists twice: electron/guideGrants.cjs (server and Hubert) and libraryAccess.ts (app).
const require = createRequire(import.meta.url)
const { guideAccessIds } = require('../../electron/guideGrants.cjs') as {
  guideAccessIds: (rows: unknown, email: string, homeFolder: string | undefined, now?: number) => Set<string>
}

// Deterministic PRNG (mulberry32), so a failure can be reproduced from its set number.
function mulberry32(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const NOW = Date.parse('2026-12-05T12:00:00.000Z')
const GUIDE_IDS = ['g1', 'g2', 'g3']
const SETS = 2000

const pickFrom = <T,>(random: () => number, values: readonly T[]): T => values[Math.floor(random() * values.length)]

function randomRow(random: () => number): Record<string, unknown> | null {
  if (random() < 0.02) return null
  const row: Record<string, unknown> = {
    id: `r${Math.floor(random() * 1e6)}`,
    guideId: pickFrom(random, [...GUIDE_IDS, ...GUIDE_IDS, 7, undefined]),
    requestingTeamCode: pickFrom(random, ['HOME', 'HOME', 'HOME', 'OTHER', 'home', undefined]),
    requestingUserEmail: pickFrom(random, ['user@example.test', 'USER@Example.TEST', ' user@example.test ', 'colleague@example.test', '', undefined]),
    status: pickFrom(random, ['approved', 'approved', 'approved', 'approved', 'approved', 'pending', 'rejected', 'revoked', 'Approved', undefined]),
    // A small set of timestamps, so ties are common.
    requestedAt: pickFrom(random, ['2026-12-01T08:00:00.000Z', '2026-12-02T08:00:00.000Z', '2026-12-02T08:00:00.000Z', '2026-12-03T08:00:00.000Z', '', undefined]),
  }
  const scope = pickFrom(random, ['missing', undefined, 'user', 'team', 'team', null, 'admin'])
  if (scope !== 'missing') row.scope = scope
  const expiresAt = pickFrom(random, ['missing', 'missing', 'missing', '2026-12-01T00:00:00.000Z', '2026-12-05T11:59:59.999Z', '2026-12-05T12:00:00.000Z', '2026-12-05T12:00:00.001Z', '2026-12-31T00:00:00.000Z', 'not-a-date', ''])
  if (expiresAt !== 'missing') row.expiresAt = expiresAt
  return row
}

describe('access rule parity between guideGrants.cjs and libraryAccess.ts', () => {
  it(`gives the same answer for every guide in ${SETS} generated row sets`, () => {
    const random = mulberry32(0x5eed1720)
    const mismatches: string[] = []
    let granted = 0
    let denied = 0
    for (let set = 0; set < SETS; set++) {
      const rows = Array.from({ length: Math.floor(random() * 9) }, () => randomRow(random))
      const email = pickFrom(random, ['user@example.test', 'User@Example.Test', ' user@example.test'])
      const home = pickFrom(random, ['HOME', 'HOME', 'HOME', 'HOME', undefined, ''])
      const server = guideAccessIds(rows, email, home, NOW)
      for (const guideId of GUIDE_IDS) {
        const app = hasLibraryAccess(rows as unknown as AccessRow[], guideId, email, home, NOW)
        if (app) granted++
        else denied++
        if (server.has(guideId) !== app) mismatches.push(`set ${set}, ${guideId}: server ${server.has(guideId)}, app ${app}, rows ${JSON.stringify(rows)}`)
      }
    }
    expect(mismatches.slice(0, 5)).toEqual([])
    // The generator must reach both outcomes often enough for the comparison to mean something.
    expect(granted).toBeGreaterThan(SETS / 10)
    expect(denied).toBeGreaterThan(SETS / 10)
  })
})
