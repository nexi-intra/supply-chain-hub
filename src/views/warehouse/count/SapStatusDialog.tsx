import { useState } from 'react'
import { CheckCircle, Warning } from '@phosphor-icons/react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorMessage } from '@/lib/warehouse/errors'
import { formatDateTime, formatNumber } from '@/lib/warehouse/format'
import type { PiDocList, PiDocSapStatus, PiDocStatus } from '@/types/warehouse'
import { t } from '@/lib/warehouse/text'

const sapText = (status: PiDocSapStatus) => ({
  missing: t('Findes ikke', 'Does not exist'),
  deleted: t('Slettet', 'Deleted'),
  posted: t('Bogført', 'Posted'),
  counted: t('Talt', 'Counted'),
  partly: status.posted === 'partly' ? t('Delvist bogført', 'Partly posted') : t('Delvist talt', 'Partly counted'),
  active: t('Ikke talt', 'Not counted'),
})[status.sap]

const appText = (status: PiDocStatus) => ({
  creating: t('Oprettes', 'Being created'),
  created: t('Oprettet', 'Created'),
  printed: t('Printet', 'Printed'),
  counted: t('Antal lagt på', 'Quantity entered'),
  posted: t('Bogført', 'Posted'),
  deleted: t('Slettet', 'Deleted'),
  unknown: t('Ukendt i SAP', 'Unknown in SAP'),
})[status]

const proposalText = (proposal: NonNullable<PiDocSapStatus['proposal']>) => ({
  deleted: t('Marker som slettet', 'Mark as deleted'),
  counted: t('Læg SAP\'s antal på', 'Enter SAP\'s quantities'),
  posted: t('Marker som bogført', 'Mark as posted'),
})[proposal]

const number = (value: number | null) => (value === null ? '–' : formatNumber(value))

function inSapText(item: PiDocSapStatus['items'][number]) {
  if (!item.inApp) return t('Kun i SAP', 'Only in SAP')
  if (!item.inSap) return t('Mangler i SAP', 'Missing in SAP')
  return item.deleted ? t('Slettet i SAP', 'Deleted in SAP') : t('Ja', 'Yes')
}

function serialText(serials: PiDocSapStatus['items'][number]['serials']) {
  if (!serials) return ''
  return serials.same
    ? t(`${formatNumber(serials.sap)} · passer med dagens liste`, `${formatNumber(serials.sap)} · match today's list`)
    : t(`${formatNumber(serials.sap)} · Passer ikke (${formatNumber(serials.list)} på listen)`, `${formatNumber(serials.sap)} · Do not match (${formatNumber(serials.list)} on the list)`)
}

/**
 * "Tjek i SAP" for one document: what SAP shows beside what Optælling shows, read just now. A manager can take SAP's
 * status over ("Ret Optælling til SAP"); SAP is read again first, so the change rests on what SAP shows then.
 */
export function SapStatusDialog({ countId, status, onClose, onApplied }: { countId: string; status: PiDocSapStatus; onClose: () => void; onApplied: (list: PiDocList) => void }) {
  const [applying, setApplying] = useState(false)
  const apply = async () => {
    setApplying(true)
    try {
      // What the manager saw: SAP showing something else by now is refused, so the click does what the button said.
      const list = await window.electronWarehouse!.piDocs.applySapStatus({ id: countId, docId: status.docId, expected: status.proposal })
      toast.success(t(`Optælling viser nu det, SAP viser for ${status.docNo}`, `Stock count now shows what SAP shows for ${status.docNo}`))
      onApplied(list)
    } catch (error) {
      toast.error(errorMessage(error), { duration: 20000 })
    } finally {
      setApplying(false)
    }
  }
  return (
    <Dialog open onOpenChange={value => { if (!value) onClose() }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t(`SAP-dokument ${status.docNo} i SAP`, `SAP document ${status.docNo} in SAP`)}</DialogTitle>
          <DialogDescription>
            {t(`Læst i ${status.system} ${formatDateTime(status.checkedAt)}. SAP gemmer ikke, om et dokument er printet.`, `Read in ${status.system} ${formatDateTime(status.checkedAt)}. SAP does not keep whether a document is printed.`)}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge variant="outline">SAP: {sapText(status)}</Badge>
          <Badge variant="outline">{t('Optælling', 'Stock count')}: {appText(status.app)}</Badge>
        </div>
        {status.message && <p className="text-sm text-muted-foreground">{status.message}</p>}
        {status.differences.length ? (
          <ul role="alert" className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-100">
            {status.differences.map(text => <li key={text} className="flex gap-2"><Warning size={16} className="mt-0.5 shrink-0" /> {text}</li>)}
          </ul>
        ) : (
          <p role="status" className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"><CheckCircle size={16} /> {status.notes.length ? t('Ingen forskelle i det, der kunne læses i SAP.', 'No differences in what could be read in SAP.') : t('SAP og Optælling er enige.', 'SAP and Stock count agree.')}</p>
        )}
        {status.notes.map(text => <p key={text} className="text-sm text-muted-foreground">{text}</p>)}
        {status.items.length > 0 && (
          <div className="max-h-[40vh] overflow-auto rounded-md border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-left">
                <tr>
                  <th className="px-3 py-2 font-medium">{t('Materiale', 'Material')}</th>
                  <th className="px-3 py-2 font-medium">{t('I SAP', 'In SAP')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('Talt i SAP', 'Counted in SAP')}</th>
                  <th className="px-3 py-2 text-right font-medium">{t('Lagt på', 'Entered')}</th>
                  <th className="px-3 py-2 font-medium">{t('Serienumre i SAP', 'Serial numbers in SAP')}</th>
                </tr>
              </thead>
              <tbody>
                {status.items.map(item => (
                  <tr key={item.material} className="border-t">
                    <td className="px-3 py-1.5 font-mono">{item.material}</td>
                    <td className="px-3 py-1.5">{inSapText(item)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{item.zeroCount ? t('Nultælling', 'Zero count') : number(item.counted)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">{number(item.entered)}</td>
                    <td className="px-3 py-1.5">{serialText(item.serials)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {status.proposal && !status.canApply && <p className="text-sm text-muted-foreground">{t('En manager kan rette Optælling til SAP.', 'A manager can correct Stock count to SAP.')}</p>}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t('Luk', 'Close')}</Button>
          {status.proposal && status.canApply && (
            <Button onClick={() => void apply()} loading={applying}>
              {t(`Ret Optælling til SAP: ${proposalText(status.proposal)}`, `Correct Stock count to SAP: ${proposalText(status.proposal)}`)}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
