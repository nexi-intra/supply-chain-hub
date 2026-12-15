import { useState } from 'react'
import { ArrowsClockwise, CloudCheck, CloudSlash, Copy, WarningCircle } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorMessage } from '@/lib/warehouse/errors'
import { formatDateTime } from '@/lib/warehouse/format'
import { t } from '@/lib/warehouse/text'
import type { JournalStatus, UnsentEvent } from '@/types/warehouse'

const problemOf = (journal: JournalStatus) => journal.problem ?? (journal.online ? null : 'offline')

const LABELS: Record<UnsentEvent['type'], [string, string]> = {
  scan: ['Scanning', 'Scan'],
  import: ['Import', 'Import'],
  line: ['Antal', 'Quantity'],
  'line-delete': ['Slettet linje', 'Deleted line'],
  'serial-remove': ['Fjernet serienummer', 'Removed serial number'],
  undo: ['Fortrudt', 'Undone'],
}
const label = (type: UnsentEvent['type']) => t(...(LABELS[type] ?? [type, type]))

function what(event: UnsentEvent): string {
  if (event.type === 'import') return (event.serials ?? []).join(', ')
  if (event.type === 'line') return `${event.material ?? ''} × ${event.qty ?? 0}`
  return event.serial ?? ''
}

/** Tab separated with one line per serial number, oldest first, so it pastes into Excel. */
export function unsentText(unsent: UnsentEvent[]): string {
  const header = [t('Tid', 'Time'), t('Hvad', 'What'), t('Serienummer', 'Serial number'), t('Materiale', 'Material'), t('Antal', 'Quantity'), t('Placering', 'Place')]
  const rows = [...unsent].sort((a, b) => a.at - b.at).flatMap(event => {
    const serials = event.type === 'import' ? event.serials ?? [] : [event.serial ?? '']
    return (serials.length ? serials : ['']).map(serial => [formatDateTime(event.at), label(event.type), serial, event.material ?? '', event.qty === undefined ? '' : String(event.qty), event.place ?? ''])
  })
  return [header, ...rows].map(row => row.join('\t')).join('\n')
}

/** Whether the count's events are on M:. While something waits it is a button that shows what. */
export function SyncBadge({ journal, onOpen }: { journal: JournalStatus; onOpen: () => void }) {
  const problem = problemOf(journal)
  if (!problem && journal.pending === 0) return <Badge variant="outline" className="gap-1 text-muted-foreground"><CloudCheck size={14} /> {t('Gemt på M:', 'Saved on M:')}</Badge>
  const waiting = t(`${journal.pending} venter`, `${journal.pending} waiting`)
  const title = t('Vis hvad der ikke er gemt på M: endnu', 'Show what is not saved on M: yet')
  return (
    <button type="button" onClick={onOpen} title={title} aria-label={title} className="rounded-md">
      {problem === 'offline' && <Badge variant="destructive" className="gap-1"><CloudSlash size={14} /> {`Offline · ${waiting}`}</Badge>}
      {problem === 'not-saved' && <Badge variant="destructive" className="gap-1"><WarningCircle size={14} /> {`${t('Ikke gemt på M:', 'Not saved on M:')} · ${waiting}`}</Badge>}
      {!problem && <Badge variant="outline" className="gap-1"><ArrowsClockwise size={14} className="animate-spin" /> {`${t('Sender', 'Sending')} ${journal.pending}`}</Badge>}
    </button>
  )
}

/** This PC's events not on M: yet, so the user knows exactly which scans wait and that they are kept. */
export function UnsentDialog({ id, journal, unsent, onClose, onSent }: { id: string; journal: JournalStatus; unsent: UnsentEvent[]; onClose: () => void; onSent: () => Promise<void> }) {
  const [sending, setSending] = useState(false)
  const problem = problemOf(journal)
  const newest = [...unsent].sort((a, b) => b.at - a.at)
  const title = problem === 'offline' ? t('Offline: venter på M:', 'Offline: waiting for M:') : problem === 'not-saved' ? t('Ikke gemt på M: endnu', 'Not saved on M: yet') : t('Sendes til M:', 'Being sent to M:')

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(unsentText(unsent))
      toast.success(t('Listen er kopieret', 'The list is copied'))
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const send = async () => {
    setSending(true)
    try {
      const result = await window.electronWarehouse!.counts.flush(id)
      await onSent()
      if (result.ok) toast.success(t('Alt er gemt på M:', 'Everything is saved on M:'))
      else toast.error(t(`M: tog ikke imod det endnu, ${result.pending} venter. Hubben prøver selv igen.`, `M: did not accept it yet, ${result.pending} waiting. The Hub keeps trying.`))
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSending(false)
    }
  }

  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('Alt herunder er gemt på denne PC og sendes automatisk, så snart M: tager imod det. Scan dem ikke igen.', 'Everything below is saved on this PC and is sent automatically as soon as M: accepts it. Do not scan them again.')}</DialogDescription>
        </DialogHeader>
        {journal.lastError && <p className="text-sm text-muted-foreground">{t(`Fejlkode: ${journal.lastError}`, `Error code: ${journal.lastError}`)}</p>}
        {journal.pending > unsent.length && <p className="text-sm text-muted-foreground">{t(`Viser de seneste ${unsent.length} af ${journal.pending}.`, `Showing the newest ${unsent.length} of ${journal.pending}.`)}</p>}
        <div className="max-h-[50vh] overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-left">
              <tr>
                <th className="px-3 py-2 font-medium">{t('Tid', 'Time')}</th>
                <th className="px-3 py-2 font-medium">{t('Hvad', 'What')}</th>
                <th className="px-3 py-2 font-medium">{t('Serienummer eller materiale', 'Serial number or material')}</th>
                <th className="px-3 py-2 font-medium">{t('Placering', 'Place')}</th>
              </tr>
            </thead>
            <tbody>
              {newest.map(event => (
                <tr key={event.id} className="border-t">
                  <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{formatDateTime(event.at)}</td>
                  <td className="px-3 py-1.5">{label(event.type)}</td>
                  <td className="break-all px-3 py-1.5 font-mono">{what(event)}</td>
                  <td className="px-3 py-1.5">{event.place ?? ''}</td>
                </tr>
              ))}
              {!newest.length && <tr><td colSpan={4} className="px-3 py-3 text-muted-foreground">{t('Intet venter på denne PC.', 'Nothing is waiting on this PC.')}</td></tr>}
            </tbody>
          </table>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={copy} disabled={!unsent.length}><Copy size={16} /> {t('Kopiér liste', 'Copy list')}</Button>
          <Button variant="outline" onClick={send} loading={sending}><ArrowsClockwise size={16} /> {t('Send nu', 'Send now')}</Button>
          <Button onClick={onClose}>{t('Luk', 'Close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
