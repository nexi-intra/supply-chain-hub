import type { Language } from './translations'
import type { NavigationTarget } from './appNavigation'
import { getReviewStatus, type Guide, type GuideReviewRequest } from './guideTypes'
import type { ImprovementCase, ImprovementNotification } from './improvements'
import { HIGH_FIVE_TARGET, type HighFiveReceived } from './highFives'
import { HIGH_FIVE_LABELS } from './highFivesLabels'
import type { MultiplayerGameEntry, MultiplayerNotification } from './multiplayer'
import { MULTIPLAYER_LABELS } from './multiplayerLabels'
import { multiplayerActorName, multiplayerNotificationGameType, multiplayerNotificationTarget } from './multiplayerNotifications'
import type { PersonalTodo } from './personalTodos'
import { todoDueStatus } from './todoDueDates'
import type { BirthdayEntry, Email, GuideAccessRequest, VacationEntry } from './types'
import { isActiveAccessRow } from './libraryAccess'
import type { LibraryKind } from './libraryConfig'
import type { GuideFeedback, HandledGuideFeedback } from './guideFeedback'
import type { LinksSnapshot } from './links'
import { danishTime, type NisseFind } from './nisse'
import type { Project } from '@/views/ProjectBoard'
import type { CountNotice } from '@/types/warehouse'

export interface NotebookNotification {
  id: string
  type: 'note-edited'
  noteId: string
  noteTitle: string
  editedByName: string
  originalCreator: string
  timestamp: string
  read: boolean
}

export type HubNotificationKind =
  | 'email' | 'note' | 'improvement' | 'multiplayer' | 'high-five' | 'vacation' | 'guide' | 'guide-review' | 'birthday' | 'todo' |   'link' | 'nisse' | 'count' | 'access' | 'feedback'
/** How a module learns that its notification was read, when the module keeps its own read state. */
export type HubNotificationAck =
  | { source: 'improvement'; caseId: string; notificationId: string }
  | { source: 'multiplayer'; notificationId: string }
  | { source: 'high-five'; notificationId: string }
  | { source: 'note'; notificationId: string }

/** One "needs your attention" entry; `id` is stable per occurrence and shared by the bell and Windows notifications. */
export interface HubNotificationItem {
  id: string
  kind: HubNotificationKind
  iconColor: string
  title: string
  subtitle: string
  timestamp: number
  target: NavigationTarget
  ack?: HubNotificationAck
}

export const DISMISSED_NOTIFICATIONS_LIMIT = 500

export const dismissedNotificationsKey = (userEmail: string) => `hub-notifications-dismissed-${userEmail}`

/** The dismissed ids with `ids` added last (no duplicates), keeping only the newest `DISMISSED_NOTIFICATIONS_LIMIT`. */
export function withDismissed(current: readonly string[] | undefined, ids: readonly string[]): string[] {
  const added = new Set(ids)
  const kept = (current || []).filter(id => !added.has(id))
  return [...kept, ...added].slice(-DISMISSED_NOTIFICATIONS_LIMIT)
}

export interface HubNotificationInput {
  userEmail: string
  language: Language
  now: number
  isAdminOrManager: boolean
  isGuideReviewer: boolean
  emails: readonly Email[] | undefined
  notebookNotifications: readonly NotebookNotification[] | undefined
  birthdays: readonly BirthdayEntry[] | undefined
  vacations: readonly VacationEntry[] | undefined
  guides: readonly Guide[] | undefined
  guideReviewRequests: readonly GuideReviewRequest[] | undefined
  /** Vacation requests the manager already saw in Manager Panel. */
  seenVacationRequestIds: readonly string[] | undefined
  personalTodos: readonly PersonalTodo[] | undefined
  projects: readonly Project[] | undefined
  improvementNotifications: ReadonlyArray<{ entry: ImprovementCase; notification: ImprovementNotification }>
  multiplayerNotifications: readonly MultiplayerNotification[]
  multiplayerGames: readonly MultiplayerGameEntry[]
  /** Unread high-fives the user received. */
  highFives: readonly HighFiveReceived[]
  /** Link Library: what waits for this manager, and the user's own links a manager has decided on. */
  links?: LinksSnapshot | null
  /** Nisse finds this season (the creator only). */
  nisseFinds?: readonly NisseFind[]
  /** Optælling: join requests, materials sent for approval and the answers, for this user (Lagerstyring hubs only). */
  countNotifications?: readonly CountNotice[]
  /** The active team's guide and article access requests (used for managers only). */
  accessRequests?: { guides: readonly GuideAccessRequest[]; knowledge: readonly GuideAccessRequest[] }
  /** Access requests in other teams' libraries, with the team that owns them; only the user's own are shown. */
  myAccessDecisions?: ReadonlyArray<{ kind: LibraryKind; teamCode: string; request: GuideAccessRequest }>
  /** Guide feedback: reports the user may handle, and the user's own reports. */
  guideFeedback?: { toHandle: readonly HandledGuideFeedback[]; mine: readonly GuideFeedback[] }
}

