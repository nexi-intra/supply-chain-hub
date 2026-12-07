import { useCallback, useEffect, useRef, useState } from 'react'
import { newOperationId } from '@/lib/multiplayerView'
import type { GuideFeedback, GuideFeedbackCommandInput, GuideFeedbackSnapshot } from '@/lib/guideFeedback'

export interface GuideFeedbackFeed extends GuideFeedbackSnapshot {
  /** True once the first read for the current user has finished, also when it failed. */
  loaded: boolean
  /** Sends a command with a new operation id; the snapshot is read again afterwards. */
  command(input: GuideFeedbackCommandInput): Promise<GuideFeedback>
}

interface FeedState extends GuideFeedbackSnapshot {
  /** The user of the last finished read. */
  loadedFor: string | null
}

const EMPTY: GuideFeedbackSnapshot = { toHandle: [], mine: [] }
const bridge = () => (typeof window === 'undefined' ? undefined : window.electronGuideFeedback)

/**
 * The guide feedback the user may handle and their own reports, from main's snapshot. Read on mount and on every
 * `guide-feedback:changed`. A failed read keeps the last data and is logged.
 */
export function useGuideFeedback(userEmail: string): GuideFeedbackFeed {
  const [feed, setFeed] = useState<FeedState>({ ...EMPTY, loadedFor: null })
  const last = useRef<{ state: FeedState; serialized: string }>({ state: feed, serialized: JSON.stringify(EMPTY) })
  const loadRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const api = bridge()
    if (!api) return
    let active = true
    // Reads can overlap (a change during a read); only the most recently started one may commit.
    let latestLoad = 0
    const load = async () => {
      const loadId = ++latestLoad
      let snapshot: GuideFeedbackSnapshot | null = null
      try {
        const value = await api.snapshot()
        snapshot = { toHandle: value.toHandle, mine: value.mine }
      } catch (error) {
        console.error('Could not read guide feedback', error)
      }
      if (!active || loadId !== latestLoad) return
      const current = last.current.state
      // Another user's data is never kept.
      const next = snapshot ?? (current.loadedFor === userEmail ? { toHandle: current.toHandle, mine: current.mine } : EMPTY)
      const serialized = JSON.stringify(next)
      if (serialized === last.current.serialized && current.loadedFor === userEmail) return
      const state = serialized === last.current.serialized ? { ...current, loadedFor: userEmail } : { ...next, loadedFor: userEmail }
      last.current = { state, serialized }
      setFeed(state)
    }
    loadRef.current = () => { void load() }
    void load()
    const stop = api.onChanged(() => { void load() })
    return () => { active = false; loadRef.current = null; stop() }
  }, [userEmail])

  const command = useCallback(async (input: GuideFeedbackCommandInput) => {
    const api = bridge()
    if (!api) throw new Error('FEEDBACK_UNAVAILABLE')
    try {
      return await api.command({ ...input, operationId: newOperationId() })
    } finally {
      // Main only announces a change when it wrote; a repeated operation or a refused command still gets fresh data.
      loadRef.current?.()
    }
  }, [])

  if (!bridge()) return { ...EMPTY, loaded: true, command }
  const { loadedFor, ...rows } = feed
  return loadedFor === userEmail ? { ...rows, loaded: true, command } : { ...EMPTY, loaded: false, command }
}
