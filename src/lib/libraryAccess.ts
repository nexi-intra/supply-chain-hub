import { upsertInKvArray } from './kvArrays'
import { LIBRARY_KEYS, type LibraryKind } from './libraryConfig'
import type { AccessRequestStatus, AccessScope, GuideAccessRequest } from './types'

export type { AccessRequestStatus, AccessScope }

/** The fields the access rule reads. `status`/`scope` are loose so older row shapes can be checked too. */
export type AccessRow = Pick<GuideAccessRequest, 'guideId' | 'requestingUserEmail' | 'requestingTeamCode' | 'requestedAt' | 'expiresAt'> & {
  status: string
  scope?: string
}

const normalize = (value: unknown) => String(value || '').trim().toLowerCase()
const list = <T>(rows: readonly T[]): readonly T[] => Array.isArray(rows) ? rows : []
const trackOf = (row: AccessRow): AccessScope | null => row.scope === 'team' ? 'team' : row.scope === undefined || row.scope === 'user' ? 'user' : null
// Newest requestedAt wins; ties go to the later array entry (same as guideGrants.cjs).
const supersedes = (row: AccessRow, previous?: AccessRow) => !previous || String(row.requestedAt || '') >= String(previous.requestedAt || '')

/** Approved and not expired. No expiresAt = permanent; an invalid expiresAt counts as expired. */
export function isActiveAccessRow(row: Pick<AccessRow, 'status' | 'expiresAt'> | null | undefined, now = Date.now()): boolean {
  if (row?.status !== 'approved') return false
  if (!row.expiresAt) return true
  const expiresAt = Date.parse(row.expiresAt)
  return Number.isFinite(expiresAt) && expiresAt > now
}

/**
 * Mirrors guideAccessIds in electron/guideGrants.cjs. Only home-team rows count. Personal rows (scope undefined/'user',
 * own e-mail) and team rows (scope 'team') are separate tracks, each decided by its newest row, so a newer personal
 * request never cancels a team approval and vice versa. An approved-but-expired newest row is reported as no row.
 */
export function libraryAccessState<T extends AccessRow>(rows: readonly T[], guideId: string, userEmail: string, homeTeamCode: string | undefined, now = Date.now()): { hasAccess: boolean; personal?: T; team?: T } {
  const newest: Partial<Record<AccessScope, T>> = {}
  if (homeTeamCode) {
    for (const row of list(rows)) {
      if (row?.guideId !== guideId || row.requestingTeamCode !== homeTeamCode) continue
      const track = trackOf(row)
      if (!track || (track === 'user' && normalize(row.requestingUserEmail) !== normalize(userEmail))) continue
      if (supersedes(row, newest[track])) newest[track] = row
    }
  }
  const shown = (row?: T) => row && (row.status !== 'approved' || isActiveAccessRow(row, now)) ? row : undefined
  return { hasAccess: isActiveAccessRow(newest.user, now) || isActiveAccessRow(newest.team, now), personal: shown(newest.user), team: shown(newest.team) }
}

export function hasLibraryAccess(rows: readonly AccessRow[], guideId: string, userEmail: string, homeTeamCode: string | undefined, now = Date.now()): boolean {
  return libraryAccessState(rows, guideId, userEmail, homeTeamCode, now).hasAccess
}

/** The newest row per (guide, track, team, and e-mail for personal rows), keeping only the active ones. */
export function activeAccessGrants<T extends AccessRow>(rows: readonly T[], now = Date.now()): T[] {
  const newest = new Map<string, T>()
  for (const row of list(rows)) {
    if (typeof row?.guideId !== 'string') continue
    const track = trackOf(row)
    if (!track) continue
    const key = JSON.stringify([row.guideId, track, row.requestingTeamCode, track === 'user' ? normalize(row.requestingUserEmail) : ''])
    if (supersedes(row, newest.get(key))) newest.set(key, row)
  }
  return [...newest.values()].filter(row => isActiveAccessRow(row, now))
}

/** Grants per guide in the library's order, titled by the current guide. Grants for removed guides are skipped. */
export function groupGrantsByGuide<T extends AccessRow>(grants: readonly T[], guides: readonly { id: string; title: string }[]): Array<{ guideId: string; title: string; grants: T[] }> {
  return list(guides).flatMap(guide => {
    const own = list(grants).filter(grant => grant?.guideId === guide?.id)
    return own.length ? [{ guideId: guide.id, title: guide.title, grants: own }] : []
  })
}

export async function loadAccessRequests(kind: LibraryKind): Promise<GuideAccessRequest[]> {
  return (await window.kv.get<GuideAccessRequest[]>(LIBRARY_KEYS[kind].requests)) || []
}

/** Approval grants lasting access (no expiresAt); the latest decision per track wins (see guideGrants.cjs). */
export async function reviewAccessRequest(kind: LibraryKind, request: GuideAccessRequest, status: 'approved' | 'rejected', reviewerEmail: string, now = Date.now()): Promise<void> {
  // Drop any old expiry so re-approving an old expired row becomes permanent.
  const { expiresAt: _expiresAt, ...row } = request
  await upsertInKvArray<GuideAccessRequest>(LIBRARY_KEYS[kind].requests, [{
    ...row,
    status,
    reviewedBy: reviewerEmail,
    reviewedAt: new Date(now).toISOString(),
  }])
}

/** Ends access on the row's own track; the other track is unaffected. */
export async function revokeAccess(kind: LibraryKind, request: GuideAccessRequest, reviewerEmail: string, now = Date.now()): Promise<void> {
  await upsertInKvArray<GuideAccessRequest>(LIBRARY_KEYS[kind].requests, [{
    ...request,
    status: 'revoked',
    revokedBy: reviewerEmail,
    revokedAt: new Date(now).toISOString(),
  }])
}
