import type { StockType } from '@/types/warehouse'

export type CountGroup = 'terminals' | 'accessories'

const TCD_SLOC = 'D000'

/** Whether a new count of `group` and `stockType` may use `sloc`. TCD keeps its blocked stock and accessories in D000; TRR counts both on its own storage locations. */
export function slocAllowed(sloc: string, team: string, stockType: StockType, group: CountGroup): boolean {
  const onlyD000 = team === 'TCD' && (stockType === 'blocked' || group === 'accessories')
  return !onlyD000 || sloc === TCD_SLOC
}
