import { useId } from 'react'
import { ChatCircleText } from '@phosphor-icons/react'
import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { useLibraryLanguage } from '@/contexts/LibraryContext'
import type { FeedbackType, GuideFeedback } from '@/lib/guideFeedback'

interface GuideFeedbackPanelProps {
  items: GuideFeedback[]
  selectedIds: string[]
  onToggle(id: string): void
}

const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match)

/** The side panel in GuideEditor during "Ret guiden": the guide's open reports, ticked when this revision fixes them. */
export function GuideFeedbackPanel({ items, selectedIds, onToggle }: GuideFeedbackPanelProps) {
  const { t } = useLibraryLanguage()
  const labels = t.guideLibrary.feedbackQueue
  const id = useId()
  const typeLabel: Record<FeedbackType, string> = { wrong: labels.typeWrong, unclear: labels.typeUnclear, suggestion: labels.typeSuggestion }

  return (
    <aside aria-labelledby={`${id}-title`} className="shrink-0 max-h-[35vh] overflow-y-auto border-t bg-muted/20 px-4 py-4 space-y-3 lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l">
      <div>
        <h3 id={`${id}-title`} className="flex items-center gap-2 font-semibold">
          <ChatCircleText size={18} weight="duotone" className="text-primary" aria-hidden="true" />
          {labels.panelTitle}
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">{items.length > 0 ? labels.panelDescription : labels.panelEmpty}</p>
      </div>
      <ul className="space-y-2">
        {items.map(item => {
          const checkboxId = `${id}-${item.id}`
          return (
            <li key={item.id} className="rounded-md border bg-card p-3 space-y-2 text-sm">
              <div className="flex items-start gap-2">
                <Checkbox id={checkboxId} checked={selectedIds.includes(item.id)} onCheckedChange={() => onToggle(item.id)} className="mt-0.5" />
                <label htmlFor={checkboxId} className="flex flex-wrap items-center gap-1.5 cursor-pointer">
                  <Badge variant={item.type === 'suggestion' ? 'secondary' : 'outline'}>{typeLabel[item.type]}</Badge>
                  {item.stepNumber && <span className="font-medium">{fill(labels.step, { step: item.stepNumber })}</span>}
                  {!item.stepNumber && item.quote && <span className="font-medium">{labels.quote}</span>}
                </label>
              </div>
              {(item.stepText || item.quote) && <blockquote className="max-h-20 overflow-y-auto whitespace-pre-wrap break-words border-l-4 border-primary/40 pl-2 text-xs text-muted-foreground">{item.stepText || item.quote}</blockquote>}
              {item.comment && <p className="whitespace-pre-wrap break-words">{item.comment}</p>}
              {item.proposedText && (
                <div>
                  <p className="text-xs font-medium">{labels.proposedText}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words rounded-md border border-green-500/30 bg-green-500/10 px-2 py-1">{item.proposedText}</p>
                </div>
              )}
              <p className="text-xs text-muted-foreground">{fill(labels.reporter, { name: item.reporterName || item.reporterEmail, team: item.reporterTeamCode })}</p>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}
