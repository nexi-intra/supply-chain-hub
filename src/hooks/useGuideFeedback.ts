import { useCallback, useEffect, useRef, useState } from 'react'
import { newOperationId } from '@/lib/multiplayerView'
import type { GuideFeedback, GuideFeedbackCommandInput, GuideFeedbackSnapshot } from '@/lib/guideFeedback'

export interface GuideFeedbackFeed extends GuideFeedbackSnapshot {
  /** True once the first read for the current user has finished, also when it failed. */
  loaded: boolean
  /** Sends a command with a new operation id; the change it announces (or a failure) reads the snapshot again. */
  command(input: GuideFeedbackCommandInput): Promise<GuideFeedback>
}

interface FeedState extends GuideFeedbackSnapshot {
  /** The user of the last finished read. */
  loadedFor: string | null
}

const EMPTY: GuideFeedbackSnapshot = { toHandle: [], mine: [] }
const bridge = () => (typeof window === 'undefined' ? undefined : window.electronGuideFeedback)

interface Flight {
  running: boolean
  /** A read was asked for while one ran. */
  again: boolean
  /** The read for the current user; each pass takes the newest, so a user switch mid-read still reads for the new user. */
  read: (() => Promise<void>) | null
}

function requestRead(flight: Flight) {
  if (flight.running) { flight.again = true; return }
  flight.running = true
  void (async () => {
    try {
      do {
        flight.again = false
        await flight.read?.()
      } while (flight.again)
    } finally {
      flight.running = false
    }
  })()
}

/**
 * The guide feedback the user may handle and their own reports, from main's snapshot. Read on mount and on every
 * `guide-feedback:changed`. A failed read keeps the last data and is logged. Only one read runs at a time; asking
 * for more while it runs gives exactly one read after it.
 */
export function useGuideFeedback(userEmail: string): GuideFeedbackFeed {
  const [feed, setFeed] = useState<FeedState>({ ...EMPTY, loadedFor: null })
  const last = useRef<{ state: FeedState; serialized: string }>({ state: feed, serialized: JSON.stringify(EMPTY) })
  const flight = useRef<Flight>({ running: false, again: false, read: null })

  useEffect(() => {
    const api = bridge()
    if (!api) return
    let active = true
    const load = async () => {
      let snapshot: GuideFeedbackSnapshot | null = null
      try {
        const value = await api.snapshot()
        snapshot = { toHandle: value.toHandle, mine: value.mine }
      } catch (error) {
        console.error('Could not read guide feedback', error)
      }
      if (!active) return
      const current = last.current.state
      // Another user's data is never kept.
      const next = snapshot ?? (current.loadedFor === userEmail ? { toHandle: current.toHandle, mine: current.mine } : EMPTY)
      const serialized = JSON.stringify(next)
      if (serialized === last.current.serialized && current.loadedFor === userEmail) return
      const state = serialized === last.current.serialized ? { ...current, loadedFor: userEmail } : { ...next, loadedFor: userEmail }
      last.current = { state, serialized }
      setFeed(state)
    }
    const reads = flight.current
    reads.read = load
    requestRead(reads)
    const stop = api.onChanged(() => requestRead(reads))
    return () => { active = false; if (reads.read === load) reads.read = null; stop() }
  }, [userEmail])

  const command = useCallback(async (input: GuideFeedbackCommandInput) => {
    const api = bridge()
    if (!api) throw new Error('FEEDBACK_UNAVAILABLE')
    try {
      return await api.command({ ...input, operationId: newOperationId() })
    } catch (error) {
      // A command that succeeds always writes, and main's change announcement reads the snapshot. A refused one does not.
      requestRead(flight.current)
      throw error
    }
  }, [])

  if (!bridge()) return { ...EMPTY, loaded: true, command }
  const { loadedFor, ...rows } = feed
  return loadedFor === userEmail ? { ...rows, loaded: true, command } : { ...EMPTY, loaded: false, command }
}
