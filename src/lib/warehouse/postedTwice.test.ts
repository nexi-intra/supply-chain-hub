import { describe, expect, it } from 'vitest'
import type { CountDocRow } from '@/types/warehouse'
import { mayPostTwice } from './postedTwice'

const row = (extra: Partial<CountDocRow>) => ({ material: 'R1', sloc: 'D001', stockType: 'unrestricted', serialManaged: false, diff: -5, postedElsewhere: ['D003'], ...extra }) as CountDocRow

describe('mayPostTwice', () => {
  it('finds a difference without serial numbers whose material is posted on another storage location', () => {
    expect(mayPostTwice([row({})])).toHaveLength(1)
  })

  it('leaves out what cannot be posted twice: no difference, serial numbers, or posted nowhere else', () => {
    expect(mayPostTwice([row({ diff: 0 }), row({ serialManaged: true }), row({ postedElsewhere: undefined })])).toEqual([])
  })
})
