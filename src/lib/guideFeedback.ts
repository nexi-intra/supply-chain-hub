// Guide feedback in the renderer: the types main returns (electron/guideFeedback.cjs), the bridge on `window`
// and the same input checks main makes, so the report form can tell what is missing before it sends.
import type { Language } from './translations'
import type { GuideReviewRequest } from './guideTypes'
import { isOpenGuideReview } from './guideReview'

export type FeedbackType = 'wrong' | 'unclear' | 'suggestion'
export type FeedbackStatus = 'open' | 'in-review' | 'fixed' | 'rejected'
export type FeedbackLibrary = 'guides' | 'knowledge'

/** One report as main stores and returns it (key `guide-feedback` in `_shared`). */
export interface GuideFeedback {
  id: string
  library: FeedbackLibrary
  /** The team's folderName, or '_shared' for a shared guide. */
  ownerTeamCode: string
  sharedWithTeamCodes?: string[]
  guideId: string
  /** The title when the report was made. */
  guideTitle: string
  guideVersion?: string
  stepId?: string
  /** For display, e.g. "1.2". */
  stepNumber?: string
  /** The step's text when the report was made. */
  stepText?: string
  /** Word guides: the quoted sentence. */
  quote?: string
  type: FeedbackType
  comment: string
  /** Only on a suggestion. */
  proposedText?: string
  reporterEmail: string
  reporterName: string
  reporterTeamCode: string
  createdAt: string
  status: FeedbackStatus
  reviewRequestId?: string
  /** The team whose review requests hold `reviewRequestId`. */
  reviewTeamCode?: string
  resolvedBy?: string
  resolvedAt?: string
  rejectReason?: string
}

/** A report the user may handle; `notify` is true when the user is the one who gets the notification. */
export interface HandledGuideFeedback extends GuideFeedback {
  notify: boolean
}

export interface GuideFeedbackSnapshot {
  toHandle: HandledGuideFeedback[]
  /** The user's own reports; closed ones for 30 days. */
  mine: GuideFeedback[]
}

/** The create command names the report type `feedbackType`: `type` is the command itself. */
export type GuideFeedbackCommand =
  | { operationId: string; type: 'create'; library: FeedbackLibrary; ownerTeamCode: string; guideId: string; stepId?: string; quote?: string; feedbackType: FeedbackType; comment: string; proposedText?: string }
  | { operationId: string; type: 'start-fix'; feedbackId: string; reviewRequestId: string; reviewTeamCode: string }
  | { operationId: string; type: 'reject'; feedbackId: string; reason: string }
  | { operationId: string; type: 'mark-fixed'; feedbackId: string }
  | { operationId: string; type: 'reopen'; feedbackId: string }

/** A command without its operation id (added when it is sent). */
export type GuideFeedbackCommandInput = { [K in GuideFeedbackCommand['type']]: Omit<Extract<GuideFeedbackCommand, { type: K }>, 'operationId'> }[GuideFeedbackCommand['type']]

export interface GuideFeedbackApi {
  snapshot(): Promise<GuideFeedbackSnapshot>
  command(command: GuideFeedbackCommand): Promise<GuideFeedback>
  onChanged(callback: () => void): () => void
}

declare global {
  interface Window {
    electronGuideFeedback?: GuideFeedbackApi
  }
}

export const FEEDBACK_TEXT_LIMIT = 2000
// Same as UNSAFE_TEXT in electron/guideFeedback.cjs: line breaks and tabs are allowed, other control and direction characters are not.
// eslint-disable-next-line no-control-regex
const UNSAFE_TEXT = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/

/** What the report form holds; `wordGuide` is the guide's `preserveWordLayout`. */
export interface FeedbackDraft {
  wordGuide: boolean
  feedbackType: FeedbackType
  stepId?: string
  quote?: string
  comment?: string
  proposedText?: string
}

export type FeedbackInputCheck = { ok: true } | { ok: false; field: 'comment' | 'proposedText' | 'quote' | 'step' }

/** The checks main's normalizeCommand and locate make on a new report, on the same trimmed text. */
export function validateFeedbackInput(input: FeedbackDraft): FeedbackInputCheck {
  const bad = (value: string | undefined) => value !== undefined && (UNSAFE_TEXT.test(value) || value.trim().length > FEEDBACK_TEXT_LIMIT)
  const filled = (value: string | undefined) => !!value?.trim()
  if (bad(input.quote) || input.wordGuide !== filled(input.quote)) return { ok: false, field: 'quote' }
  if (input.wordGuide ? !!input.stepId : !input.stepId) return { ok: false, field: 'step' }
  if (bad(input.comment)) return { ok: false, field: 'comment' }
  if (bad(input.proposedText) || (filled(input.proposedText) && input.feedbackType !== 'suggestion')) return { ok: false, field: 'proposedText' }
  if (!filled(input.comment) && !filled(input.proposedText)) return { ok: false, field: 'comment' }
  return { ok: true }
}

/** Where a report from the viewer goes; without it the viewer offers no way to report. */
export interface GuideFeedbackTarget {
  library: FeedbackLibrary
  ownerTeamCode: string
  /** Shown in the form as "Sendes til <recipientLabel>". */
  recipientLabel: string
}

/** The team that owns the open guide: '_shared' for a shared guide, the other team for its guide, else the active team. */
export function feedbackOwnerTeamCode(guide: { sharedWithTeamCodes?: string[] }, viewTeamCode: string | null | undefined, currentTeamCode: string | undefined): string | undefined {
  if ((guide.sharedWithTeamCodes?.length || 0) > 0) return '_shared'
  return viewTeamCode || currentTeamCode || undefined
}

