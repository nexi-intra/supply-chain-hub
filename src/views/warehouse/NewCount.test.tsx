import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SapStatusProvider } from '@/components/warehouse/SapStatusContext'
import type { WarehouseUser } from '@/types/warehouse'
import { NewCount } from './NewCount'

const user = (team: string, storageLocations: string[]): WarehouseUser => ({ email: 'trine@example.test', fullName: 'Trine', role: 'user', team, storageLocations, tools: ['counts'], canAdminister: false })
const render = (who: WarehouseUser) => renderToStaticMarkup(<SapStatusProvider><NewCount user={who} onCancel={() => {}} onCreated={() => {}} /></SapStatusProvider>)

describe('NewCount', () => {
  it('offers accessories to TRR', () => {
    expect(render(user('TRR', ['D001', 'D002', 'D003']))).toMatch(/role="radio"[^>]*>Tilbehør</)
  })
})
