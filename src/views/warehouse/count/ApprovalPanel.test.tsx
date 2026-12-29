import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import type { Approval, CountState } from '@/types/warehouse'
import type { PanelProps } from './CountView'

type ButtonProps = { onClick?: () => void; disabled?: boolean; children?: ReactNode }
type InputProps = { value?: string; onChange: (event: { target: { value: string } }) => void; 'aria-label'?: string }

const harness = vi.hoisted(() => ({
  state: [] as unknown[], stateIndex: 0,
  buttons: [] as ButtonProps[],
  inputs: [] as InputProps[],
}))

vi.mock('react', async original => ({ ...await original<typeof import('react')>(),
  useState(initial: unknown) {
    const index = harness.stateIndex++
    if (!(index in harness.state)) harness.state[index] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [harness.state[index], (next: unknown) => { harness.state[index] = typeof next === 'function' ? (next as (value: unknown) => unknown)(harness.state[index]) : next }]
  },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }))
vi.mock('@/components/ui/button', () => ({ Button: (props: ButtonProps) => { harness.buttons.push(props); return <button disabled={props.disabled}>{props.children}</button> } }))
vi.mock('@/components/ui/input', () => ({ Input: (props: InputProps) => { harness.inputs.push(props); return <input aria-label={props['aria-label']} defaultValue={props.value} /> } }))
vi.mock('@/components/ui/dialog', async () => {
  const { createElement } = await vi.importActual<typeof import('react')>('react')
  const Frame = ({ children }: { children?: ReactNode }) => createElement('div', { 'data-dialog': '' }, children)
  return { Dialog: Frame, DialogContent: Frame, DialogDescription: Frame, DialogFooter: Frame, DialogHeader: Frame, DialogTitle: Frame }
})
vi.mock('./UnsentPcs', () => ({ UnsentPcsNotice: () => null }))
vi.mock('./FoundElsewhere', () => ({ FoundElsewhereDialog: () => null }))

import { ApprovalPanel } from './ApprovalPanel'

const person = { email: 'christian@example.test', name: 'Christian' }
const unpost = vi.fn(async (_request: { id: string; material: string; reason: string }) => ({ status: 'approved' }))
const approval = vi.fn(async (_request: { id: string; material: string; status: string; comment: string }) => ({}))
const optimistic = vi.fn(async (_patch: unknown, write: () => Promise<unknown>) => { await write(); return true })

function stateWith(approvals: Record<string, Approval>) {
  return {
    rows: [{ material: 'R162-0717', description: 'Terminal', kind: 'new', sapQty: 5, counted: 4, diff: -1, valueDiff: null, countedAfter: 0 }],
    lines: [], approvals, me: { isManager: true }, statusLocked: false, approvedWithSerialLines: [], unsentPcs: [],
  } as unknown as CountState
}

let current: CountState
function render() {
  harness.stateIndex = 0
  harness.buttons = []
  harness.inputs = []
  return renderToStaticMarkup(<ApprovalPanel {...{ id: 'count-1', state: current, optimistic, person } as unknown as PanelProps} />)
}

const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : ''
const button = (label: string) => harness.buttons.filter(props => text(props.children).trim() === label).pop()
const reasonInput = () => harness.inputs.find(props => props['aria-label'] === 'Hvorfor?')

beforeEach(() => {
  harness.state = []
  unpost.mockClear()
  approval.mockClear()
  optimistic.mockClear()
  // Like Electron: prompt() is not supported and throws.
  vi.stubGlobal('window', {
    prompt: () => { throw new Error('prompt() is not supported.') },
    electronWarehouse: { counts: { unpost, approval } },
  })
})

describe('ApprovalPanel without window.prompt (Electron)', () => {
  it('"Fortryd bogført" asks for the reason in the app and undoes the mark', async () => {
    current = stateWith({ 'R162-0717': { status: 'posted', by: person, at: 1, postedBy: person, postedAt: 2 } as Approval })
    render()
    expect(() => button('Fortryd bogført')!.onClick!()).not.toThrow()
    let html = render()
    expect(html).toContain('Fortryd Bogført i SAP for R162-0717')
    expect(button('Fortryd bogført')?.disabled).toBe(true)

    reasonInput()!.onChange({ target: { value: '  Trykket ved en fejl  ' } })
    html = render()
    expect(button('Fortryd bogført')?.disabled).toBe(false)
    button('Fortryd bogført')!.onClick!()
    await vi.waitFor(() => expect(unpost).toHaveBeenCalledWith({ id: 'count-1', material: 'R162-0717', reason: 'Trykket ved en fejl' }))
    expect(render()).not.toContain('Fortryd Bogført i SAP for R162-0717')
  })

  it('closing the dialog undoes nothing', () => {
    current = stateWith({ 'R162-0717': { status: 'posted', by: person, at: 1, postedBy: person, postedAt: 2 } as Approval })
    render()
    button('Fortryd bogført')!.onClick!()
    render()
    button('Luk')!.onClick!()
    expect(render()).not.toContain('Fortryd Bogført i SAP for R162-0717')
    expect(unpost).not.toHaveBeenCalled()
  })

  it('names the storage locations a posted material is not posted on yet', () => {
    current = stateWith({ 'R162-0717': { status: 'posted', by: person, at: 1, postedBy: person, postedAt: 2 } as Approval })
    expect(render()).not.toContain('Ikke bogført endnu')
    const row = current.rows[0]
    current.rows = [{ ...row, sloc: 'D003', stockType: 'unrestricted' }, { ...row, sloc: 'D002', stockType: 'blocked', notPosted: true }, { ...row, sloc: 'D001', stockType: 'unrestricted', sapQty: 0, counted: 0, notPosted: true }]
    expect(render()).toContain('Ikke bogført endnu: D002 blocked<')
  })

  it('has no "Bogført i SAP" button: that status comes from posting the SAP document', () => {
    current = stateWith({ 'R162-0717': { status: 'approved', by: person, at: 1 } as Approval })
    render()
    expect(button('Bogført i SAP')).toBeUndefined()
    expect(button('Nulstil')).toBeDefined()
  })

  it('"Tilbage" asks why in the app and sends the material back with the comment', async () => {
    current = stateWith({ 'R162-0717': { status: 'submitted', by: person, at: 1 } as Approval })
    render()
    expect(() => button('Tilbage')!.onClick!()).not.toThrow()
    expect(render()).toContain('Send R162-0717 tilbage til optælling')
    reasonInput()!.onChange({ target: { value: 'Tæl reol 3 igen' } })
    render()
    button('Send tilbage')!.onClick!()
    await vi.waitFor(() => expect(approval).toHaveBeenCalledWith({ id: 'count-1', material: 'R162-0717', status: 'returned', comment: 'Tæl reol 3 igen' }))
  })
})
