import { describe, expect, it } from 'vitest'
import { FEEDBACK_RECIPIENT_LABELS, feedbackErrorCode, feedbackOwnerLabel, feedbackOwnerTeamCode, feedbackRecipientLabel, fixPlan, groupFeedbackForQueue, isValidRejectReason, splitFeedbackByHub, validateFeedbackInput, type FeedbackDraft, type GuideFeedback } from './guideFeedback'
import type { GuideReviewRequest } from './guideTypes'

const step = (overrides: Partial<FeedbackDraft> = {}): FeedbackDraft => ({ wordGuide: false, feedbackType: 'wrong', stepId: 'step-1', comment: 'The button is called Save now', ...overrides })
const word = (overrides: Partial<FeedbackDraft> = {}): FeedbackDraft => ({ wordGuide: true, feedbackType: 'unclear', quote: 'Press the red button', comment: 'Which button?', ...overrides })

describe('validateFeedbackInput', () => {
  it('validateFeedbackInput enforces the shared limits', () => {
    const max = 'x'.repeat(2000), over = 'x'.repeat(2001)
    expect(validateFeedbackInput(step())).toEqual({ ok: true })
    expect(validateFeedbackInput(word())).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ comment: max }))).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ comment: over }))).toEqual({ ok: false, field: 'comment' })
    // Like main, the text is trimmed before it is measured and before it counts as filled in.
    expect(validateFeedbackInput(step({ comment: `  ${max}\n` }))).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ comment: '   ' }))).toEqual({ ok: false, field: 'comment' })
    expect(validateFeedbackInput(step({ comment: undefined }))).toEqual({ ok: false, field: 'comment' })

    expect(validateFeedbackInput(step({ feedbackType: 'suggestion', comment: '', proposedText: 'Press Save' }))).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ feedbackType: 'suggestion', proposedText: max }))).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ feedbackType: 'suggestion', proposedText: over }))).toEqual({ ok: false, field: 'proposedText' })
    expect(validateFeedbackInput(step({ feedbackType: 'wrong', proposedText: 'Press Save' }))).toEqual({ ok: false, field: 'proposedText' })
    expect(validateFeedbackInput(step({ feedbackType: 'unclear', proposedText: '  ' }))).toEqual({ ok: true })

    expect(validateFeedbackInput(word({ quote: max }))).toEqual({ ok: true })
    expect(validateFeedbackInput(word({ quote: over }))).toEqual({ ok: false, field: 'quote' })
    expect(validateFeedbackInput(word({ quote: ' ' }))).toEqual({ ok: false, field: 'quote' })
    expect(validateFeedbackInput(word({ stepId: 'step-1' }))).toEqual({ ok: false, field: 'step' })
    expect(validateFeedbackInput(step({ stepId: undefined }))).toEqual({ ok: false, field: 'step' })
    expect(validateFeedbackInput(step({ quote: 'Press the red button' }))).toEqual({ ok: false, field: 'quote' })

    // Control and text direction characters are refused by main, so they are refused here too. Line breaks are fine.
    expect(validateFeedbackInput(step({ comment: 'Line one\nLine two\tend' }))).toEqual({ ok: true })
    expect(validateFeedbackInput(step({ comment: 'Bad \u202e text' }))).toEqual({ ok: false, field: 'comment' })
    expect(validateFeedbackInput(word({ quote: 'Bad \u0007 quote' }))).toEqual({ ok: false, field: 'quote' })
  })
})

describe('reporting from the viewer', () => {
  it('sends a report to the team that owns the open guide', () => {
    expect(feedbackOwnerTeamCode({ sharedWithTeamCodes: ['SCT', 'TCD'] }, 'TCD', 'SCT')).toBe('_shared')
    expect(feedbackOwnerTeamCode({}, 'TCD', 'SCT')).toBe('TCD')
    expect(feedbackOwnerTeamCode({ sharedWithTeamCodes: [] }, null, 'SCT')).toBe('SCT')
    expect(feedbackOwnerTeamCode({}, null, undefined)).toBeUndefined()
  })

  it('names the responsible person only when they are a user in the active team', () => {
    const labels = FEEDBACK_RECIPIENT_LABELS.da
    const users = { 'anna@example.test': { fullName: 'Anna Berg' }, 'bo@example.test': {} }
    expect(feedbackRecipientLabel(' Anna@Example.test ', users, labels)).toBe('Anna Berg')
    expect(feedbackRecipientLabel('bo@example.test', users, labels)).toBe('bo@example.test')
    expect(feedbackRecipientLabel('gone@example.test', users, labels)).toBe('guidens ansvarlige')
    expect(feedbackRecipientLabel(undefined, users, labels)).toBe('teamets Guide Admins og managere')
    expect(feedbackRecipientLabel('', undefined, labels)).toBe('teamets Guide Admins og managere')
  })

  it('reads the code from an error main sent through IPC', () => {
    expect(feedbackErrorCode(new Error("Error invoking remote method 'guide-feedback:command': Error: FEEDBACK_LIMIT: You already have 5 open reports on this guide"))).toBe('FEEDBACK_LIMIT')
    expect(feedbackErrorCode(new Error('FEEDBACK_UNAVAILABLE'))).toBe('FEEDBACK_UNAVAILABLE')
    expect(feedbackErrorCode(new Error('Network down'))).toBeNull()
    expect(feedbackErrorCode(undefined)).toBeNull()
  })
})

