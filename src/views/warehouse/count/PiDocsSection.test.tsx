import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { PiDoc, SapStatus } from '@/types/warehouse'

const sap = vi.hoisted(() => ({ status: null as SapStatus | null }))

vi.mock('@/components/warehouse/SapStatusContext', () => ({ useSapStatus: () => ({ status: sap.status, checking: false, refresh: vi.fn() }) }))
vi.mock('@/components/ui/tooltip', async () => {
  const { createElement } = await vi.importActual<typeof import('react')>('react')
  const Frame = ({ children }: { children?: ReactNode }) => createElement('span', null, children)
  return { Tooltip: Frame, TooltipContent: () => null, TooltipTrigger: Frame }
})

import { PiDocsSection } from './PiDocsSection'

const by = { email: 'a@example.test', name: 'A', at: 0 }
const base = { reference: 'CP-1', sloc: '0001', stockType: 'unrestricted' as const, kind: 'new' as const, lines: [], createdBy: by, canNext: true, canDelete: false, canResolve: false }
const docs: PiDoc[] = [
  { ...base, id: 'print', docNo: '100000001', status: 'created', next: 'print', canDelete: true },
  { ...base, id: 'count', docNo: '100000002', status: 'printed', next: 'count' },
  { ...base, id: 'post', docNo: '100000003', status: 'counted', next: 'post' },
  { ...base, id: 'unknown', docNo: '100000004', status: 'unknown', next: null, canNext: false, canResolve: true },
]

function render(ready: boolean, busy: string | null = null) {
  sap.status = { state: ready ? 'ready' : 'not-logged-in', ready, system: 'QS4', client: '100', user: null }
  const html = renderToStaticMarkup(
    <PiDocsSection list={{ system: 'QS4', writeEnabled: true, role: 'manager', canCreate: false, docs }} selected={null} busy={busy} figuresAt={null}
      onCreate={vi.fn()} onPrint={vi.fn()} onCount={vi.fn()} onPost={vi.fn()} onDelete={vi.fn()} onResolve={vi.fn()} qtyOf={() => null} />,
  )
  return (label: string) => {
    const match = new RegExp(`<button([^>]*)>(?:(?!</button>).)*${label}`).exec(html)
    expect(match, label).not.toBeNull()
    return match![1]
  }
}

describe('PiDocsSection SAP buttons', () => {
  it('disables the SAP steps while SAP is not ready, but not resolving', () => {
    const button = render(false)
    for (const label of ['Print', 'Læg antal på', 'Bogfør', 'Slet i SAP']) expect(button(label), label).toContain('disabled=""')
    expect(button('Afklar')).not.toContain('disabled=""')
  })

  it('keeps the busy document loading when SAP is ready', () => {
    const button = render(true, 'print')
    expect(button('Print')).toContain('aria-busy="true"')
    expect(button('Afklar')).not.toContain('aria-busy="true"')
  })
})

describe('PiDocsSection while "Læg antal på" runs', () => {
  const busyText = (countIn: PiDoc['countIn']) => {
    sap.status = { state: 'ready', ready: true, system: 'QS4', client: '100', user: null }
    const doc: PiDoc = { ...base, id: 'c', docNo: '100000009', stockType: 'blocked', status: 'printed', next: 'count', countIn }
    const html = renderToStaticMarkup(
      <PiDocsSection list={{ system: 'QS4', writeEnabled: true, role: 'admin', canCreate: false, docs: [doc] }} selected={null} busy="c" figuresAt={null}
        onCreate={vi.fn()} onPrint={vi.fn()} onCount={vi.fn()} onPost={vi.fn()} onDelete={vi.fn()} onResolve={vi.fn()} qtyOf={() => null} />,
    )
    return /role="status"[^>]*>(.*?)<\/p>/.exec(html)?.[1] ?? ''
  }

  it('says that MI04 opens with the quantity and serial numbers when they go there', () => {
    const text = busyText({ transaction: 'MI04', serials: true })
    expect(text).toContain('MI04 med antal og serienumre')
    expect(text).not.toContain('ZMS_COUNT_SERIAL')
  })

  it('says that MI04 opens with the quantity for a document without serial numbers', () => {
    const text = busyText({ transaction: 'MI04', serials: false })
    expect(text).toContain('MI04 med antallet')
    expect(text).not.toContain('serienumre')
    expect(text).not.toContain('ZMS_COUNT_SERIAL')
  })

  it('says ZMS_COUNT_SERIAL when the serial numbers go there', () => {
    expect(busyText({ transaction: 'ZMS_COUNT_SERIAL', serials: true })).toContain('ZMS_COUNT_SERIAL (tryk Update Count')
  })
})

