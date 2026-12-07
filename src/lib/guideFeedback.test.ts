import { describe, expect, it } from 'vitest'
import { FEEDBACK_RECIPIENT_LABELS, feedbackErrorCode, feedbackOwnerTeamCode, feedbackRecipientLabel, validateFeedbackInput, type FeedbackDraft } from './guideFeedback'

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