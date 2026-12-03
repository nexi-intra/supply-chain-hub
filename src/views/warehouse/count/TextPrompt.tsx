import { useState } from 'react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { t } from '@/lib/warehouse/text'

/** Asks for one short text inside the app. Electron does not support window.prompt (it throws), so use this instead. */
export function TextPromptDialog({ title, description, label, confirmLabel, confirmIcon, initial = '', numeric = false, maxLength = 300, onSubmit, onCancel }: {
  title: string
  description?: string
  label: string
  confirmLabel: string
  confirmIcon?: ReactNode
  initial?: string
  /** Whole numbers only. */
  numeric?: boolean
  maxLength?: number
  /** Called with the trimmed text, never with an empty one. */
  onSubmit: (text: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const text = value.trim()
  const submit = () => { if (text) onSubmit(text) }
  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="text-prompt">{label}</Label>
          <Input
            id="text-prompt"
            autoFocus
            value={value}
            maxLength={maxLength}
            inputMode={numeric ? 'numeric' : undefined}
            autoComplete="off"
            aria-label={label}
            onChange={event => setValue(numeric ? event.target.value.replace(/[^\d]/g, '') : event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submit() } }}
            className={numeric ? 'text-right tabular-nums' : undefined}
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>{t('Luk', 'Close')}</Button>
          <Button onClick={submit} disabled={!text}>{confirmIcon}{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
