import { afterEach, describe, expect, it, vi } from 'vitest'

const appended = vi.hoisted(() => [] as Array<{ key: string; items: Array<{ id: string }> }>)
// The write to M: (up to 30 s per key) is the only thing replaced.
vi.mock('./kvArrays', () => ({
  appendToKvArray: async (key: string, items: Array<{ id: string }>) => { appended.push({ key, items }); return items },
  removeFromKvArray: async () => [],
}))

import { registerSickLeave } from './sickLeave'

afterEach(() => {
  appended.length = 0
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('registerSickLeave', () => {
  it('gives the entry and the manager notice ids from the system generator, in their usual form', async () => {
    const bytes = Array.from({ length: 18 }, (_, index) => index)
    vi.stubGlobal('crypto', { getRandomValues: (target: Uint8Array) => { for (let i = 0; i < target.length; i++) target[i] = bytes.shift() ?? 0; return target } })
    vi.spyOn(Date, 'now').mockReturnValue(36)
    const insecure = vi.spyOn(Math, 'random')

    const { entry } = await registerSickLeave({ reporterEmail: 'anna@example.test', reporterName: 'Anna', userEmail: 'anna@example.test', userName: 'Anna', date: new Date(2026, 11, 3), type: 'self' })

    expect(entry.id).toBe('sick-36-012345678')
    expect(appended.find(write => write.key === 'email-notifications')?.items[0].id).toBe('email-36-9abcdefgh')
    expect(insecure).not.toHaveBeenCalled()
  })
})