describe('PiDocsSection counted documents', () => {
  it('shows how many serial numbers were entered on a counted document', () => {
    sap.status = { state: 'ready', ready: true, system: 'QS4', client: '100', user: null }
    const counted = (docNo: string, entered: PiDoc['entered']): PiDoc => ({ ...base, id: docNo, docNo, stockType: 'blocked', status: 'counted', next: 'post', countedBy: by, entered })
    const html = renderToStaticMarkup(
      <PiDocsSection
        list={{ system: 'QS4', writeEnabled: true, role: 'manager', canCreate: false, docs: [
          counted('100000005', { 'INT1-0': { qty: 12, serials: 12, by: 'a', at: 0 }, 'INT2-0': { qty: 3, serials: 3, by: 'a', at: 0 } }),
          counted('100000006', { 'INT3-0': { qty: 1, serials: 1, by: 'a', at: 0 } }),
          counted('100000007', { R1: { qty: 40, by: 'a', at: 0 } }),
        ] }}
        selected={null} busy={null} figuresAt={null}
        onCreate={vi.fn()} onPrint={vi.fn()} onCount={vi.fn()} onPost={vi.fn()} onDelete={vi.fn()} onResolve={vi.fn()} qtyOf={() => null} />,
    )
    const line = (docNo: string) => html.slice(html.indexOf(docNo), html.indexOf('</li>', html.indexOf(docNo)))
    expect(line('100000005')).toContain('15 serienumre lagt på')
    expect(line('100000006')).toContain('1 serienummer lagt på')
    expect(line('100000007')).not.toContain('serienum')
  })
})

describe('PiDocsSection "Tjek i SAP"', () => {
  const section = (docs: PiDoc[], role: 'manager' | 'admin' | 'user' = 'user') => {
    sap.status = { state: 'ready', ready: true, system: 'PS4', client: '100', user: null }
    return renderToStaticMarkup(
      <PiDocsSection list={{ system: 'PS4', writeEnabled: true, role, canCreate: false, docs }} selected={null} busy={null} figuresAt={null}
        onCreate={vi.fn()} onPrint={vi.fn()} onCount={vi.fn()} onPost={vi.fn()} onDelete={vi.fn()} onResolve={vi.fn()} onStatus={vi.fn()} qtyOf={() => null} />,
    )
  }

  it('is on every document with an SAP number, for everyone in the count, and not on one SAP has not numbered', () => {
    const html = section([
      { ...base, id: 'a', docNo: '105000901', status: 'printed', next: 'count', canNext: false },
      { ...base, id: 'b', docNo: '105000902', status: 'posted', next: null, canNext: false },
      { ...base, id: 'c', docNo: '105000903', status: 'deleted', next: null, canNext: false },
      { ...base, id: 'CPREF1', status: 'creating', next: null, canNext: false },
    ])
    expect(html.match(/Tjek i SAP/g)?.length).toBe(3)
  })

  it('shows a status taken over from SAP with who did it and what SAP showed', () => {
    const html = section([{
      ...base, id: 'a', docNo: '105000901', status: 'deleted', next: null, canNext: false,
      sapChecks: [{ outcome: 'deleted', from: 'printed', sap: { state: 'missing', counted: 'none', posted: 'none', deleted: 'none', reference: '' }, docNo: '105000901', reason: 'Tjek i SAP 15.12.2026 11:00: SAP: findes ikke. Optælling: printet.', resolvedBy: { email: 'mona@x', name: 'Mona', at: 0 } }],
    }], 'manager')
    expect(html).toContain('Rettet til SAP af Mona')
    expect(html).toContain('SAP: findes ikke. Optælling: printet.')
    expect(html).not.toContain('undefined')
  })
})
