import { describe, expect, it } from 'vitest'
import { slocAllowed } from './newCountRules'

describe('the storage locations a new count may use', () => {
  it('TCD counts blocked stock and accessories only in D000', () => {
    expect(slocAllowed('D000', 'TCD', 'unrestricted', 'accessories')).toBe(true)
    expect(slocAllowed('D004', 'TCD', 'unrestricted', 'accessories')).toBe(false)
    expect(slocAllowed('D004', 'TCD', 'blocked', 'terminals')).toBe(false)
    expect(slocAllowed('D004', 'TCD', 'unrestricted', 'terminals')).toBe(true)
  })

  it('TRR counts accessories and blocked stock on all its storage locations', () => {
    for (const sloc of ['D001', 'D002', 'D003']) {
      expect(slocAllowed(sloc, 'TRR', 'unrestricted', 'accessories')).toBe(true)
      expect(slocAllowed(sloc, 'TRR', 'blocked', 'accessories')).toBe(true)
    }
  })
})
