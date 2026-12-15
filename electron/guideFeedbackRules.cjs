// Pure rules for guide feedback: who may handle a report, who is notified, which state changes are allowed,
// how a report in review follows its review request, and when closed reports are removed.
const SHARED_OWNER = '_shared'
const OPEN = ['open', 'in-review']
const DAY = 24 * 60 * 60 * 1000
const CLOSED_KEEP_DAYS = 180
// The statuses a command may start from.
const FROM = Object.freeze({ 'start-fix': ['open'], reject: OPEN, 'mark-fixed': OPEN, reopen: ['in-review'] })

const list = value => Array.isArray(value) ? value : []
const normalize = value => String(value || '').trim().toLowerCase()
const same = (a, b) => normalize(a) === normalize(b)
const strings = value => [...new Set(list(value).filter(entry => typeof entry === 'string'))]
const looksLikeEmail = value => typeof value === 'string' && value.length <= 320 && value.includes('@') && !/[\x00-\x1f\x7f-\x9f]/.test(value)

/** A team's `users` entry for an e-mail; the key is the e-mail in older data. */
function findUser(users, email) {
  if (!users || typeof users !== 'object') return null
  return Object.entries(users).find(([key, user]) => user && typeof user === 'object' && same(user.email || key, email))?.[1] || null
}

/** Same rule as `homeManager` in `registry:list-my-hubs` in main.cjs. */
function isHomeManager(homeRole, users, email) {
  if (homeRole === 'creator') return true
  const user = findUser(users, email)
  return ['manager', 'admin'].includes(user?.role) || (!user?.role && user?.isManager === true)
}

/** Manager in a team: the creator everywhere, the home team by role, and every other hub the auth actor lists. */
const managerIn = (person, teamCode) => person.creator || (teamCode === person.homeTeamCode ? person.homeManager : person.teamCodes.includes(teamCode))
const guideAdminIn = (person, admins, teamCode) => list(admins[teamCode]).some(email => same(email, person.email))
const leadsAny = (person, facts) => facts.teams.some(teamCode => managerIn(person, teamCode) || guideAdminIn(person, facts.admins, teamCode))

/** The teams whose Guide Admins and managers handle a report: the owner, or for a shared guide the teams it is shared with now. */
function handlerTeams(item, guide) {
  if (item.ownerTeamCode !== SHARED_OWNER) return [item.ownerTeamCode]
  return strings(guide ? guide.sharedWithTeamCodes : item.sharedWithTeamCodes)
}

/**
 * `facts`: { responsibleEmail, responsibleActive, teams, admins: { [teamCode]: string[] } }. The responsible person
 * handles only while they are still a user in a handling team (`responsibleActive`), the same check as for `notifies`.
 */
function canHandle(person, facts) {
  return person.creator || (facts.responsibleActive === true && Boolean(facts.responsibleEmail) && same(facts.responsibleEmail, person.email)) || leadsAny(person, facts)
}

/**
 * The responsible person when they are still a user in the team; otherwise the team's Guide Admins and managers.
 * Creator rights do not count here: the creator is notified only as a real Guide Admin or manager
 * (`roleManager` from the home team's `users`, `memberTeamCodes` from the hubs the auth actor lists).
 */
function notifies(person, facts) {
  if (facts.responsibleActive) return same(facts.responsibleEmail, person.email)
  return leadsAny({ ...person, creator: false, homeManager: person.roleManager, teamCodes: person.memberTeamCodes }, facts)
}

/** `canReviewGuideRequest` in src/lib/guideReview.ts: Guide Admins and managers review; a Guide Admin may not approve their own request. */
function canApprove(person, request, teamCode, admins) {
  return managerIn(person, teamCode) || (guideAdminIn(person, admins, teamCode) && !same(request.submittedBy, person.email))
}

/**
 * What a report in review becomes, given its review request (undefined when it is gone). Returns null when nothing changes.
 * A request back in draft or sent back stays the same request, so the report stays in review until it is approved.
 */
function reconcile(item, request, at) {
  if (item.status !== 'in-review') return null
  if (!request || request.guideId !== item.guideId || request.status === 'withdrawn') {
    const { reviewRequestId, reviewTeamCode, ...rest } = item
    return { ...rest, status: 'open' }
  }
  if (request.status !== 'approved') return null
  const reviewer = looksLikeEmail(request.reviewedBy) ? normalize(request.reviewedBy) : ''
  return { ...item, status: 'fixed', resolvedAt: timestamp(request.reviewedAt) || at, ...(reviewer ? { resolvedBy: reviewer } : {}) }
}

/** An ISO string for a valid timestamp (milliseconds, as `GuideReviewRequest.reviewedAt`, or a date string); otherwise ''. */
function timestamp(value) {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Date.parse(value) : NaN
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

/** Drops closed reports decided more than 180 days ago. */
function prune(items, nowMs) {
  const cutoff = nowMs - CLOSED_KEEP_DAYS * DAY
  return items.filter(item => OPEN.includes(item.status) || !(Date.parse(item.resolvedAt) < cutoff))
}

module.exports = { SHARED_OWNER, OPEN, DAY, FROM, list, normalize, same, strings, looksLikeEmail, findUser, isHomeManager, handlerTeams, canHandle, notifies, canApprove, reconcile, prune }
