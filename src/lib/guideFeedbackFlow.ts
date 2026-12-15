// The steps that tie a guide fix to its feedback reports, kept apart from GuideLibrary so they can be tested.

type StartFix = { type: 'start-fix'; feedbackId: string; reviewRequestId: string; reviewTeamCode: string }
type MarkFixed = { type: 'mark-fixed'; feedbackId: string }

/** The ticked reports in the "Ret guiden" panel that are still open. */
export function tickedOpenFeedbackIds(selectedIds: readonly string[], openItems: readonly { id: string }[]): string[] {
  return selectedIds.filter((id) => openItems.some((item) => item.id === id))
}

/** `feedbackIds` for a review request: earlier reports are kept and new ones added. Undefined when nothing is ticked. */
export function feedbackIdsForRequest(existing: readonly string[] | undefined, added: readonly string[]): string[] | undefined {
  if (added.length === 0) return undefined
  return [...new Set([...(existing || []), ...added])]
}

/**
 * Saves the review request, then links each report to it. Main reads the request from the shared drive, so
 * `start-fix` sent before the save would be refused. A report that cannot be linked stays open.
 */
export async function saveReviewThenStartFix({ save, send, feedbackIds, reviewRequestId, reviewTeamCode }: {
  save: () => Promise<boolean>
  send: (command: StartFix) => Promise<unknown>
  feedbackIds: readonly string[]
  reviewRequestId: string
  reviewTeamCode: string | undefined
}): Promise<{ saved: boolean; linkFailed: boolean }> {
  const saved = await save()
  if (!saved || feedbackIds.length === 0) return { saved, linkFailed: false }
  let linkFailed = false
  for (const feedbackId of feedbackIds) {
    try {
      if (!reviewTeamCode) throw new Error('The active team is not known')
      await send({ type: 'start-fix', feedbackId, reviewRequestId, reviewTeamCode })
    } catch (error) {
      linkFailed = true
      console.error('Could not link the guide feedback to the review request:', feedbackId, error)
    }
  }
  return { saved, linkFailed }
}

/**
 * Writes the approved review request, then closes its reports. A failed write is passed on and closes nothing.
 * The approval does not wait for `mark-fixed`; errors are only logged, as main closes the reports when it reconciles.
 * `marked` resolves to the number of reports closed.
 */
export async function closeReviewThenMarkFixed({ close, send, feedbackIds }: {
  close: () => Promise<void>
  send: (command: MarkFixed) => Promise<unknown>
  feedbackIds: readonly string[] | undefined
}): Promise<{ marked: Promise<number> }> {
  await close()
  const marked = (async () => {
    let count = 0
    for (const feedbackId of feedbackIds || []) {
      try {
        await send({ type: 'mark-fixed', feedbackId })
        count++
      } catch (error) {
        console.error('Could not mark the guide feedback as fixed:', feedbackId, error)
      }
    }
    return count
  })()
  return { marked }
}
