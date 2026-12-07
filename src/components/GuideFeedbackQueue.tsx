import { useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Buildings, ChatCircleText, Eye, PencilSimple, X } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useHubNotifications } from '@/contexts/HubNotificationsContext'
import { useLibraryLanguage } from '@/contexts/LibraryContext'
import { REJECT_REASON_LIMIT, feedbackErrorCode, feedbackOwnerLabel, groupFeedbackForQueue, isValidRejectReason, splitFeedbackByHub, type FeedbackType, type GuideFeedback, type HandledGuideFeedback } from '@/lib/guideFeedback'
import type { GuideReviewRequest } from '@/lib/guideTypes'
import { relativeTime } from '@/lib/multiplayerView'

interface GuideFeedbackQueueProps {
  /** "Ret guiden" on one report: the guide and the reports the fix starts with. */
  onFixGuide: (guideId: string, items: GuideFeedback[]) => void
  /** The guides in the active hub's library; reports on other guides are fixed from the hub that owns them. */
  ownGuideIds: ReadonlySet<string>
  currentTeamCode: string | undefined
  /** The active team's review requests, so a report being fixed can link to its request. */
  reviewRequests: readonly GuideReviewRequest[]
  onOpenReviewRequest: (request: GuideReviewRequest) => void
}

const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)

