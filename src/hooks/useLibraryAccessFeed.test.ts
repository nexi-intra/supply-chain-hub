import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuideAccessRequest } from '@/lib/types'

// Isolated hook harness (same pattern as useKV.test.ts): every setState call is recorded, and calling the hook
// again acts as a re-render that sees the last recorded state. The effect runs again only when its deps change;
// its cleanups run after each test.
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
import { ACCESS_POLL_MS, useLibraryAccessFeed } from './useLibraryAccessFeed'

type Feed = ReturnType<typeof useLibraryAccessFeed>
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }
const latest = () => harness.values[harness.values.length - 1] as Feed

const row = (id: string, overrides: Partial<GuideAccessRequest> = {}): GuideAccessRequest => ({
  id, guideId: `guide-${id}`, guideTitle: `Guide ${id}`, requestingTeamCode: 'A', requestingUserEmail: 'user@example.test',
  requestingUserName: 'Test User', status: 'pending', requestedAt: '2026-12-01T08:00:00.000Z', ...overrides,
})

function stubWindow(options: { kv?: Record<string, unknown>; teams?: Record<string, unknown[][]>; registry?: boolean } = {}) {
  const kvData = options.kv ?? {}
  const teams = options.teams ?? {}
  const kv = {
    get: vi.fn(async (key: string) => structuredClone(kvData[key])),
    set: vi.fn(async () => {}),
    update: vi.fn(async () => {}),
  }
  const registry = {
    listMyHubs: vi.fn(async () => [{ teamId: 'id-A', folderName: 'A', name: 'A', abbreviation: 'A', home: true, manager: false }]),
    listTeams: vi.fn(async () => Object.keys(teams).concat('A').map(code => ({ teamId: `id-${code}`, folderName: code, name: code, abbreviation: code }))),
    readTeamsKeys: vi.fn(async (requests: Array<{ folderName: string; keys: string[] }>) => requests.map(request => structuredClone(teams[request.folderName] ?? []))),
  }
  vi.stubGlobal('window', options.registry === false ? { kv } : { kv, electronRegistry: registry })
  return { kv, registry, kvData, teams }
}

