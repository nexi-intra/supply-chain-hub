// Guide feedback in the renderer: the types main returns (electron/guideFeedback.cjs), the bridge on `window`
// and the same input checks main makes, so the report form can tell what is missing before it sends.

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