/** The generic recipients, used when the responsible person is not a user in the active team. */
export const FEEDBACK_RECIPIENT_LABELS: Record<Language, { responsible: string; admins: string }> = {
  da: { responsible: 'guidens ansvarlige', admins: 'teamets Guide Admins og managere' },
  en: { responsible: 'the person responsible for the guide', admins: "the team's Guide Admins and managers" },
  fi: { responsible: 'oppaan vastuuhenkilö', admins: 'tiimin Guide Adminit ja esihenkilöt' },
  sv: { responsible: 'den ansvariga för guiden', admins: 'teamets Guide Admins och chefer' },
}

/** The responsible person's name when they are a user in the active team; otherwise the generic recipient. */
export function feedbackRecipientLabel(responsibleEmail: string | undefined, users: Record<string, { fullName?: string }> | undefined, labels: { responsible: string; admins: string }): string {
  const email = responsibleEmail?.trim().toLowerCase()
  if (!email) return labels.admins
  const found = Object.entries(users || {}).find(([key]) => key.trim().toLowerCase() === email)
  if (!found) return labels.responsible
  return found[1]?.fullName?.trim() || found[0]
}

/** The FEEDBACK_* code in an error from main ("Error invoking remote method '…': Error: FEEDBACK_LIMIT: …"). */
export function feedbackErrorCode(error: unknown): string | null {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return text.match(/\bFEEDBACK_[A-Z_]+/)?.[0] ?? null
}

export const REJECT_REASON_LIMIT = 500

/** The check main makes on a reject reason: 1 to 500 characters once trimmed, without control or direction characters. */
export function isValidRejectReason(reason: string): boolean {
  const trimmed = reason.trim()
  return trimmed.length > 0 && trimmed.length <= REJECT_REASON_LIMIT && !UNSAFE_TEXT.test(reason)
}

export interface FeedbackQueueGroup<T extends GuideFeedback = GuideFeedback> {
  guideId: string
  /** The title stored with the newest report, so a renamed or deleted guide still has a name. */
  guideTitle: string
  items: T[]
}

const createdTime = (item: GuideFeedback) => Date.parse(item.createdAt) || 0
const queueRank = (item: GuideFeedback) => (item.status === 'open' ? 0 : 1)

/** The open and in-review reports for one library, grouped by guide. Newest first, and in-review after open. */
export function groupFeedbackForQueue<T extends GuideFeedback>(items: readonly T[], library: FeedbackLibrary): FeedbackQueueGroup<T>[] {
  const byGuide = new Map<string, T[]>()
  for (const item of items) {
    if (item.library !== library || (item.status !== 'open' && item.status !== 'in-review')) continue
    const list = byGuide.get(item.guideId)
    if (list) list.push(item)
    else byGuide.set(item.guideId, [item])
  }
  const groups = Array.from(byGuide, ([guideId, list]) => {
    const sorted = [...list].sort((a, b) => queueRank(a) - queueRank(b) || createdTime(b) - createdTime(a))
    const newest = list.reduce((latest, item) => (createdTime(item) > createdTime(latest) ? item : latest))
    return { guideId, guideTitle: newest.guideTitle, items: sorted }
  })
  // The first item is the newest open one, or the newest in-review one when the guide has no open reports.
  return groups.sort((a, b) => queueRank(a.items[0]) - queueRank(b.items[0]) || createdTime(b.items[0]) - createdTime(a.items[0]))
}

/** What "Ret guiden" does, from the guide's open review requests in the active team (`handleEditGuide` in GuideLibrary). */
export type FixPlan = { kind: 'new' } | { kind: 'existing'; request: GuideReviewRequest } | { kind: 'blocked' }

/**
 * A guide without an open review gets a new revision. The user's own draft or returned revision is continued, and the
 * reports are linked to it. Someone else's revision, one waiting for review, or a deletion blocks the fix.
 * `items` are the reports the fix starts with; the plan depends only on the review requests.
 */
export function fixPlan(guideId: string, items: readonly GuideFeedback[], reviewRequests: readonly GuideReviewRequest[], userEmail: string): FixPlan {
  const open = reviewRequests.find(request => request.guideId === guideId && isOpenGuideReview(request))
  if (!open) return { kind: 'new' }
  const own = open.submittedBy.trim().toLowerCase() === userEmail.trim().toLowerCase()
  if (own && (open.status === 'draft' || open.status === 'changes_requested') && open.action !== 'delete' && open.proposedGuide) return { kind: 'existing', request: open }
  return { kind: 'blocked' }
}

/**
 * Reports the active hub can fix (`here`): the guide belongs to the active team, or it is a shared guide shared with
 * the active team. The rest (`elsewhere`) are fixed from a hub that handles the guide; here they can only be rejected.
 * Same rule as the review team main accepts for "start-fix".
 */
export function splitFeedbackByHub<T extends GuideFeedback>(items: readonly T[], currentTeamCode: string | undefined): { here: T[]; elsewhere: T[] } {
  const here: T[] = []
  const elsewhere: T[] = []
  for (const item of items) {
    const fixable = !!currentTeamCode && (item.ownerTeamCode === currentTeamCode || (item.ownerTeamCode === '_shared' && !!item.sharedWithTeamCodes?.includes(currentTeamCode)))
    if (fixable) here.push(item)
    else elsewhere.push(item)
  }
  return { here, elsewhere }
}

/** The team or teams that own a report's guide, for "Åbn i <team>". */
export function feedbackOwnerLabel(item: Pick<GuideFeedback, 'ownerTeamCode' | 'sharedWithTeamCodes'>): string {
  if (item.ownerTeamCode === '_shared' && item.sharedWithTeamCodes?.length) return item.sharedWithTeamCodes.join(', ')
  return item.ownerTeamCode
}