beforeEach(() => { harness.values = []; harness.cleanup = []; harness.deps = null })
afterEach(() => { for (const cleanup of harness.cleanup) cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('useLibraryAccessFeed', () => {
  it("reads the active team's requests without writing a default", async () => {
    const pending = row('r1', { requestingTeamCode: 'B', requestingUserEmail: 'other@example.test' })
    const { kv } = stubWindow({ kv: { 'guide-access-requests': [pending] } })
    useLibraryAccessFeed('user@example.test', true)
    await flush()
    expect(kv.get.mock.calls.map(call => call[0]).sort()).toEqual(['guide-access-requests', 'knowledge-access-requests'])
    expect(kv.set).not.toHaveBeenCalled()
    expect(kv.update).not.toHaveBeenCalled()
    expect(latest().accessRequests).toEqual({ guides: [pending], knowledge: [] })
  })

  it('does not read the manager rows for a non-manager', async () => {
    const { kv } = stubWindow({ kv: { 'guide-access-requests': [row('r1')] } })
    useLibraryAccessFeed('user@example.test', false)
    await flush()
    expect(kv.get).not.toHaveBeenCalled()
  })

  it('reads my rows from every team except my home team in one readTeamsKeys call', async () => {
    const mine = row('mine', { status: 'approved', requestingUserEmail: 'USER@Example.test' })
    const theirs = row('theirs', { status: 'approved', requestingUserEmail: 'other@example.test' })
    const article = row('article', { status: 'rejected' })
    const { registry } = stubWindow({ teams: { B: [[mine, theirs], []], C: [[], [article]] } })
    useLibraryAccessFeed('user@example.test', false)
    await flush()
    expect(registry.readTeamsKeys).toHaveBeenCalledTimes(1)
    expect(registry.readTeamsKeys).toHaveBeenCalledWith([
      { folderName: 'B', keys: ['guide-access-requests', 'knowledge-access-requests'] },
      { folderName: 'C', keys: ['guide-access-requests', 'knowledge-access-requests'] },
    ])
    expect(latest().myAccessDecisions).toEqual([
      { kind: 'guides', teamCode: 'B', request: mine },
      { kind: 'knowledge', teamCode: 'C', request: article },
    ])
  })

  it('has no decisions without the Electron registry', async () => {
    stubWindow({ registry: false, kv: { 'guide-access-requests': [row('r1')] } })
    useLibraryAccessFeed('user@example.test', true)
    await flush()
    expect(latest().myAccessDecisions).toEqual([])
    expect(latest().accessRequests?.guides).toHaveLength(1)
  })

  it('polls again after ACCESS_POLL_MS and bumps revision only when rows change', async () => {
    vi.useFakeTimers()
    const { registry, teams } = stubWindow({ teams: { B: [[row('mine', { status: 'approved' })], []] } })
    useLibraryAccessFeed('user@example.test', false)
    await vi.advanceTimersByTimeAsync(0)
    expect(latest().revision).toBe(1)
    const updates = harness.values.length

    await vi.advanceTimersByTimeAsync(ACCESS_POLL_MS)
    expect(registry.readTeamsKeys).toHaveBeenCalledTimes(2)
    expect(harness.values).toHaveLength(updates)

    teams.B = [[row('mine', { status: 'revoked', revokedAt: '2026-12-06T08:00:00.000Z' })], []]
    await vi.advanceTimersByTimeAsync(ACCESS_POLL_MS)
    expect(registry.readTeamsKeys).toHaveBeenCalledTimes(3)
    expect(latest().revision).toBe(2)
    expect(latest().myAccessDecisions?.[0].request.status).toBe('revoked')
  })

  it('reads again on refresh()', async () => {
    const { registry } = stubWindow({ teams: { B: [[], []] } })
    const feed = useLibraryAccessFeed('user@example.test', false)
    await flush()
    feed.refresh()
    await flush()
    expect(registry.readTeamsKeys).toHaveBeenCalledTimes(2)
  })

  it('keeps the newest load when an older one finishes last', async () => {
    const { registry } = stubWindow({ teams: { B: [[], []] } })
    const pending: Array<(value: unknown[][][]) => void> = []
    registry.readTeamsKeys.mockImplementation(() => new Promise(resolve => { pending.push(resolve) }))
    const feed = useLibraryAccessFeed('user@example.test', false)
    await flush()
    feed.refresh()
    await flush()
    expect(pending).toHaveLength(2)
    const [resolveA, resolveB] = pending
    const stale = row('mine', { requestingTeamCode: 'A' })
    const handled = row('mine', { requestingTeamCode: 'A', status: 'approved' })
    resolveB([[[handled], []]])
    await flush()
    resolveA([[[stale], []]])
    await flush()
    expect(latest().myAccessDecisions).toEqual([{ kind: 'guides', teamCode: 'B', request: handled }])
  })

  it('keeps the last rows and logs when a read fails', async () => {
    vi.useFakeTimers()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const mine = row('mine', { status: 'approved' })
    const { registry } = stubWindow({ teams: { B: [[mine], []] } })
    useLibraryAccessFeed('user@example.test', false)
    await vi.advanceTimersByTimeAsync(0)
    const updates = harness.values.length
    registry.readTeamsKeys.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(ACCESS_POLL_MS)
    expect(error).toHaveBeenCalled()
    expect(harness.values).toHaveLength(updates)
    expect(latest().myAccessDecisions).toEqual([{ kind: 'guides', teamCode: 'B', request: mine }])
  })

  it('is loaded only after the first load has finished', async () => {
    const { registry } = stubWindow({ teams: { B: [[], []] } })
    let finish: (value: unknown[][][]) => void = () => {}
    registry.readTeamsKeys.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    expect(useLibraryAccessFeed('user@example.test', false).loaded).toBe(false)
    await flush()
    expect(useLibraryAccessFeed('user@example.test', false).loaded).toBe(false)
    finish([[[], []]])
    await flush()
    expect(useLibraryAccessFeed('user@example.test', false).loaded).toBe(true)
  })

  it('is loaded after a failed first load too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { registry } = stubWindow({ teams: { B: [[], []] } })
    registry.readTeamsKeys.mockRejectedValueOnce(new Error('offline'))
    useLibraryAccessFeed('user@example.test', false)
    await flush()
    const feed = useLibraryAccessFeed('user@example.test', false)
    expect(feed.loaded).toBe(true)
    expect(feed.myAccessDecisions).toEqual([])
    expect(feed.revision).toBe(0)
  })

  it('is not loaded again until the load for the new manager state has finished', async () => {
    const pending = row('r1', { requestingTeamCode: 'B', requestingUserEmail: 'other@example.test' })
    const { kv } = stubWindow({ kv: { 'guide-access-requests': [pending] }, teams: { B: [[], []] } })
    useLibraryAccessFeed('user@example.test', false)
    await flush()
    expect(useLibraryAccessFeed('user@example.test', false).loaded).toBe(true)
    let release: () => void = () => {}
    kv.get.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([pending]) }))
    expect(useLibraryAccessFeed('user@example.test', true).loaded).toBe(false)
    await flush()
    expect(useLibraryAccessFeed('user@example.test', true).loaded).toBe(false)
    release()
    await flush()
    const feed = useLibraryAccessFeed('user@example.test', true)
    expect(feed.loaded).toBe(true)
    expect(feed.accessRequests).toEqual({ guides: [pending], knowledge: [] })
  })
})