/** Local text per language; sv is always present wherever fi is. */
const pick = (language: Language, text: { da: string; en: string; fi: string; sv: string }) =>
  language === 'da' ? text.da : language === 'fi' ? text.fi : language === 'sv' ? text.sv : text.en

export function buildHubNotificationItems(input: HubNotificationInput): HubNotificationItem[] {
  const { userEmail, language, now } = input
  const result: HubNotificationItem[] = []

  for (const e of (input.emails || []).filter(mail => mail.to === userEmail && !mail.read && !mail.folderId)) {
    result.push({
      id: `email-${e.id}`,
      kind: 'email',
      iconColor: 'text-primary',
      title: e.subject,
      subtitle: pick(language, { da: `Fra ${e.from}`, en: `From ${e.from}`, fi: `${e.from}:stä`, sv: `Från ${e.from}` }),
      timestamp: e.timestamp,
      target: { view: 'email' },
    })
  }

  for (const n of (input.notebookNotifications || []).filter(note => !note.read && note.originalCreator === userEmail)) {
    result.push({
      id: `note-${n.id}`,
      kind: 'note',
      iconColor: 'text-accent',
      title: n.noteTitle,
      subtitle: pick(language, {
        da: `${n.editedByName} redigerede noten`,
        en: `${n.editedByName} edited the note`,
        fi: `${n.editedByName} muokattu viesti`,
        sv: `${n.editedByName} redigerade anteckningen`,
      }),
      timestamp: new Date(n.timestamp).getTime(),
      target: { view: 'notebook' },
      ack: { source: 'note', notificationId: n.id },
    })
  }

  for (const { entry, notification } of input.improvementNotifications) {
    result.push({
      id: `improvement-${notification.id}`,
      kind: 'improvement',
      iconColor: 'text-amber-500',
      title: entry.title,
      subtitle: notification.message,
      timestamp: Date.parse(notification.createdAt) || now,
      target: { view: 'improvements', params: { itemId: entry.id } },
      ack: { source: 'improvement', caseId: entry.id, notificationId: notification.id },
    })
  }

  const labels = MULTIPLAYER_LABELS[language]
  for (const notification of input.multiplayerNotifications) {
    const gameType = multiplayerNotificationGameType(input.multiplayerGames, notification)
    result.push({
      id: `multiplayer-${notification.id}`,
      kind: 'multiplayer',
      iconColor: 'text-emerald-600',
      title: labels.gameNames[gameType],
      subtitle: labels.notifications[notification.type](multiplayerActorName(input.multiplayerGames, notification), gameType),
      timestamp: Date.parse(notification.createdAt) || now,
      target: multiplayerNotificationTarget(notification),
      ack: { source: 'multiplayer', notificationId: notification.id },
    })
  }

  const highFiveLabels = HIGH_FIVE_LABELS[language]
  for (const highFive of input.highFives) {
    result.push({
      id: `high-five-${highFive.id}`,
      kind: 'high-five',
      iconColor: 'text-amber-500',
      title: highFiveLabels.notification(highFive.senderName, highFive.emoji),
      subtitle: highFive.message,
      timestamp: Date.parse(highFive.at) || now,
      target: HIGH_FIVE_TARGET,
      ack: { source: 'high-five', notificationId: highFive.id },
    })
  }

  // Nisselegen: only the organisers receive finds (main returns them to them alone) – they hand out the chocolate.
  for (const find of input.nisseFinds || []) {
    result.push({
      id: `nisse-${find.teamId}-${find.date}`,
      kind: 'nisse',
      iconColor: 'text-red-600',
      title: pick(language, { da: `🎅 ${find.name} fandt nissen`, en: `🎅 ${find.name} found the elf`, fi: `🎅 ${find.name} löysi tontun`, sv: `🎅 ${find.name} hittade tomten` }),
      subtitle: `${find.teamName} · ${pick(language, { da: 'kl.', en: 'at', fi: 'klo', sv: 'kl.' })} ${danishTime(find.at)}`,
      timestamp: Date.parse(find.at) || now,
      target: { view: 'hub' },
    })
  }

  // Optælling: what waits for this user in the team's open counts; a click opens the count on the tab where it is handled.
  for (const notice of input.countNotifications || []) {
    const name = notice.name || pick(language, { da: 'En kollega', en: 'A colleague', fi: 'Kollega', sv: 'En kollega' })
    const title = `${pick(language, { da: 'Optælling', en: 'Stock count', fi: 'Inventointi', sv: 'Inventering' })} · ${notice.countName}`
    const target = (tab: string): NavigationTarget => ({ view: 'warehouse', params: { tab, itemId: notice.countId } })
    if (notice.type === 'join-request') {
      result.push({
        id: `count-join-${notice.countId}-${notice.email}-${notice.at}`, kind: 'count', iconColor: 'text-amber-600', title,
        subtitle: pick(language, { da: `${name} anmoder om at deltage`, en: `${name} asks to join`, fi: `${name} pyytää päästä mukaan`, sv: `${name} ber om att få delta` }),
        timestamp: notice.at || now, target: target('count-members'),
      })
    } else if (notice.type === 'submitted') {
      const diff = notice.diff ? ` (${pick(language, { da: 'difference', en: 'difference', fi: 'erotus', sv: 'differens' })} ${notice.diff > 0 ? '+' : ''}${notice.diff})` : ''
      result.push({
        id: `count-submitted-${notice.countId}-${notice.material}-${notice.at}`, kind: 'count', iconColor: 'text-amber-600', title,
        subtitle: pick(language, { da: `${name} har sendt ${notice.material} til godkendelse${diff}`, en: `${name} sent ${notice.material} for approval${diff}`, fi: `${name} lähetti ${notice.material} hyväksyttäväksi${diff}`, sv: `${name} har skickat ${notice.material} för godkännande${diff}` }),
        timestamp: notice.at || now, target: target('count-approval'),
      })
    } else if (notice.type === 'join-decided') {
      result.push({
        id: `count-joined-${notice.countId}-${notice.at}`, kind: 'count', iconColor: notice.approved ? 'text-ok' : 'text-destructive', title,
        subtitle: notice.approved
          ? pick(language, { da: `${name} har godkendt dig som deltager`, en: `${name} approved you as a participant`, fi: `${name} hyväksyi sinut osallistujaksi`, sv: `${name} har godkänt dig som deltagare` })
          : pick(language, { da: `${name} har afvist din anmodning om at deltage`, en: `${name} rejected your request to join`, fi: `${name} hylkäsi pyyntösi päästä mukaan`, sv: `${name} har avvisat din begäran om att delta` }),
        timestamp: notice.at || now, target: target('count'),
      })
    } else {
      const comment = notice.comment ? `: ${notice.comment}` : ''
      result.push({
        id: `count-returned-${notice.countId}-${notice.material}-${notice.at}`, kind: 'count', iconColor: 'text-destructive', title,
        subtitle: pick(language, { da: `${name} har sendt ${notice.material} tilbage${comment}`, en: `${name} sent ${notice.material} back${comment}`, fi: `${name} palautti ${notice.material}${comment}`, sv: `${name} har skickat tillbaka ${notice.material}${comment}` }),
        timestamp: notice.at || now, target: target('count-approval'),
      })
    }
  }

  if (input.isAdminOrManager) {
    const seenIds = input.seenVacationRequestIds || []
    for (const v of (input.vacations || []).filter(entry => entry.status === 'pending' && !seenIds.includes(entry.id))) {
      result.push({
        id: `vacation-${v.id}`,
        kind: 'vacation',
        iconColor: 'text-amber-600',
        title: pick(language, { da: 'Afventende ferieanmodning', en: 'Pending vacation request', fi: 'Odotetaan lomapyyntöä', sv: 'Väntande semesteransökan' }),
        subtitle: v.userEmail,
        timestamp: new Date(v.startDate).getTime() || now,
        target: { view: 'manager', params: { tab: 'vacation-requests' } },
      })
    }

    for (const kind of ['guides', 'knowledge'] as const) {
      for (const request of (input.accessRequests?.[kind] || []).filter(entry => entry.status === 'pending')) {
        const name = request.requestingUserName || request.requestingUserEmail
        const team = request.requestingTeamCode
        const who = request.scope === 'team'
          ? pick(language, { da: `Hele ${team}, sendt af ${name}`, en: `All of ${team}, sent by ${name}`, fi: `Koko ${team}, lähettäjä ${name}`, sv: `Hela ${team}, skickad av ${name}` })
          : name
        result.push({
          id: `access-request-${kind}-${request.id}`,
          kind: 'access',
          iconColor: 'text-amber-600',
          title: kind === 'knowledge'
            ? pick(language, { da: 'Anmodning om adgang til en artikel', en: 'Request for access to an article', fi: 'Pyyntö päästä artikkeliin', sv: 'Begäran om åtkomst till en artikel' })
            : pick(language, { da: 'Anmodning om adgang til en guide', en: 'Request for access to a guide', fi: 'Pyyntö päästä oppaaseen', sv: 'Begäran om åtkomst till en guide' }),
          subtitle: `${request.guideTitle} · ${who}`,
          timestamp: Date.parse(request.requestedAt) || now,
          target: { view: 'manager', params: { tab: 'guide-access' } },
        })
      }
    }
  }

  // Decisions on the user's own access requests (personal or team) from the last 14 days, like links.
  const me = userEmail.trim().toLowerCase()
  for (const { kind, teamCode, request } of input.myAccessDecisions || []) {
    const { status } = request
    if (status !== 'approved' && status !== 'rejected' && status !== 'revoked') continue
    if (String(request.requestingUserEmail || '').trim().toLowerCase() !== me) continue
    const decidedAt = Date.parse((status === 'revoked' ? request.revokedAt : request.reviewedAt) || '')
    if (!Number.isFinite(decidedAt) || now - decidedAt >= 14 * 24 * 3600 * 1000) continue
    if (status === 'approved' && !isActiveAccessRow(request, now)) continue
    const title = `«${request.guideTitle}»`
    const view = kind === 'knowledge' ? 'knowledge' : 'guides'
    const library = kind === 'knowledge'
      ? 'Knowledge Base'
      : pick(language, { da: 'Guide Bibliotek', en: 'Guide Library', fi: 'Opaskirjasto', sv: 'Guidebibliotek' })
    result.push({
      id: `access-decided-${request.id}-${status}`,
      kind: 'access',
      iconColor: status === 'approved' ? 'text-ok' : 'text-destructive',
      title: status === 'approved'
        ? request.scope === 'team'
          ? pick(language, { da: `Dit team har fået adgang til ${title}`, en: `Your team now has access to ${title}`, fi: `Tiimisi sai pääsyn kohteeseen ${title}`, sv: `Ditt team har fått åtkomst till ${title}` })
          : pick(language, { da: `Du har fået adgang til ${title}`, en: `You now have access to ${title}`, fi: `Sait pääsyn kohteeseen ${title}`, sv: `Du har fått åtkomst till ${title}` })
        : status === 'rejected'
          ? pick(language, { da: `Din anmodning om ${title} blev afvist`, en: `Your request for ${title} was rejected`, fi: `Pyyntösi kohteeseen ${title} hylättiin`, sv: `Din begäran om ${title} avvisades` })
          : pick(language, { da: `Adgangen til ${title} er fjernet`, en: `Access to ${title} was removed`, fi: `Pääsy kohteeseen ${title} poistettiin`, sv: `Åtkomsten till ${title} har tagits bort` }),
      subtitle: `${library} · ${teamCode}`,
      timestamp: decidedAt,
      target: status === 'approved' ? { view, params: { itemId: request.guideId } } : { view },
    })
  }

  // Guide feedback: open reports for the person who gets the notification, and decisions on the user's own reports.
  const libraryName = (library: GuideFeedback['library']) => library === 'knowledge'
    ? 'Knowledge Base'
    : pick(language, { da: 'Guide Bibliotek', en: 'Guide Library', fi: 'Opaskirjasto', sv: 'Guidebibliotek' })
  for (const item of input.guideFeedback?.toHandle || []) {
    if (item.status !== 'open' || !item.notify) continue
    const title = `«${item.guideTitle}»`
    const quote = item.quote && item.quote.length > 60 ? `${item.quote.slice(0, 59)}…` : item.quote
    const where = item.stepNumber
      ? pick(language, { da: `Trin ${item.stepNumber}`, en: `Step ${item.stepNumber}`, fi: `Vaihe ${item.stepNumber}`, sv: `Steg ${item.stepNumber}` })
      : quote ? `«${quote}»` : ''
    const reporter = item.reporterName || item.reporterEmail
    result.push({
      id: `feedback-${item.id}`,
      kind: 'feedback',
      iconColor: item.type === 'suggestion' ? 'text-primary' : 'text-amber-600',
      title: item.type === 'suggestion'
        ? pick(language, { da: `Forslag til ${title}`, en: `Suggestion for ${title}`, fi: `Muutosehdotus: ${title}`, sv: `Förslag till ${title}` })
        : pick(language, { da: `Fejlmelding på ${title}`, en: `Error report on ${title}`, fi: `Virheilmoitus: ${title}`, sv: `Felanmälan om ${title}` }),
      subtitle: where ? `${reporter} · ${where}` : reporter,
      timestamp: Date.parse(item.createdAt) || now,
      target: { view: item.library === 'knowledge' ? 'knowledge' : 'guides', params: { tab: 'review' } },
    })
  }
  for (const item of input.guideFeedback?.mine || []) {
    const { status } = item
    if (status !== 'fixed' && status !== 'rejected') continue
    const resolvedAt = Date.parse(item.resolvedAt || '')
    if (!Number.isFinite(resolvedAt) || now - resolvedAt >= 14 * 24 * 3600 * 1000) continue
    const title = `«${item.guideTitle}»`
    const suggestion = item.type === 'suggestion'
    result.push({
      id: `feedback-decided-${item.id}-${status}`,
      kind: 'feedback',
      iconColor: status === 'fixed' ? 'text-ok' : 'text-destructive',
      title: status === 'fixed'
        ? suggestion
          ? pick(language, { da: `Dit forslag til ${title} er gennemført`, en: `Your suggestion for ${title} was adopted`, fi: `Ehdotuksesi kohteeseen ${title} toteutettiin`, sv: `Ditt förslag till ${title} har genomförts` })
          : pick(language, { da: `Din fejlmelding på ${title} er rettet`, en: `Your error report on ${title} was fixed`, fi: `Virheilmoituksesi kohteesta ${title} korjattiin`, sv: `Din felanmälan om ${title} har åtgärdats` })
        : suggestion
          ? pick(language, { da: `Dit forslag til ${title} blev afvist`, en: `Your suggestion for ${title} was rejected`, fi: `Ehdotuksesi kohteeseen ${title} hylättiin`, sv: `Ditt förslag till ${title} avvisades` })
          : pick(language, { da: `Din fejlmelding på ${title} blev afvist`, en: `Your error report on ${title} was rejected`, fi: `Virheilmoituksesi kohteesta ${title} hylättiin`, sv: `Din felanmälan om ${title} avvisades` }),
      subtitle: status === 'rejected' && item.rejectReason
        ? `${pick(language, { da: 'Begrundelse', en: 'Reason', fi: 'Perustelu', sv: 'Motivering' })}: ${item.rejectReason}`
        : libraryName(item.library),
      timestamp: resolvedAt,
      target: { view: item.library === 'knowledge' ? 'knowledge' : 'guides', params: { itemId: item.guideId } },
    })
  }

  for (const g of (input.guides || []).filter(guide => getReviewStatus(guide, now) === 'overdue')) {
    result.push({
      id: `guide-${g.id}-${g.nextReviewAt ?? 0}`,
      kind: 'guide',
      iconColor: 'text-destructive',
      title: pick(language, { da: 'Guide skal revideres', en: 'Guide needs review', fi: 'Opastarvekatsaus', sv: 'Guiden behöver granskas' }),
      subtitle: g.title,
      timestamp: g.nextReviewAt || now,
      target: { view: 'guides', params: { search: g.title } },
    })
  }

  const pendingGuideReviews = input.isGuideReviewer ? (input.guideReviewRequests || []).filter(request => request.status === 'pending') : []
  if (pendingGuideReviews.length > 0) {
    const count = pendingGuideReviews.length
    const latest = Math.max(...pendingGuideReviews.map(request => request.submittedAt))
    result.push({
      id: `guide-review-queue-${latest}`,
      kind: 'guide-review',
      iconColor: 'text-amber-600',
      title: pick(language, { da: 'Guides afventer review', en: 'Guides awaiting review', fi: 'Oppaita odottaa tarkistusta', sv: 'Guider väntar på granskning' }),
      subtitle: pick(language, {
        da: `${count} ${count === 1 ? 'guide' : 'guides'} i køen`,
        en: `${count} ${count === 1 ? 'guide' : 'guides'} in the queue`,
        fi: `${count} ${count === 1 ? 'opas' : 'opasta'} jonossa`,
        sv: `${count} ${count === 1 ? 'guide' : 'guider'} i kön`,
      }),
      timestamp: latest,
      target: { view: 'guides', params: { tab: 'review' } },
    })
  }

  const isoDate = new Date(now).toISOString()
  const todayKey = isoDate.slice(5, 10)
  for (const b of (input.birthdays || []).filter(entry => entry.birthday === todayKey)) {
    result.push({
      id: `birthday-${b.email}-${isoDate.slice(0, 10)}`,
      kind: 'birthday',
      iconColor: 'text-pink-500',
      title: pick(language, {
        da: `${b.fullName} har fødselsdag i dag!`,
        en: `${b.fullName}'s birthday today!`,
        fi: `${b.fullName}:n syntymäpäivä tänään!`,
        sv: `${b.fullName} fyller år idag!`,
      }),
      subtitle: pick(language, { da: 'Husk et tillykke 🎉', en: "Don't forget to say congrats 🎉", fi: 'Muista onnitella', sv: 'Glöm inte att gratulera 🎉' }),
      timestamp: now,
      target: { view: 'calendar' },
    })
  }

  // Due-date items: only to-dos that are really the user's own (personal, or a team to-do they are on or created).
  const nowDate = new Date(now)
  for (const todo of input.personalTodos || []) {
    if (todo.kind === 'event') continue
    const completed = (todo.status ?? (todo.done ? 'completed' : 'open')) === 'completed'
    const status = todoDueStatus(todo.dueDate, completed, nowDate)
    if (status !== 'overdue' && status !== 'today') continue
    const overdue = status === 'overdue'
    result.push({
      id: `todo-personal-${todo.id}-${status}`,
      kind: 'todo',
      iconColor: overdue ? 'text-destructive' : 'text-amber-600',
      title: todo.title,
      subtitle: overdue
        ? pick(language, { da: 'To-do er overskredet', en: 'To-do is overdue', fi: 'To-do on myöhässä', sv: 'Att göra-uppgiften är försenad' })
        : pick(language, { da: 'To-do forfalder i dag', en: 'To-do is due today', fi: 'To-don määräaika on tänään', sv: 'Att göra-uppgiften förfaller idag' }),
      timestamp: new Date(todo.dueDate!).getTime() || now,
      target: { view: 'projects', params: { tab: 'personal' } },
    })
  }

  for (const project of input.projects || []) {
    const isRelevant = project.createdBy === userEmail || (project.teamMembers || []).some(member => member.email === userEmail)
    if (!isRelevant) continue
    const status = todoDueStatus(project.dueDate, project.status === 'completed', nowDate)
    if (status !== 'overdue' && status !== 'today') continue
    const overdue = status === 'overdue'
    result.push({
      id: `todo-team-${project.id}-${status}`,
      kind: 'todo',
      iconColor: overdue ? 'text-destructive' : 'text-amber-600',
      title: project.title,
      subtitle: overdue
        ? pick(language, { da: 'Team to-do er overskredet', en: 'Team to-do is overdue', fi: 'Tiimin to-do on myöhässä', sv: 'Teamets att göra-uppgift är försenad' })
        : pick(language, { da: 'Team to-do forfalder i dag', en: 'Team to-do is due today', fi: 'Tiimin to-don määräaika on tänään', sv: 'Teamets att göra-uppgift förfaller idag' }),
      timestamp: new Date(project.dueDate!).getTime() || now,
      target: { view: 'projects', params: { tab: 'team' } },
    })
  }

  if (input.links) {
    const review = { view: 'links' as const, params: { tab: 'review' } }
    const at = (value: string | null | undefined) => (value ? Date.parse(value) : NaN) || now
    for (const link of input.links.review.pending) {
      result.push({
        id: `link-pending-${link.id}`, kind: 'link', iconColor: 'text-attention', title: link.title,
        subtitle: pick(language, { da: `${link.createdByName} venter på godkendelse af et link`, en: `${link.createdByName} is waiting for a link to be approved`, fi: `${link.createdByName} odottaa linkin hyväksyntää`, sv: `${link.createdByName} väntar på att en länk godkänns` }),
        timestamp: at(link.createdAt), target: review,
      })
    }
    for (const suggestion of input.links.review.suggestions) {
      result.push({
        id: `link-suggestion-${suggestion.id}`, kind: 'link', iconColor: 'text-primary', title: suggestion.linkTitle,
        subtitle: pick(language, { da: `${suggestion.byName} har foreslået en ændring`, en: `${suggestion.byName} suggested a change`, fi: `${suggestion.byName} ehdotti muutosta`, sv: `${suggestion.byName} föreslog en ändring` }),
        timestamp: at(suggestion.at), target: review,
      })
    }
    for (const report of input.links.review.reports) {
      result.push({
        id: `link-report-${report.id}`, kind: 'link', iconColor: report.reason === 'suspicious' ? 'text-destructive' : 'text-attention', title: report.linkTitle,
        subtitle: pick(language, { da: `${report.byName} har rapporteret linket`, en: `${report.byName} reported the link`, fi: `${report.byName} ilmoitti linkistä`, sv: `${report.byName} rapporterade länken` }),
        timestamp: at(report.at), target: review,
      })
    }
    const recent = (value: string | null | undefined) => now - at(value) < 14 * 24 * 3600 * 1000
    for (const link of input.links.links.filter(entry => entry.mine && entry.reviewedByOther && entry.reviewedAt && entry.status !== 'pending' && recent(entry.reviewedAt))) {
      const approved = link.status === 'approved'
      result.push({
        id: `link-reviewed-${link.id}-${link.reviewedAt}`, kind: 'link', iconColor: approved ? 'text-ok' : 'text-destructive', title: link.title,
        subtitle: approved
          ? pick(language, { da: 'Dit link er godkendt', en: 'Your link was approved', fi: 'Linkkisi hyväksyttiin', sv: 'Din länk har godkänts' })
          : pick(language, { da: 'Dit link blev afvist', en: 'Your link was rejected', fi: 'Linkkisi hylättiin', sv: 'Din länk avvisades' }),
        timestamp: at(link.reviewedAt), target: { view: 'links', params: { itemId: link.id } },
      })
    }
  }

  return result.sort((a, b) => b.timestamp - a.timestamp)
}

export interface NotificationDiffState {
  known: ReadonlySet<string>
  baselined: boolean
}

export interface NotificationDiff<T extends { id: string }> {
  state: NotificationDiffState
  fresh: T[]
}

/**
 * Splits `items` into those that appeared since the last call. Everything seen before the baseline is
 * ready is only remembered, so the notifications that exist at sign-in are never reported as new.
 */
export function diffNotifications<T extends { id: string }>(state: NotificationDiffState, items: readonly T[], baselineReady: boolean): NotificationDiff<T> {
  const known = new Set(state.known)
  const fresh = state.baselined ? items.filter(item => !known.has(item.id)) : []
  for (const item of items) known.add(item.id)
  return { state: { known, baselined: state.baselined || baselineReady }, fresh }
}
