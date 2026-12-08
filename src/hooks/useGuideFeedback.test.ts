import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuideFeedback, GuideFeedbackSnapshot } from '@/lib/guideFeedback'

// Same isolated hook harness as useLibraryAccessFeed.test.ts: every setState call is recorded, and calling the hook
// again acts as a re-render that sees the last recorded state. The effect runs again only when its deps change.
const harness = vi.hoisted(() => ({ values: [] as unknown[], cleanup: [] as (() => void)[], deps: null as unknown[] | null }))
vi.mock('react', () => ({
  useState: (initial: unknown) => [harness.values.length ? harness.values[harness.values.length - 1] : initial, (next: unknown) => { harness.values.push(next) }],
  useRef: (initial: unknown) => ({ current: initial }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => (() => void) | void, deps?: unknown[]) => {
    if (deps && harness.deps && deps.length === harness.deps.length && deps.every((dep, index) => Object.is(dep, harness.deps?.[index]))) return
    harness.deps = deps ?? null
    const cleanup = effect()
    if (cleanup) harness.cleanup.push(cleanup)
  },
}))
import { useGuideFeedback } from './useGuideFeedback'

const ME = 'me@example.test'
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

const item = (id: string, overrides: Partial<GuideFeedback> = {}): GuideFeedback => ({
  id, library: 'guides', ownerTeamCode: 'SC', guideId: 'guide-1', guideTitle: 'Receiving goods', stepId: 'step-1', stepNumber: '1.1',
  stepText: 'Scan the pallet', type: 'wrong', comment: 'The scanner menu moved', reporterEmail: 'bo@example.test', reporterName: 'Bo Berg',
  reporterTeamCode: 'SC', createdAt: '2026-12-01T08:00:00.000Z', status: 'open', ...overrides,
})

function stubApi(first: GuideFeedbackSnapshot = { toHandle: [], mine: [] }) {
  let changed: (() => void) | null = null
  const api = {
    snapshot: vi.fn(async (): Promise<GuideFeedbackSnapshot> => structuredClone(first)),
    command: vi.fn(async (command: Record<string, unknown>) => item('new', { comment: String(command.comment) })),
    onChanged: vi.fn((callback: () => void) => { changed = callback; return unsubscribe }),
  }
  const unsubscribe = vi.fn(() => { changed = null })
  vi.stubGlobal('window', { electronGuideFeedback: api })
  return { api, unsubscribe, fireChanged: () => changed?.() }
}

