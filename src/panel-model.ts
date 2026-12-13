import { countCards, matches } from './board'
import type { Card, Filter } from './board'

export { countCards, matches }
export type GroupId = 'attention' | 'working' | 'unread' | 'done' | 'idle'
export const DONE_PREVIEW = 6
const GROUP_ORDER: readonly GroupId[] = ['attention', 'working', 'unread', 'done', 'idle']

export function searchCards(cards: readonly Card[], query: string): Card[] {
  const words = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean)
  return cards.filter(card => {
    const text = [card.title, card.workspace, card.project, card.branch, card.agent]
      .join('\n').normalize('NFKC').toLowerCase()
    return words.every(word => text.includes(word))
  })
}

export function groupOf(card: Card): GroupId {
  if (card.attention) return 'attention'
  if (card.state === 'working' || card.state === 'done') return card.state
  return card.unread ? 'unread' : 'idle'
}

export function groupsFor(cards: readonly Card[], filter: Filter, doneExpanded: boolean) {
  const groups: Record<GroupId, Card[]> = { attention: [], working: [], unread: [], done: [], idle: [] }
  for (const card of cards) if (matches(card, filter)) groups[groupOf(card)].push(card)
  return GROUP_ORDER.filter(id => groups[id].length > 0).map(id => {
    const rows = groups[id]
    const total = rows.length
    const items = id === 'done' && !doneExpanded ? rows.slice(0, DONE_PREVIEW) : rows
    return { id, items, hidden: total - items.length, total }
  })
}
