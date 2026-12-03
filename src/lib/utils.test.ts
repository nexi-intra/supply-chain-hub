import { afterEach, describe, expect, it, vi } from 'vitest'
import { newId, randomHex, randomSuffix } from './utils'

/** The system generator, handing out `bytes` in order (then 7s), whatever buffer sizes are asked for. */
function stubRandomBytes(bytes: number[]) {
  const queue = [...bytes]
  vi.stubGlobal('crypto', {
    getRandomValues: (target: Uint8Array) => {
      for (let i = 0; i < target.length; i++) target[i] = queue.length ? queue.shift()! : 7
      return target
    },
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('random ids', () => {
  it('randomSuffix maps bytes from the system generator to 0-9a-z and skips the bytes that would skew it', () => {
    // 0→0, 1→1, 35→z, 36→0, 251→z; 255 is above 251 (7 × 36 − 1) and is skipped; 10→a.
    stubRandomBytes([0, 1, 35, 36, 251, 255, 10])
    expect(randomSuffix(6)).toBe('01z0za')
  })

  it('randomHex gives two lowercase hex digits per byte', () => {
    stubRandomBytes([0, 15, 16, 255])
    expect(randomHex(4)).toBe('000f10ff')
  })

  it('newId keeps its form: prefix, time in base 36 and six random characters', () => {
    stubRandomBytes([0, 1, 35, 36, 251, 10])
    vi.spyOn(Date, 'now').mockReturnValue(36)
    expect(newId('guide')).toBe('guide_10_01z0za')
  })

  it('never takes its randomness from Math.random', () => {
    const insecure = vi.spyOn(Math, 'random')
    newId('guide')
    randomSuffix(9)
    randomHex(32)
    expect(insecure).not.toHaveBeenCalled()
  })
})
