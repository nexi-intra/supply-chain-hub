import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { JournalStatus, UnsentEvent } from '@/types/warehouse'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/components/ui/dialog', async () => {
  const { createElement } = await vi.importActual<typeof import('react')>('react')
  const Frame = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return { Dialog: Frame, DialogContent: Frame, DialogDescription: Frame, DialogFooter: Frame, DialogHeader: Frame, DialogTitle: Frame }
})

import { SyncBadge, UnsentDialog, unsentText } from './UnsentDialog'

const journal = (patch: Partial<JournalStatus>): JournalStatus => ({ pending: 0, online: true, problem: null, lastError: null, lastFlushAt: 1, count: 3, ...patch })
const unsent: UnsentEvent[] = [
  { id: 'e1', type: 'scan', at: Date.UTC(2026, 11, 15, 8, 14), serial: '310223407670', place: 'D003-01' },
  { id: 'e2', type: 'import', at: Date.UTC(2026, 11, 15, 8, 20), serials: ['A1', 'A2'], place: 'D003-02' },
  { id: 'e3', type: 'line', at: Date.UTC(2026, 11, 15, 8, 21), material: 'R092-0038', qty: 4, place: 'D003-03' },
]
const badge = (patch: Partial<JournalStatus>) => renderToStaticMarkup(<SyncBadge journal={journal(patch)} onOpen={() => {}} />)

describe('SyncBadge', () => {
  it('says Offline only when M: cannot be reached, and says so when M: refuses the save', () => {
    expect(badge({ pending: 96, online: false, problem: 'offline', lastError: 'ENOENT' })).toContain('Offline · 96 venter')
    const refused = badge({ pending: 96, online: false, problem: 'not-saved', lastError: 'EPERM' })
    expect(refused).toContain('Ikke gemt på M: · 96 venter')
    expect(refused).not.toContain('Offline')
    expect(badge({ pending: 2 })).toContain('Sender 2')
    expect(badge({})).toContain('Gemt på M:')
  })

  it('is a button that opens the list while something waits', () => {
    expect(badge({ pending: 96, online: false, problem: 'not-saved', lastError: 'EPERM' })).toContain('<button')
    expect(badge({ pending: 2 })).toContain('<button')
    expect(badge({})).not.toContain('<button')
  })
})

describe('UnsentDialog', () => {
  const render = (patch: Partial<JournalStatus>, list = unsent) => renderToStaticMarkup(<UnsentDialog id="c1" journal={journal(patch)} unsent={list} onClose={() => {}} onSent={async () => {}} />)

  it('lists every waiting scan with its serial numbers and place, and says why it is not on M:', () => {
    const html = render({ pending: 3, online: false, problem: 'not-saved', lastError: 'EPERM' })
    expect(html).toContain('Ikke gemt på M: endnu')
    expect(html).toContain('EPERM')
    for (const text of ['310223407670', 'D003-01', 'A1', 'A2', 'D003-02', 'R092-0038', 'D003-03']) expect(html).toContain(text)
    expect(html).toContain('Scan dem ikke igen')
  })

  it('says when only the newest are shown', () => {
    expect(render({ pending: 2500, online: false, problem: 'offline', lastError: 'ENOENT' })).toContain('Viser de seneste 3 af 2500')
  })
})

describe('unsentText', () => {
  it('gives one line per serial number for the clipboard, oldest first', () => {
    const lines = unsentText(unsent).split('\n').map(line => line.split('\t'))
    expect(lines[0]).toEqual(['Tid', 'Hvad', 'Serienummer', 'Materiale', 'Antal', 'Placering'])
    expect(lines.slice(1).map(line => line.slice(1))).toEqual([
      ['Scanning', '310223407670', '', '', 'D003-01'],
      ['Import', 'A1', '', '', 'D003-02'],
      ['Import', 'A2', '', '', 'D003-02'],
      ['Antal', '', 'R092-0038', '4', 'D003-03'],
    ])
  })
})