describe('the queue in "Review og kladder"', () => {
  const report = (overrides: Partial<GuideFeedback> & Pick<GuideFeedback, 'id'>): GuideFeedback => ({
    library: 'guides', ownerTeamCode: 'SCT', guideId: 'guide-a', guideTitle: 'Returns', stepId: 'step-1', stepNumber: '1', stepText: 'Open the return form',
    type: 'wrong', comment: 'The form moved', reporterEmail: 'anna@example.test', reporterName: 'Anna Berg', reporterTeamCode: 'SCT',
    createdAt: '2026-12-01T10:00:00.000Z', status: 'open', ...overrides,
  })

  it('groupFeedbackForQueue groups by guide, filters by library and keeps the stored title for a renamed guide', () => {
    const items = [
      report({ id: 'a-old', createdAt: '2026-12-01T10:00:00.000Z' }),
      report({ id: 'a-review', createdAt: '2026-12-05T10:00:00.000Z', status: 'in-review', reviewRequestId: 'review-1' }),
      // The guide was renamed and the step deleted after this report: the queue keeps what the reporter saw.
      report({ id: 'b-renamed', guideId: 'guide-b', guideTitle: 'Old name', stepId: 'deleted-step', stepText: 'A step that was removed', createdAt: '2026-12-03T10:00:00.000Z' }),
      report({ id: 'a-new', createdAt: '2026-12-04T10:00:00.000Z' }),
      report({ id: 'c-review', guideId: 'guide-c', guideTitle: 'Packing', createdAt: '2026-12-06T10:00:00.000Z', status: 'in-review' }),
      report({ id: 'k-1', library: 'knowledge', guideId: 'article-1', guideTitle: 'Error codes', createdAt: '2026-12-07T10:00:00.000Z' }),
      report({ id: 'a-done', createdAt: '2026-12-07T09:00:00.000Z', status: 'fixed' }),
    ]

    const guides = groupFeedbackForQueue(items, 'guides')
    // Newest first, open before in-review, both for the guides and within a guide.
    expect(guides.map(group => [group.guideId, group.guideTitle, group.items.map(item => item.id)])).toEqual([
      ['guide-a', 'Returns', ['a-new', 'a-old', 'a-review']],
      ['guide-b', 'Old name', ['b-renamed']],
      ['guide-c', 'Packing', ['c-review']],
    ])
    expect(guides[1].items[0].stepText).toBe('A step that was removed')

    expect(groupFeedbackForQueue(items, 'knowledge').map(group => [group.guideId, group.guideTitle, group.items.map(item => item.id)])).toEqual([
      ['article-1', 'Error codes', ['k-1']],
    ])
    expect(groupFeedbackForQueue([], 'guides')).toEqual([])
  })

  it('names a guide by its newest report when it was renamed between reports', () => {
    const groups = groupFeedbackForQueue([
      report({ id: 'first', guideTitle: 'Returns', createdAt: '2026-12-01T10:00:00.000Z' }),
      report({ id: 'second', guideTitle: 'Returns and refunds', createdAt: '2026-12-02T10:00:00.000Z', status: 'in-review' }),
    ], 'guides')
    expect(groups.map(group => [group.guideTitle, group.items.map(item => item.id)])).toEqual([['Returns and refunds', ['first', 'second']]])
  })

  it('accepts a reject reason of 1 to 500 characters, like main', () => {
    expect(isValidRejectReason('Already fixed')).toBe(true)
    expect(isValidRejectReason(`  ${'x'.repeat(500)}\n`)).toBe(true)
    expect(isValidRejectReason('x'.repeat(501))).toBe(false)
    expect(isValidRejectReason('   ')).toBe(false)
    expect(isValidRejectReason('Bad \u202e reason')).toBe(false)
  })
})
describe('"Ret guiden"', () => {
  const report = (overrides: Partial<GuideFeedback> & Pick<GuideFeedback, 'id'>): GuideFeedback => ({
    library: 'guides', ownerTeamCode: 'SCT', guideId: 'guide-a', guideTitle: 'Returns', stepId: 'step-1', stepNumber: '1', stepText: 'Open the return form',
    type: 'wrong', comment: 'The form moved', reporterEmail: 'anna@example.test', reporterName: 'Anna Berg', reporterTeamCode: 'TCD',
    createdAt: '2026-12-01T10:00:00.000Z', status: 'open', ...overrides,
  })
  const request = (overrides: Partial<GuideReviewRequest> & Pick<GuideReviewRequest, 'id'>): GuideReviewRequest => ({
    guideId: 'guide-a', guideTitle: 'Returns', action: 'update', status: 'draft', submittedBy: 'bo@example.test', submittedAt: 1, updatedAt: 1,
    proposedGuide: { id: 'guide-a', title: 'Returns' } as GuideReviewRequest['proposedGuide'], ...overrides,
  })
  const items = [report({ id: 'f-1' })]

  it('fixPlan starts a new revision when the guide has no open review', () => {
    expect(fixPlan('guide-a', items, [], 'bo@example.test')).toEqual({ kind: 'new' })
    expect(fixPlan('guide-a', items, [
      request({ id: 'done', status: 'approved' }),
      request({ id: 'gone', status: 'withdrawn' }),
      request({ id: 'other-guide', guideId: 'guide-b', status: 'pending' }),
    ], 'bo@example.test')).toEqual({ kind: 'new' })
  })

  it('fixPlan continues the user\'s own draft or returned revision', () => {
    const draft = request({ id: 'draft', status: 'draft' })
    expect(fixPlan('guide-a', items, [draft], ' Bo@Example.test ')).toEqual({ kind: 'existing', request: draft })
    const returned = request({ id: 'returned', status: 'changes_requested', submittedBy: 'BO@example.test' })
    expect(fixPlan('guide-a', items, [returned], 'bo@example.test')).toEqual({ kind: 'existing', request: returned })
  })

  it('fixPlan is blocked by someone else\'s revision or one that waits for review', () => {
    expect(fixPlan('guide-a', items, [request({ id: 'theirs', submittedBy: 'cai@example.test' })], 'bo@example.test')).toEqual({ kind: 'blocked' })
    expect(fixPlan('guide-a', items, [request({ id: 'theirs-returned', status: 'changes_requested', submittedBy: 'cai@example.test' })], 'bo@example.test')).toEqual({ kind: 'blocked' })
    expect(fixPlan('guide-a', items, [request({ id: 'pending', status: 'pending' })], 'bo@example.test')).toEqual({ kind: 'blocked' })
    // Like "Rediger": a deletion has no guide to edit.
    expect(fixPlan('guide-a', items, [request({ id: 'delete', action: 'delete', proposedGuide: undefined })], 'bo@example.test')).toEqual({ kind: 'blocked' })
  })

  it('splitFeedbackByHub keeps reports on the active team\'s guides and on guides shared with it here, and the rest for their own hub', () => {
    const own = report({ id: 'own' })
    const sharedHere = report({ id: 'shared-here', ownerTeamCode: '_shared', sharedWithTeamCodes: ['SCT', 'TCD'], guideId: 'guide-s' })
    // The guide was deleted, but the report still belongs to the active team.
    const deletedGuide = report({ id: 'deleted', guideId: 'guide-gone' })
    const otherTeam = report({ id: 'other', ownerTeamCode: 'TCD', guideId: 'guide-t' })
    const sharedElsewhere = report({ id: 'shared-elsewhere', ownerTeamCode: '_shared', sharedWithTeamCodes: ['TCD', 'XYZ'], guideId: 'guide-x' })
    // Another team's guide with the same id as one in the active library is still fixed in its own hub.
    const sameIdElsewhere = report({ id: 'same-id-elsewhere', ownerTeamCode: 'TCD', guideId: 'guide-a' })

    const split = splitFeedbackByHub([own, sharedHere, deletedGuide, otherTeam, sharedElsewhere, sameIdElsewhere], 'SCT')
    expect(split.here.map(item => item.id)).toEqual(['own', 'shared-here', 'deleted'])
    expect(split.elsewhere.map(item => item.id)).toEqual(['other', 'shared-elsewhere', 'same-id-elsewhere'])

    // Until the active team is known, nothing can be fixed here.
    expect(splitFeedbackByHub([own, sharedHere, otherTeam], undefined)).toEqual({ here: [], elsewhere: [own, sharedHere, otherTeam] })

    expect(feedbackOwnerLabel(otherTeam)).toBe('TCD')
    expect(feedbackOwnerLabel(sharedElsewhere)).toBe('TCD, XYZ')
  })
})
