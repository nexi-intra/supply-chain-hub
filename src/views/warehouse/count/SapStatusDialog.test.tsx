import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { PiDocSapStatus } from '@/types/warehouse'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/components/ui/dialog', async () => {
  const { createElement } = await vi.importActual<typeof import('react')>('react')
  const Frame = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
  return { Dialog: Frame, DialogContent: Frame, DialogDescription: Frame, DialogFooter: Frame, DialogHeader: Frame, DialogTitle: Frame }
})

import { SapStatusDialog } from './SapStatusDialog'

const status = (patch: Partial<PiDocSapStatus> = {}): PiDocSapStatus => ({
  docId: '105000901', docNo: '105000901', year: '2026', system: 'PS4', checkedAt: Date.UTC(2026, 11, 15, 10, 0), app: 'printed', sap: 'deleted', message: '',
  reference: { sap: 'CP1', app: 'CP1' }, counted: 'none', posted: 'none', deleted: 'all', counts: { read: 'skipped', message: '' },
  items: [{ material: 'R1', inApp: true, inSap: true, deleted: true, counted: null, zeroCount: false, entered: null, serials: null }],
  differences: ['SAP: slettet. Optælling: printet.'], notes: [], proposal: 'deleted', canApply: true, ...patch,
})
const render = (value: PiDocSapStatus) => renderToStaticMarkup(<SapStatusDialog countId="c1" status={value} onClose={() => {}} onApplied={() => {}} />)

describe('SapStatusDialog', () => {
  it('shows SAP beside Optælling, every difference, and for a manager the button that takes SAP over', () => {
    const html = render(status())
    for (const text of ['105000901', 'SAP: slettet. Optælling: printet.', 'SAP gemmer ikke, om et dokument er printet', 'Ret Optælling til SAP', 'Marker som slettet']) expect(html).toContain(text)
  })

  it('tells the others that a manager can take it over, and says plainly when SAP and Optælling agree', () => {
    const other = render(status({ canApply: false }))
    expect(other).toContain('En manager kan rette Optælling til SAP')
    expect(other).not.toContain('Ret Optælling til SAP')
    const agree = render(status({ sap: 'active', deleted: 'none', differences: [], proposal: null, canApply: false }))
    expect(agree).toContain('SAP og Optælling er enige')
    const unread = render(status({ differences: [], notes: ['INT1-0: serienumrene kunne ikke læses i SAP. Tjek dem i MI05.'], proposal: null, canApply: false }))
    expect(unread).not.toContain('er enige')
    expect(unread).toContain('Ingen forskelle i det, der kunne læses i SAP')
    expect(agree).not.toContain('En manager kan')
  })

  it('lists each material with SAP\'s count, what Optælling entered and whether the serial numbers match today\'s list', () => {
    const html = render(status({
      app: 'counted', sap: 'counted', counted: 'all', deleted: 'none', proposal: null, canApply: false, counts: { read: 'read', message: '' },
      differences: ['INT1-0: 2 serienumre i SAP og 2 på dagens liste. Mangler i SAP: A3. Ikke på listen: A2.'],
      items: [
        { material: 'INT1-0', inApp: true, inSap: true, deleted: false, counted: 2, zeroCount: false, entered: 2, serials: { sap: 2, list: 2, same: false, missing: ['A3'], extra: ['A2'] } },
        { material: 'R2', inApp: true, inSap: true, deleted: false, counted: 0, zeroCount: true, entered: 0, serials: null },
        { material: 'R3', inApp: false, inSap: true, deleted: false, counted: 1, zeroCount: false, entered: null, serials: null },
        { material: 'R4', inApp: true, inSap: false, deleted: false, counted: null, zeroCount: false, entered: null, serials: null },
      ],
    }))
    for (const text of ['INT1-0', 'Passer ikke', 'R2', 'Nultælling', 'R3', 'Kun i SAP', 'R4', 'Mangler i SAP']) expect(html).toContain(text)
  })

  it('says what could not be read in SAP', () => {
    expect(render(status({ notes: ['Antal og serienumre kunne ikke læses i SAP: E: User D00K418 blocks physical inventory document 105000901 2026'] }))).toContain('kunne ikke læses i SAP')
  })
})
