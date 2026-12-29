import type { CountDocRow } from '@/types/warehouse'

/**
 * Lines whose difference could be posted twice: the material is posted on another storage location, and before 1.7.4 this
 * line could not get a document here, so somebody may have posted it directly in SAP. Serial numbers are safe: their list
 * comes from what SAP has today.
 */
export function mayPostTwice(rows: CountDocRow[]): CountDocRow[] {
  return rows.filter(row => !row.serialManaged && Boolean(row.diff) && Boolean(row.postedElsewhere?.length))
}
