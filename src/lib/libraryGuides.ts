import { hasGuideLinkAccess } from './guideLinks'
import { guidePlainText, type Guide } from './guideTypes'
import type { GuideAccessRequest } from './types'

/** A guide from another team that the user may read, with the team it belongs to. */
export interface ForeignGuide {
  guide: Guide
  teamCode: string
  teamName: string
}

/** The own library: local guides plus shared guides tagged with the active team. */
export function ownLibraryGuides(local: readonly Guide[] | undefined, shared: readonly Guide[] | undefined, currentTeamCode: string | undefined): Guide[] {
  const own = (local || []).filter(guide => !(guide.sharedWithTeamCodes?.length))
  const sharedWithTeam = (shared || []).filter(guide => currentTeamCode && guide.sharedWithTeamCodes?.includes(currentTeamCode))
  return [...own, ...sharedWithTeam]
}

/**
 * Guides from other teams the user has access to. `results[i]` is `[items, requests]` for `teams[i]`,
 * as returned by `readTeamsKeys`. A team whose lists could not be read is skipped.
 */
export function grantedForeignGuides(
  teams: readonly { folderName: string; name: string }[],
  results: readonly (readonly unknown[] | undefined)[],
  userEmail: string,
  homeTeamCode: string,
  now = Date.now(),
): ForeignGuide[] {
  return teams.flatMap((team, index) => {
    const [rows, grants] = results[index] || []
    if (!Array.isArray(rows) || !Array.isArray(grants)) return []
    return (rows as Guide[])
      .filter(guide => guide && typeof guide.id === 'string' && hasGuideLinkAccess(grants as GuideAccessRequest[], guide.id, userEmail, homeTeamCode, now))
      .map(guide => ({ guide, teamCode: team.folderName, teamName: team.name }))
  })
}

/** Search filter for "Fra andre teams": every word must appear in the guide's text or the team's name. */
export function filterForeignGuides(entries: readonly ForeignGuide[], query: string): ForeignGuide[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return [...entries]
  return entries.filter(entry => {
    const text = `${guidePlainText({ ...entry.guide, tags: entry.guide.tags || [] })} ${entry.teamName}`.toLowerCase()
    return words.every(word => text.includes(word))
  })
}