beforeEach(() => { harness.values = []; harness.cleanup = []; harness.deps = null })
afterEach(() => { for (const cleanup of harness.cleanup) cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('useGuideFeedback', () => {
  it('reads the snapshot and reads it again when the feedback changes', async () => {
    const handled = { ...item('f1'), notify: true }
    const { api, fireChanged } = stubApi({ toHandle: [handled], mine: [] })
    useGuideFeedback(ME)
    await flush()
    let feed = useGuideFeedback(ME)
    expect(feed.loaded).toBe(true)
    expect(feed.toHandle).toEqual([handled])
    expect(feed.mine).toEqual([])

    const mine = item('f2', { reporterEmail: ME, status: 'fixed', resolvedAt: '2026-12-02T08:00:00.000Z' })
    api.snapshot.mockResolvedValueOnce({ toHandle: [], mine: [mine] })
    fireChanged()
    await flush()
    feed = useGuideFeedback(ME)
    expect(api.snapshot).toHaveBeenCalledTimes(2)
    expect(feed.toHandle).toEqual([])
    expect(feed.mine).toEqual([mine])
  })

  it('does not update the state when a new read returns the same data', async () => {
    const { fireChanged } = stubApi({ toHandle: [{ ...item('f1'), notify: false }], mine: [] })
    useGuideFeedback(ME)
    await flush()
    const updates = harness.values.length
    fireChanged()
    await flush()
    expect(harness.values).toHaveLength(updates)
  })

  it('keeps the last data and logs when a read fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const handled = { ...item('f1'), notify: true }
    const { api, fireChanged } = stubApi({ toHandle: [handled], mine: [] })
    useGuideFeedback(ME)
    await flush()
    api.snapshot.mockRejectedValueOnce(new Error('FEEDBACK_UNAVAILABLE'))
    fireChanged()
    await flush()
    expect(error).toHaveBeenCalled()
    const feed = useGuideFeedback(ME)
    expect(feed.toHandle).toEqual([handled])
    expect(feed.loaded).toBe(true)
  })

  it('is not loaded before the first read has finished, and is loaded after a failed first read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { api } = stubApi()
    let fail: (error: Error) => void = () => {}
    api.snapshot.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    expect(useGuideFeedback(ME).loaded).toBe(false)
    await flush()
    expect(useGuideFeedback(ME).loaded).toBe(false)
    fail(new Error('offline'))
    await flush()
    const feed = useGuideFeedback(ME)
    expect(feed.loaded).toBe(true)
    expect(feed.toHandle).toEqual([])
    expect(feed.mine).toEqual([])
  })

  it('runs one read at a time, and changes during a read give exactly one more read', async () => {
    const { api, fireChanged } = stubApi()
    const pending: Array<(value: GuideFeedbackSnapshot) => void> = []
    api.snapshot.mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
    useGuideFeedback(ME)
    await flush()
    fireChanged()
    fireChanged()
    fireChanged()
    await flush()
    expect(pending).toHaveLength(1)
    pending[0]({ toHandle: [{ ...item('f1'), notify: true }], mine: [] })
    await flush()
    expect(pending).toHaveLength(2)
    const fresh = item('f1', { status: 'in-review' })
    pending[1]({ toHandle: [{ ...fresh, notify: true }], mine: [] })
    await flush()
    expect(api.snapshot).toHaveBeenCalledTimes(2)
    expect(useGuideFeedback(ME).toHandle).toEqual([{ ...fresh, notify: true }])
    fireChanged()
    await flush()
    expect(pending).toHaveLength(3)
  })

  it('sends a command with a new operation id and leaves the read to the change it announces', async () => {
    const { api } = stubApi()
    const feed = useGuideFeedback(ME)
    await flush()
    const created = await feed.command({ type: 'create', library: 'guides', ownerTeamCode: 'SC', guideId: 'guide-1', stepId: 'step-1', feedbackType: 'wrong', comment: 'Wrong menu' })
    await flush()
    expect(created.comment).toBe('Wrong menu')
    const sent = api.command.mock.calls[0][0]
    expect(sent).toMatchObject({ type: 'create', feedbackType: 'wrong', comment: 'Wrong menu' })
    expect(sent.operationId).toMatch(/^[A-Za-z0-9_-]{1,100}$/)
    expect(api.snapshot).toHaveBeenCalledTimes(1)

    await feed.command({ type: 'mark-fixed', feedbackId: 'f1' })
    expect(api.command.mock.calls[1][0].operationId).not.toBe(sent.operationId)
  })

  it('reads the snapshot again when a command fails', async () => {
    const { api } = stubApi()
    const feed = useGuideFeedback(ME)
    await flush()
    api.command.mockRejectedValueOnce(new Error('FEEDBACK_STATE'))
    await expect(feed.command({ type: 'reopen', feedbackId: 'f1' })).rejects.toThrow('FEEDBACK_STATE')
    await flush()
    expect(api.snapshot).toHaveBeenCalledTimes(2)
  })

  it('stops listening when it unmounts', async () => {
    const { unsubscribe } = stubApi()
    useGuideFeedback(ME)
    await flush()
    for (const cleanup of harness.cleanup) cleanup()
    harness.cleanup = []
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('is loaded and empty without the Electron bridge, and a command fails', async () => {
    vi.stubGlobal('window', {})
    useGuideFeedback(ME)
    await flush()
    const feed = useGuideFeedback(ME)
    expect(feed.loaded).toBe(true)
    expect(feed.toHandle).toEqual([])
    await expect(feed.command({ type: 'reopen', feedbackId: 'f1' })).rejects.toThrow('FEEDBACK_UNAVAILABLE')
  })
})
