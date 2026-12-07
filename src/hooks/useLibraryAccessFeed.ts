import { useCallback, useEffect, useRef, useState } from 'react'
import { LIBRARY_KEYS, type LibraryKind } from '@/lib/libraryConfig'
import type { HubNotificationInput } from '@/lib/hubNotifications'
import type { GuideAccessRequest } from '@/lib/types'

export const ACCESS_POLL_MS = 5 * 60 * 1000
// readTeamsKeys accepts at most this many teams per call.
const MAX_TEAMS_PER_READ = 20
const KINDS: readonly LibraryKind[] = ['guides', 'knowledge']

type AccessRequests = HubNotificationInput['accessRequests']
type AccessDecisions = NonNullable<HubNotificationInput['myAccessDecisions']>

export interface LibraryAccessFeed {
  accessRequests: AccessRequests
  myAccessDecisions: HubNotificationInput['myAccessDecisions']
  revision: number
  refresh(): void
}

interface FeedState {
  accessRequests: AccessRequests
  myAccessDecisions: AccessDecisions
  revision: number
}

const normalize = (value: unknown) => String(value || '').trim().toLowerCase()
const asRows = (value: unknown): GuideAccessRequest[] => Array.isArray(value) ? value.filter(Boolean) as GuideAccessRequest[] : []

/**
 * The active team's own request rows. Read with a plain get, never through useKV: its default write could
 * overwrite a request another user has just submitted (see the comment near guideAccessRequests in ManagerPanel).
 */
async function readManagerRows(): Promise<NonNullable<AccessRequests>> {
  const [guides, knowledge] = await Promise.all(KINDS.map(kind => window.kv.get<GuideAccessRequest[]>(LIBRARY_KEYS[kind].requests)))
  return { guides: asRows(guides), knowledge: asRows(knowledge) }
}

/** The user's own rows in every other team; the server only returns the caller's own rows for these keys. */
async function readMyDecisions(userEmail: string): Promise<AccessDecisions> {
  const registry = typeof window === 'undefined' ? undefined : window.electronRegistry
  const me = normalize(userEmail)
  if (!registry || !me) return []
  const [hubs, teams] = await Promise.all([registry.listMyHubs(), registry.listTeams()])
  const home = hubs.find(hub => hub.home)?.folderName
  const others = teams.filter(team => team.folderName !== home).slice(0, MAX_TEAMS_PER_READ)
  if (!others.length) return []
  const keys = KINDS.map(kind => LIBRARY_KEYS[kind].requests)
  const results = await registry.readTeamsKeys(others.map(team => ({ folderName: team.folderName, keys })))
  const decisions: AccessDecisions[number][] = []
  others.forEach((team, teamIndex) => KINDS.forEach((kind, kindIndex) => {
    for (const request of asRows(results[teamIndex]?.[kindIndex])) {
      if (normalize(request.requestingUserEmail) === me) decisions.push({ kind, teamCode: team.folderName, request })
    }
  }))
  return decisions
}

/**
 * Access requests for the notification bell: the active team's rows for managers and the user's own rows in
 * other teams. Read on mount, every ACCESS_POLL_MS and on refresh(); revision only changes with the rows.
 */
export function useLibraryAccessFeed(userEmail: string, isManager: boolean): LibraryAccessFeed {
  const [feed, setFeed] = useState<FeedState>({ accessRequests: undefined, myAccessDecisions: [], revision: 0 })
  const last = useRef<{ state: FeedState; serialized: string }>({ state: feed, serialized: JSON.stringify([undefined, []]) })
  const loadRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    let active = true
    // Loads can overlap (poll and refresh); only the most recently started one may commit.
    let latestLoad = 0
    const load = async () => {
      const loadId = ++latestLoad
      const previous = last.current.state
      const [managerRows, decisions] = await Promise.all([
        isManager
          ? readManagerRows().catch(error => { console.error('Could not read access requests', error); return previous.accessRequests })
          : Promise.resolve(undefined),
        readMyDecisions(userEmail).catch(error => { console.error('Could not read my access decisions', error); return previous.myAccessDecisions }),
      ])
      if (!active || loadId !== latestLoad) return
      const serialized = JSON.stringify([managerRows, decisions])
      if (serialized === last.current.serialized) return
      const state = { accessRequests: managerRows, myAccessDecisions: decisions, revision: last.current.state.revision + 1 }
      last.current = { state, serialized }
      setFeed(state)
    }
    loadRef.current = () => { void load() }
    void load()
    const timer = setInterval(() => { void load() }, ACCESS_POLL_MS)
    return () => { active = false; loadRef.current = null; clearInterval(timer) }
  }, [userEmail, isManager])

  const refresh = useCallback(() => { loadRef.current?.() }, [])
  return { ...feed, refresh }
}
