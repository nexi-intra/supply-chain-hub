import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Textarea } from '@/components/ui/textarea'
import { useHubNotifications } from '@/contexts/HubNotificationsContext'
import { useLibraryLanguage } from '@/contexts/LibraryContext'
import { FEEDBACK_TEXT_LIMIT, feedbackErrorCode, validateFeedbackInput, type FeedbackDraft, type FeedbackType, type GuideFeedbackTarget } from '@/lib/guideFeedback'

export interface GuideFeedbackStep {
  id: string
  /** As shown in the viewer, e.g. "1.2". */
  number: string
  text: string
}

interface GuideFeedbackDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  target: GuideFeedbackTarget
  guideId: string
  /** A Word guide is reported with a quoted sentence instead of a step. */
  wordGuide: boolean
  step?: GuideFeedbackStep
}

const TYPES: FeedbackType[] = ['wrong', 'unclear', 'suggestion']

/** The form a reader uses to report a step or a quoted sentence in a guide. Mount it per report: it starts empty. */
export function GuideFeedbackDialog({ open, onOpenChange, target, guideId, wordGuide, step }: GuideFeedbackDialogProps) {
  const { t } = useLibraryLanguage()
  const labels = t.guideViewer
  const { feedback } = useHubNotifications()
  const id = useId()
  const [feedbackType, setFeedbackType] = useState<FeedbackType>('wrong')
  const [quote, setQuote] = useState('')
  const [comment, setComment] = useState('')
  const [proposedText, setProposedText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const suggestion = feedbackType === 'suggestion'
  const draft: FeedbackDraft = {
    wordGuide,
    feedbackType,
    ...(wordGuide ? { quote } : { stepId: step?.id }),
    comment,
    ...(suggestion ? { proposedText } : {}),
  }
  const check = validateFeedbackInput(draft)
  // The fields cap the length, so a filled field that still fails holds characters main refuses.
  const invalid = (field: 'quote' | 'comment' | 'proposedText', value: string) => !check.ok && check.field === field && !!value.trim()

  const send = async () => {
    if (!check.ok || sending) return
    setSending(true)
    setError(null)
    try {
      await feedback.command({
        type: 'create',
        library: target.library,
        ownerTeamCode: target.ownerTeamCode,
        guideId,
        ...(wordGuide ? { quote: quote.trim() } : { stepId: step!.id }),
        feedbackType,
        comment: comment.trim(),
        ...(suggestion && proposedText.trim() ? { proposedText: proposedText.trim() } : {}),
      })
      toast.success(labels.feedbackSent)
      onOpenChange(false)
    } catch (failure) {
      console.error('Could not send the guide feedback', failure)
      setError(feedbackErrorCode(failure) === 'FEEDBACK_LIMIT' ? labels.feedbackLimit : labels.feedbackFailed)
    } finally {
      setSending(false)
    }
  }

  const typeLabel: Record<FeedbackType, string> = { wrong: labels.feedbackTypeWrong, unclear: labels.feedbackTypeUnclear, suggestion: labels.feedbackTypeSuggestion }

  return (
    <Dialog open={open} onOpenChange={next => { if (!sending) onOpenChange(next) }}>
      <DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{labels.reportProblem}</DialogTitle>
          <DialogDescription>{labels.feedbackDescription}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void send() }}>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium mb-2">{labels.feedbackTypeLabel}</legend>
            <RadioGroup value={feedbackType} onValueChange={value => setFeedbackType(value as FeedbackType)} className="gap-2">
              {TYPES.map(type => (
                <div key={type} className="flex items-center gap-2">
                  <RadioGroupItem value={type} id={`${id}-type-${type}`} />
                  <Label htmlFor={`${id}-type-${type}`} className="font-normal">{typeLabel[type]}</Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>

          {wordGuide ? (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-quote`}>{labels.feedbackQuoteLabel}</Label>
              <Textarea id={`${id}-quote`} value={quote} onChange={event => setQuote(event.target.value)} rows={2}
                maxLength={FEEDBACK_TEXT_LIMIT} placeholder={labels.feedbackQuotePlaceholder} aria-invalid={invalid('quote', quote) || undefined} />
              {invalid('quote', quote) && <p className="text-xs text-destructive">{labels.feedbackInvalidText}</p>}
            </div>
          ) : step && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">{labels.feedbackStepLabel.replace('{step}', step.number)}</p>
              <blockquote className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-md border-l-4 border-primary/40 bg-muted/60 px-3 py-2 text-sm text-muted-foreground">
                {step.text}
              </blockquote>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-comment`}>{labels.feedbackCommentLabel}</Label>
            <Textarea id={`${id}-comment`} value={comment} onChange={event => setComment(event.target.value)} rows={4}
              maxLength={FEEDBACK_TEXT_LIMIT} placeholder={labels.feedbackCommentPlaceholder} aria-invalid={invalid('comment', comment) || undefined} />
            {invalid('comment', comment) && <p className="text-xs text-destructive">{labels.feedbackInvalidText}</p>}
          </div>

          {suggestion && (
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-proposed`}>{labels.feedbackProposedTextLabel}</Label>
              <Textarea id={`${id}-proposed`} value={proposedText} onChange={event => setProposedText(event.target.value)} rows={4}
                maxLength={FEEDBACK_TEXT_LIMIT} placeholder={labels.feedbackProposedTextPlaceholder} aria-invalid={invalid('proposedText', proposedText) || undefined} />
              {invalid('proposedText', proposedText) && <p className="text-xs text-destructive">{labels.feedbackInvalidText}</p>}
            </div>
          )}

          <p className="text-sm text-muted-foreground">{labels.feedbackSendTo.replace('{recipient}', target.recipientLabel)}</p>
          {error && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={sending} onClick={() => onOpenChange(false)}>{labels.feedbackCancel}</Button>
            <Button type="submit" disabled={!check.ok} loading={sending}>{labels.feedbackSend}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
