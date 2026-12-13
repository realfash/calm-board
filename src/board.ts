export type CardState = 'idle' | 'working' | 'waiting' | 'blocked' | 'permission' | 'done'
export type Filter = 'all' | 'attention' | 'working' | 'unread' | 'done'

export type Card = {
  id: string
  fingerprint: string
  kind: 'workspace' | 'agent'
  title: string
  workspace: string
  project: string | null
  branch: string | null
  agent: string | null
  state: CardState
  attention: boolean
  unread: boolean
  activityAt: number | null
  terminalCount: number | null
}

export type Automation = { title: string; at: number }
export type Counts = Record<Filter, number>
export type Snapshot = {
  revision: number
  items: Card[]
  counts: Counts
  nextAutomation: Automation | null
  limited: boolean
}

export type SnapshotPage = Snapshot & { nextOffset: number | null }
export type ItemAction = { id: string; fingerprint: string }
export type OpenResult = { focusMissed: boolean; readSaved: boolean }
export type PageRequest = { revision: number; offset: number }

declare module 'orca' {
  interface PluginRequests {
    get_snapshot: { input: PageRequest | undefined; output: SnapshotPage }
    refresh: { output: SnapshotPage }
    open_item: { input: ItemAction; output: OpenResult }
    mark_read: { input: ItemAction; output: null }
    mark_all_read: { input: { revision: number }; output: null }
  }

  interface PluginPanelEvents {
    board_snapshot: SnapshotPage
  }
}

export function needsYou(state: CardState): boolean {
  return state === 'waiting' || state === 'blocked' || state === 'permission'
}

export const FILTERS: readonly Filter[] = ['all', 'attention', 'working', 'unread', 'done']

export function matches(card: Card, filter: Filter): boolean {
  if (filter === 'all') return true
  if (filter === 'attention') return card.attention
  if (filter === 'unread') return card.unread
  return card.state === filter
}

export function countCards(cards: readonly Card[]): Counts {
  const counts: Counts = { all: cards.length, attention: 0, working: 0, unread: 0, done: 0 }
  for (const card of cards) {
    if (card.attention) counts.attention++
    if (card.state === 'working') counts.working++
    if (card.unread) counts.unread++
    if (card.state === 'done') counts.done++
  }
  return counts
}
