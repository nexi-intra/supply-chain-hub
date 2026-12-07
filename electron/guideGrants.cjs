const normalize = value => String(value || '').trim().toLowerCase()
const list = rows => Array.isArray(rows) ? rows : []
// Approved and not expired. No expiresAt = permanent; an invalid expiresAt counts as expired.
const isActiveGrant = (row, now = Date.now()) => row?.status === 'approved' && (!row.expiresAt || (Number.isFinite(Date.parse(row.expiresAt)) && Date.parse(row.expiresAt) > now))
// Personal track = own e-mail with scope undefined/'user'; team track = scope 'team'; anything else is on no track.
const trackOf = (row, email) => row?.scope === 'team' ? 'team' : (row?.scope === undefined || row.scope === 'user') && normalize(row?.requestingUserEmail) === normalize(email) ? 'user' : null
// Shared by the guide catalogue and Hubert. Only own-home-team rows count. Personal rows (scope undefined/'user',
// own e-mail) and team rows (scope 'team') are separate tracks: the newest row per guide and track decides that
// track, so a newer personal request never cancels a team approval and vice versa. Access = one active track.
function guideAccessIds(rows, email, homeFolder, now = Date.now()) {
  const latest = new Map()
  if (!homeFolder) return new Set()
  for (const row of list(rows)) {
    if (row?.requestingTeamCode !== homeFolder || typeof row.guideId !== 'string') continue
    const track = trackOf(row, email)
    if (!track) continue
    const key = `${track}:${row.guideId}`, previous = latest.get(key)
    if (!previous || String(row.requestedAt || '') >= String(previous.requestedAt || '')) latest.set(key, row)
  }
  return new Set([...latest.values()].filter(row => isActiveGrant(row, now)).map(row => row.guideId))
}
const countWaitingAccessRequests = (rows, dismissedIds, kind) => list(rows).filter(row => row?.status === 'pending' && !dismissedIds?.has(`access-request-${kind}-${row.id}`)).length
module.exports = { guideAccessIds, isActiveGrant, countWaitingAccessRequests, trackOf }