/** "Fejl og forslag til dine guides" at the top of "Review og kladder": the reports the user may handle in this library. Hidden when there are none. */
export function GuideFeedbackQueue({ onFixGuide, ownGuideIds, currentTeamCode, reviewRequests, onOpenReviewRequest }: GuideFeedbackQueueProps) {
  const { t, language, kind } = useLibraryLanguage()
  const labels = t.guideLibrary.feedbackQueue
  const { feedback } = useHubNotifications()
  const id = useId()
  const groups = useMemo(() => groupFeedbackForQueue(feedback.toHandle, kind), [feedback.toHandle, kind])
  const fixableHere = useMemo(() => new Set(splitFeedbackByHub(feedback.toHandle, ownGuideIds, currentTeamCode).here.map(item => item.id)), [feedback.toHandle, ownGuideIds, currentTeamCode])
  const [rejecting, setRejecting] = useState<HandledGuideFeedback | null>(null)
  const [reason, setReason] = useState('')
  const [sending, setSending] = useState(false)

  const total = groups.reduce((sum, group) => sum + group.items.length, 0)
  if (total === 0 && !rejecting) return null

  const typeLabel: Record<FeedbackType, string> = { wrong: labels.typeWrong, unclear: labels.typeUnclear, suggestion: labels.typeSuggestion }
  const now = Date.now()
  const reporterOf = (item: GuideFeedback) => item.reporterName || item.reporterEmail

  const openReject = (item: HandledGuideFeedback) => {
    setReason('')
    setRejecting(item)
  }

  const reject = async () => {
    if (!rejecting || sending || !isValidRejectReason(reason)) return
    setSending(true)
    try {
      await feedback.command({ type: 'reject', feedbackId: rejecting.id, reason: reason.trim() })
      toast.success(labels.rejected)
      setRejecting(null)
    } catch (failure) {
      console.error('Could not reject the guide feedback', failure)
      const code = feedbackErrorCode(failure)
      // The report was closed or removed meanwhile, so the dialog has nothing left to do.
      if (code === 'FEEDBACK_STATE' || code === 'FEEDBACK_NOT_FOUND') {
        toast.error(labels.alreadyHandled)
        setRejecting(null)
      } else {
        toast.error(labels.rejectFailed)
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="mb-6 space-y-3" aria-labelledby={`${id}-title`}>
      {total > 0 && (
        <>
          <div>
            <h2 id={`${id}-title`} className="flex items-center gap-2 text-lg font-semibold">
              <ChatCircleText size={22} weight="duotone" className="text-primary" />
              {fill(labels.title, { count: String(total) })}
            </h2>
            <p className="text-sm text-muted-foreground">{labels.description}</p>
          </div>
          {groups.map(group => (
            <Card key={group.guideId} className="p-4 space-y-3">
              <h3 className="font-semibold break-words">{group.guideTitle}</h3>
              <ul className="space-y-3">
                {group.items.map(item => {
                  const inReview = item.status === 'in-review'
                  const here = fixableHere.has(item.id)
                  const ownerTeam = feedbackOwnerLabel(item)
                  const linkedRequest = inReview && item.reviewTeamCode === currentTeamCode ? reviewRequests.find(request => request.id === item.reviewRequestId) : undefined
                  return (
                    <li key={item.id} className="rounded-md border bg-muted/20 p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={item.type === 'suggestion' ? 'secondary' : 'outline'}>{typeLabel[item.type]}</Badge>
                        {inReview && <Badge variant="secondary">{labels.inReview}</Badge>}
                        {!here && <Badge variant="outline" className="gap-1"><Buildings size={12} weight="bold" aria-hidden="true" />{ownerTeam}</Badge>}
                        <span className="text-xs text-muted-foreground">
                          {fill(labels.reporter, { name: reporterOf(item), team: item.reporterTeamCode })} · <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString(language)}>{relativeTime(item.createdAt, now, language)}</time>
                        </span>
                      </div>
                      {item.stepNumber || item.stepText ? (
                        <div className="text-sm">
                          {item.stepNumber && <p className="font-medium">{fill(labels.step, { step: item.stepNumber })}</p>}
                          {item.stepText && <blockquote className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words border-l-4 border-primary/40 pl-3 text-muted-foreground">{item.stepText}</blockquote>}
                        </div>
                      ) : item.quote ? (
                        <div className="text-sm">
                          <p className="font-medium">{labels.quote}</p>
                          <blockquote className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words border-l-4 border-primary/40 pl-3 text-muted-foreground">{item.quote}</blockquote>
                        </div>
                      ) : null}
                      {item.comment && <p className="text-sm whitespace-pre-wrap break-words">{item.comment}</p>}
                      {item.proposedText && (
                        <div className="text-sm">
                          <p className="font-medium">{labels.proposedText}</p>
                          <p className="mt-1 whitespace-pre-wrap break-words rounded-md border border-green-500/30 bg-green-500/10 px-3 py-2">{item.proposedText}</p>
                        </div>
                      )}
                      <div className="flex flex-wrap justify-end gap-2">
                        {linkedRequest && (linkedRequest.proposedGuide || linkedRequest.baseGuide) && <Button size="sm" variant="outline" className="gap-1.5" onClick={() => onOpenReviewRequest(linkedRequest)}><Eye size={16} />{labels.openReview}</Button>}
                        <Button size="sm" variant="outline" className="gap-1.5 text-destructive" onClick={() => openReject(item)}><X size={16} />{labels.reject}</Button>
                        {!inReview && (here
                          ? <Button size="sm" className="gap-1.5" onClick={() => onFixGuide(item.guideId, [item])}><PencilSimple size={16} />{labels.fix}</Button>
                          : <Button size="sm" variant="secondary" className="gap-1.5" disabled><Buildings size={16} />{fill(labels.openIn, { team: ownerTeam })}</Button>)}
                      </div>
                    </li>
                  )
                })}
              </ul>
            </Card>
          ))}
        </>
      )}

      <Dialog open={rejecting !== null} onOpenChange={open => { if (!open && !sending) setRejecting(null) }}>
        <DialogContent>
          <form className="space-y-4" onSubmit={event => { event.preventDefault(); void reject() }}>
            <DialogHeader>
              <DialogTitle>{rejecting?.type === 'suggestion' ? labels.rejectSuggestionTitle : labels.rejectTitle}</DialogTitle>
              <DialogDescription>{rejecting ? fill(labels.rejectDescription, { name: reporterOf(rejecting) }) : ''}</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-reason`}>{labels.rejectReasonLabel}</Label>
              <Textarea id={`${id}-reason`} value={reason} onChange={event => setReason(event.target.value)} rows={4} required
                maxLength={REJECT_REASON_LIMIT} placeholder={labels.rejectReasonPlaceholder} />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={sending} onClick={() => setRejecting(null)}>{labels.rejectCancel}</Button>
              <Button type="submit" variant="destructive" disabled={!isValidRejectReason(reason)} loading={sending}>{labels.reject}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  )
}
