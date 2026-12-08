import { describe, expect, it, vi } from 'vitest'
import { closeReviewThenMarkFixed, feedbackIdsForRequest, saveReviewThenStartFix, tickedOpenFeedbackIds } from './guideFeedbackFlow'

type Sent = { type: string; feedbackId: string; reviewRequestId?: string; reviewTeamCode?: string }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

describe('ticked reports that go with a fix', () => {
  it('keeps only ticked reports that are still open, in ticked order', () => {
    expect(tickedOpenFeedbackIds(['b', 'gone', 'a'], [{ id: 'a' }, { id: 'b' }])).toEqual(['b', 'a'])
  })

  it('is empty when nothing is ticked', () => {
    expect(tickedOpenFeedbackIds([], [{ id: 'a' }])).toEqual([])
  })
})

describe('feedbackIds on the review request', () => {
  it('adds new reports to the ones a resubmitted request already has, without replacing them', () => {
    expect(feedbackIdsForRequest(['old-1', 'old-2'], ['new-1'])).toEqual(['old-1', 'old-2', 'new-1'])
  })

  it('does not repeat a report that is already on the request', () => {
    expect(feedbackIdsForRequest(['a', 'b'], ['b', 'c'])).toEqual(['a', 'b', 'c'])
  })

  it('leaves the field out when no report is ticked, so a plain revision is unchanged', () => {
    expect(feedbackIdsForRequest(['a'], [])).toBeUndefined()
    expect(feedbackIdsForRequest(undefined, [])).toBeUndefined()
  })

  it('uses only the ticked reports for a new request', () => {
    expect(feedbackIdsForRequest(undefined, ['a', 'b'])).toEqual(['a', 'b'])
  })
})

describe('linking reports after the review request is saved', () => {
  it('sends start-fix only after the save has finished', async () => {
    const save = deferred<boolean>()
    const sent: Sent[] = []
    const run = saveReviewThenStartFix({
      save: () => save.promise, send: async (command) => { sent.push(command) },
      feedbackIds: ['f1', 'f2'], reviewRequestId: 'r1', reviewTeamCode: 'TCD',
    })
    await Promise.resolve()
    expect(sent).toEqual([])
    save.resolve(true)
    expect(await run).toEqual({ saved: true, linkFailed: false })
    expect(sent).toEqual([
      { type: 'start-fix', feedbackId: 'f1', reviewRequestId: 'r1', reviewTeamCode: 'TCD' },
      { type: 'start-fix', feedbackId: 'f2', reviewRequestId: 'r1', reviewTeamCode: 'TCD' },
    ])
  })

  it('sends the start-fix commands one at a time', async () => {
    const first = deferred<void>()
    const sent: string[] = []
    const run = saveReviewThenStartFix({
      save: async () => true,
      send: async (command) => { sent.push(command.feedbackId); if (command.feedbackId === 'f1') await first.promise },
      feedbackIds: ['f1', 'f2'], reviewRequestId: 'r1', reviewTeamCode: 'TCD',
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(sent).toEqual(['f1'])
    first.resolve()
    await run
    expect(sent).toEqual(['f1', 'f2'])
  })

  it('sends nothing when the review request could not be saved', async () => {
    const send = vi.fn(async () => {})
    expect(await saveReviewThenStartFix({ save: async () => false, send, feedbackIds: ['f1'], reviewRequestId: 'r1', reviewTeamCode: 'TCD' }))
      .toEqual({ saved: false, linkFailed: false })
    expect(send).not.toHaveBeenCalled()
  })

  it('sends nothing for a revision without ticked reports', async () => {
    const send = vi.fn(async () => {})
    expect(await saveReviewThenStartFix({ save: async () => true, send, feedbackIds: [], reviewRequestId: 'r1', reviewTeamCode: 'TCD' }))
      .toEqual({ saved: true, linkFailed: false })
    expect(send).not.toHaveBeenCalled()
  })

  it('reports a failed link without sending anything when the active team is unknown', async () => {
    const error = quiet()
    const send = vi.fn(async () => {})
    expect(await saveReviewThenStartFix({ save: async () => true, send, feedbackIds: ['f1'], reviewRequestId: 'r1', reviewTeamCode: undefined }))
      .toEqual({ saved: true, linkFailed: true })
    expect(send).not.toHaveBeenCalled()
    error.mockRestore()
  })

  it('keeps linking the other reports when one is refused', async () => {
    const error = quiet()
    const sent: string[] = []
    const result = await saveReviewThenStartFix({
      save: async () => true,
      send: async (command) => { sent.push(command.feedbackId); if (command.feedbackId === 'f1') throw new Error('FEEDBACK_STATE') },
      feedbackIds: ['f1', 'f2'], reviewRequestId: 'r1', reviewTeamCode: 'TCD',
    })
    expect(sent).toEqual(['f1', 'f2'])
    expect(result).toEqual({ saved: true, linkFailed: true })
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })
})

describe('closing reports when the review is approved', () => {
  it('sends mark-fixed only after the approved request is written', async () => {
    const close = deferred<void>()
    const sent: Sent[] = []
    const run = closeReviewThenMarkFixed({ close: () => close.promise, send: async (command) => { sent.push(command) }, feedbackIds: ['f1', 'f2'] })
    await Promise.resolve()
    expect(sent).toEqual([])
    close.resolve()
    const { marked } = await run
    expect(await marked).toBe(2)
    expect(sent).toEqual([{ type: 'mark-fixed', feedbackId: 'f1' }, { type: 'mark-fixed', feedbackId: 'f2' }])
  })

  it('sends no mark-fixed and passes the error on when the approved request could not be written', async () => {
    const send = vi.fn(async () => {})
    await expect(closeReviewThenMarkFixed({ close: async () => { throw new Error('KV_WRITE_FAILED') }, send, feedbackIds: ['f1'] })).rejects.toThrow('KV_WRITE_FAILED')
    expect(send).not.toHaveBeenCalled()
  })

  it('does not wait for mark-fixed before the approval counts as closed', async () => {
    const slow = deferred<void>()
    const run = closeReviewThenMarkFixed({ close: async () => {}, send: () => slow.promise, feedbackIds: ['f1'] })
    const { marked } = await run
    let done = false
    void marked.then(() => { done = true })
    await Promise.resolve()
    expect(done).toBe(false)
    slow.resolve()
    expect(await marked).toBe(1)
  })

  it('keeps closing the other reports when one is refused, and only logs it', async () => {
    const error = quiet()
    const sent: string[] = []
    const { marked } = await closeReviewThenMarkFixed({
      close: async () => {},
      send: async (command) => { sent.push(command.feedbackId); if (command.feedbackId === 'f1') throw new Error('FEEDBACK_FORBIDDEN') },
      feedbackIds: ['f1', 'f2'],
    })
    expect(await marked).toBe(1)
    expect(sent).toEqual(['f1', 'f2'])
    expect(error).toHaveBeenCalledTimes(1)
    error.mockRestore()
  })

  it('sends nothing for a request without reports', async () => {
    const send = vi.fn(async () => {})
    const { marked } = await closeReviewThenMarkFixed({ close: async () => {}, send, feedbackIds: undefined })
    expect(await marked).toBe(0)
    expect(send).not.toHaveBeenCalled()
  })
})
