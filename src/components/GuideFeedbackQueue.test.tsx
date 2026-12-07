import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { HandledGuideFeedback } from '@/lib/guideFeedback'

const feed = vi.hoisted(() => ({ toHandle: [] as HandledGuideFeedback[] }))

vi.mock('@/contexts/LanguageContext', async () => {
  const { translations } = await vi.importActual<typeof import('@/lib/translations')>('@/lib/translations')
  return { useLanguage: () => ({ language: 'da', t: translations.da }) }
})
vi.mock('@/contexts/HubNotificationsContext', () => ({
  useHubNotifications: () => ({ feedback: { toHandle: feed.toHandle, mine: [], loaded: true, command: vi.fn() } }),
}))

import { LibraryProvider } from '@/contexts/LibraryContext'
import { GuideFeedbackQueue } from './GuideFeedbackQueue'

const report = (overrides: Partial<HandledGuideFeedback> & Pick<HandledGuideFeedback, 'id'>): HandledGuideFeedback => ({
  library: 'guides', ownerTeamCode: 'SCT', guideId: 'guide-a', guideTitle: 'Returns', stepId: 'step-1', stepNumber: '1.2', stepText: 'Open the return form',
  type: 'wrong', comment: 'The form moved', reporterEmail: 'anna@example.test', reporterName: 'Anna Berg', reporterTeamCode: 'TCD',
  createdAt: new Date().toISOString(), status: 'open', notify: true, ...overrides,
})

const render = (kind: 'guides' | 'knowledge' = 'guides') =>
  renderToStaticMarkup(<LibraryProvider kind={kind}><GuideFeedbackQueue onFixGuide={vi.fn()} /></LibraryProvider>)

describe('GuideFeedbackQueue', () => {
  it('is hidden when there is nothing to handle in this library', () => {
    feed.toHandle = []
    expect(render()).toBe('')
    feed.toHandle = [report({ id: 'k-1', library: 'knowledge' })]
    expect(render('guides')).toBe('')
  })

  it('shows each report with its step or quote, and only open reports can be fixed', () => {
    feed.toHandle = [
      report({ id: 'open-1' }),
      report({ id: 'review-1', guideId: 'guide-b', guideTitle: 'Packing', stepId: undefined, stepNumber: undefined, stepText: undefined, quote: 'Press the red button', type: 'suggestion', comment: '', proposedText: 'Press Save', status: 'in-review' }),
    ]
    const html = render()
    expect(html).toContain('Fejl og forslag til dine guides (2)')
    expect(html).toContain('Returns')
    expect(html).toContain('Trin 1.2')
    expect(html).toContain('Open the return form')
    expect(html).toContain('Anna Berg (TCD)')
    expect(html).toContain('Packing')
    expect(html).toContain('Press the red button')
    expect(html).toContain('Press Save')
    expect(html).toContain('Under rettelse')
    expect(html.match(/Ret guiden<\/button>/g)).toHaveLength(1)
    expect(html.match(/Afvis<\/button>/g)).toHaveLength(2)
  })
})
