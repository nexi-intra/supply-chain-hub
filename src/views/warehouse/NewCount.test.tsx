import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { SapStatusProvider } from '@/components/warehouse/SapStatusContext'
import type { CountPreview, Kind, WarehouseUser } from '@/types/warehouse'
import { NewCount, PreviewCard } from './NewCount'

const user = (team: string, storageLocations: string[]): WarehouseUser => ({ email: 'trine@example.test', fullName: 'Trine', role: 'user', team, storageLocations, tools: ['counts'], canAdminister: false })
const render = (who: WarehouseUser) => renderToStaticMarkup(<SapStatusProvider><NewCount user={who} onCancel={() => {}} onCreated={() => {}} /></SapStatusProvider>)
const group = (lines: number) => ({ materials: lines, lines, unrestricted: lines, blocked: 0, serials: 0, value: 0 })
const preview = (kinds: Kind[], misplaced: Kind[] = []): CountPreview => ({
  token: 'token',
  summary: {
    slocs: ['D003'],
    groups: { new: group(kinds.includes('new') ? 1 : 0), used: group(kinds.includes('used') ? 1 : 0), accessory: group(kinds.includes('accessory') ? 1 : 0) },
    misplaced: misplaced.map(kind => ({ material: 'INT4300-4921-0', description: '', kind, sloc: 'D001', unrestricted: 1, blocked: 0, suggestions: ['D003'] })),
    excluded: { other: { materials: 0, quantity: 0 }, manual: [] },
  },
  accessoryOutside: [],
  placementSheet: null,
})

describe('NewCount', () => {
  it('offers accessories to TRR', () => {
    expect(render(user('TRR', ['D001', 'D002', 'D003']))).toMatch(/role="radio"[^>]*>Tilbehør</)
  })

  it('calls new terminals unexpected in a TRR preview only where the storage rules do not allow them, and accessories never', () => {
    expect(renderToStaticMarkup(<PreviewCard preview={preview(['accessory'])} team="TRR" />)).not.toMatch(/uventet for TRR/)
    expect(renderToStaticMarkup(<PreviewCard preview={preview(['new', 'used'])} team="TRR" />)).not.toMatch(/uventet for TRR/)
    expect(renderToStaticMarkup(<PreviewCard preview={preview(['new', 'used'], ['new'])} team="TRR" />).match(/uventet for TRR/g)).toHaveLength(1)
    expect(renderToStaticMarkup(<PreviewCard preview={preview(['accessory'], ['accessory'])} team="TRR" />)).not.toMatch(/uventet for TRR/)
  })
})
