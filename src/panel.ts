import type { Card, Filter, Snapshot, SnapshotPage } from './board'
import { FILTERS } from './board'
import { createI18n } from './i18n'
import { countCards, DONE_PREVIEW, groupsFor, searchCards } from './panel-model'

const api = window.orca?.plugin
const i18n = createI18n(window.orca?.locale)
const copy = i18n.controls
document.documentElement.lang = i18n.language

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T
}
function create<K extends keyof HTMLElementTagNameMap>(tag: K, css = '', text?: string) {
  const node = document.createElement(tag)
  if (css) node.className = css
  if (text !== undefined) node.textContent = text
  return node
}
function label(node: HTMLElement, text: string) {
  node.title = text
  node.setAttribute('aria-label', text)
}

const el = {
  top: element('top'), dot: element('board-dot'), search: element('search'),
  searchInput: element<HTMLInputElement>('search-input'), searchToggle: element('search-toggle'),
  refresh: element<HTMLButtonElement>('refresh'), markAll: element<HTMLButtonElement>('mark-all'),
  filters: element('filters'), list: element('list'), notice: element('notice'),
  automation: element('automation'), limited: element('limited')
}
const paths = {
  chevron: 'm6 9 6 6 6-6',
  check: 'm17 6-10 10-4-4m19-2-7 7-2-2'
}
function icon(name: keyof typeof paths) {
  const namespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(namespace, 'svg')
  const path = document.createElementNS(namespace, 'path')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}
function actionButton(name: string, graphic: keyof typeof paths, css = '') {
  const button = create('button', 'icon-button ' + css)
  button.type = 'button'
  label(button, name)
  button.append(icon(graphic))
  return button
}

let snapshot: Snapshot | undefined
let latestRevision = 0
let hydrating: { revision: number; promise: Promise<void> } | undefined
let loadFailed = false
let filter: Filter = 'all'
let query = ''
let expandedDone = false
let refreshing = false
let markingAll = false
let noticeTimer: ReturnType<typeof setTimeout> | undefined
const detailsOpen = new Set<string>()
const pending = new Set<string>()

label(el.searchToggle, copy.search + ' (/)')
label(el.refresh, copy.refresh)
label(el.markAll, copy.markAll)
label(el.limited, copy.limited)
el.searchInput.placeholder = copy.searchHint
el.searchInput.setAttribute('aria-label', copy.searchHint)
el.filters.setAttribute('aria-label', copy.filters)

const tabs = new Map(FILTERS.map((value, index) => {
  const button = create('button', 'filter', i18n.filter(value))
  const count = create('span', 'filter-count')
  count.setAttribute('aria-hidden', 'true')
  button.id = 'filter-' + value
  button.type = 'button'
  button.dataset.filter = value
  button.setAttribute('role', 'tab')
  button.setAttribute('aria-controls', el.list.id)
  button.append(count)
  button.addEventListener('click', () => setFilter(value))
  button.addEventListener('keydown', event => {
    const keys: Record<string, number> = {
      ArrowLeft: (index + FILTERS.length - 1) % FILTERS.length,
      ArrowRight: (index + 1) % FILTERS.length,
      Home: 0, End: FILTERS.length - 1
    }
    const target = keys[event.key]
    if (typeof target !== 'number') return
    event.preventDefault()
    setFilter(FILTERS[target])
    tabs.get(filter)?.button.focus()
  })
  el.filters.append(button)
  return [value, { button, count }] as const
}))

function announce(message: string, isError = false) {
  clearTimeout(noticeTimer)
  el.notice.hidden = false
  el.notice.dataset.error = String(isError)
  el.notice.textContent = message
  noticeTimer = setTimeout(() => { el.notice.hidden = true }, isError ? 5200 : 2400)
}

function setFilter(value: Filter) {
  if (value === filter) return
  filter = value
  expandedDone = false
  el.list.scrollTop = 0
  render()
}

function setSearch(open: boolean) {
  el.search.hidden = !open
  el.top.classList.toggle('searching', open)
  el.searchToggle.setAttribute('aria-expanded', String(open))
  if (open) {
    el.searchInput.focus()
    return
  }
  el.searchInput.value = ''
  query = ''
  el.searchToggle.focus()
  render()
}

function renderChrome(cards: Card[]) {
  const counts = query.trim() ? countCards(cards) : snapshot?.counts
  const attention = Boolean(snapshot?.counts.attention)
  const working = Boolean(snapshot?.counts.working)
  el.dot.dataset.state = attention ? 'attention' : working ? 'working' : 'calm'
  label(el.dot, attention ? copy.attention : working ? copy.working : copy.calm)

  for (const [value, { button, count }] of tabs) {
    const active = filter === value
    button.setAttribute('aria-selected', String(active))
    button.tabIndex = active ? 0 : -1
    const amount = counts?.[value] ?? 0
    count.textContent = amount ? String(amount) : ''
    button.setAttribute('aria-label', i18n.filter(value) + (amount ? ' (' + amount + ')' : ''))
  }
  el.list.setAttribute('aria-labelledby', 'filter-' + filter)
  el.refresh.disabled = refreshing
  el.refresh.classList.toggle('spinning', refreshing)
  el.markAll.disabled = markingAll || !snapshot?.counts.unread

  const next = snapshot?.nextAutomation
  const footerText = next
    ? copy.next + ' · ' + i18n.time(next.at) + ' · ' + next.title
    : snapshot ? copy.noAutomation : '…'
  el.automation.className = 'one-line'
  el.automation.textContent = footerText
  el.automation.title = footerText
  el.limited.hidden = !snapshot?.limited
}

function detailFor(card: Card) {
  const detail = create('dl', 'details')
  detail.id = 'details-' + card.id
  detail.hidden = !detailsOpen.has(card.id)
  const values = [
    [copy.workspace, card.workspace], [copy.project, card.project], [copy.branch, card.branch],
    [copy.agent, card.agent], [copy.terminals, card.terminalCount],
    [copy.activity, card.activityAt === null ? null : i18n.time(card.activityAt)]
  ] as const
  for (const [name, value] of values) {
    if (value === null) continue
    const row = create('div')
    row.append(create('dt', '', name), create('dd', '', String(value)))
    detail.append(row)
  }
  return detail
}

function rowFor(card: Card) {
  const row = create('li', 'row' + (detailsOpen.has(card.id) ? ' open' : ''))
  row.dataset.state = card.state
  row.dataset.attention = String(card.attention)
  row.dataset.unread = String(card.unread)

  const main = create('button', 'row-main')
  main.type = 'button'
  main.dataset.focusKey = 'open-' + card.id
  main.disabled = pending.has(card.id)
  label(main, [copy.open + ' ' + card.title, i18n.state(card.state)].join(' · '))
  main.addEventListener('click', () => void runCard(card, 'open_item'))

  const dot = create('span', 'row-dot')
  dot.dataset.state = card.state
  dot.setAttribute('aria-hidden', 'true')
  const rowCopy = create('span', 'row-copy')
  const title = create('span', 'row-title', card.title)
  const subtitle = card.kind === 'agent' ? [card.workspace, card.agent] : [card.project, card.branch]
  rowCopy.append(title, create('span', 'row-subtitle', subtitle.filter(Boolean).join(' · ') || card.workspace))
  const state = create('span', 'row-state' + (card.unread ? ' unread-indicator' : ''), i18n.state(card.state))
  main.append(dot, rowCopy, state)

  const actions = create('div', 'row-actions')
  if (card.unread) {
    const read = actionButton(copy.mark, 'check')
    read.disabled = pending.has(card.id)
    read.dataset.focusKey = 'read-' + card.id
    read.addEventListener('click', () => void runCard(card, 'mark_read'))
    actions.append(read)
  }
  const detail = detailFor(card)
  const details = actionButton(copy.details, 'chevron', 'details-button')
  details.dataset.focusKey = 'details-' + card.id
  details.setAttribute('aria-controls', detail.id)
  details.setAttribute('aria-expanded', String(!detail.hidden))
  details.addEventListener('click', () => {
    if (detailsOpen.has(card.id)) detailsOpen.delete(card.id)
    else detailsOpen.add(card.id)
    detail.hidden = !detailsOpen.has(card.id)
    row.classList.toggle('open', !detail.hidden)
    details.setAttribute('aria-expanded', String(!detail.hidden))
  })
  actions.append(details)
  row.append(main, actions, detail)
  return row
}

function render() {
  const cards = searchCards(snapshot?.items ?? [], query)
  renderChrome(cards)
  const searched = Boolean(query.trim())
  const groups = groupsFor(cards, filter, expandedDone || searched)
  const focus = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.focusKey : undefined
  const top = el.list.scrollTop
  const body = document.createDocumentFragment()
  el.list.setAttribute('aria-busy', String(!snapshot && !loadFailed))
  if (!groups.length) {
    const empty = snapshot
      ? searched ? copy.noMatches : i18n.empty(filter)
      : loadFailed ? copy.unavailable : copy.loading
    body.append(create('p', 'empty', empty))
  }
  for (const group of groups) {
    const section = create('section', 'group')
    const heading = create('h2', 'group-heading', i18n.group(group.id))
    heading.dataset.group = group.id
    heading.append(create('span', 'group-count', String(group.total)))
    const rows = create('ul', 'rows')
    rows.append(...group.items.map(rowFor))
    section.append(heading, rows)
    if (group.id === 'done' && !searched && group.total > DONE_PREVIEW) {
      const toggle = create('button', 'history-toggle', group.hidden ? i18n.showDone(group.hidden) : i18n.hideDone)
      toggle.type = 'button'
      toggle.dataset.focusKey = 'history'
      rows.id = 'done-history'
      toggle.setAttribute('aria-controls', rows.id)
      toggle.setAttribute('aria-expanded', String(expandedDone))
      toggle.append(icon('chevron'))
      toggle.addEventListener('click', () => {
        expandedDone = !expandedDone
        render()
      })
      section.append(toggle)
    }
    body.append(section)
  }
  el.list.replaceChildren(body)
  el.list.scrollTop = top
  if (focus) {
    const buttons = Array.from(el.list.querySelectorAll<HTMLButtonElement>('[data-focus-key]'))
    const target = buttons.find(button => button.dataset.focusKey === focus && !button.disabled)
    const alternative = focus.startsWith('read-') ? buttons.find(button =>
      button.dataset.focusKey === 'open-' + focus.slice(5) && !button.disabled) : undefined
    const preferred = target ?? alternative ?? el.list
    preferred.focus({ preventScroll: true })
  }
}

function accept(first: SnapshotPage): Promise<void> {
  if (!api || first.revision < latestRevision || first.revision === snapshot?.revision) {
    return Promise.resolve()
  }
  if (hydrating?.revision === first.revision) return hydrating.promise
  latestRevision = first.revision
  const promise = hydrate(first, api).finally(() => {
    if (hydrating?.revision === first.revision) hydrating = undefined
  })
  hydrating = { revision: first.revision, promise }
  return promise
}

async function hydrate(first: SnapshotPage, connection: NonNullable<typeof api>) {
  const items = [...first.items]
  let offset = first.nextOffset
  while (offset !== null) {
    const next = await connection.request('get_snapshot', { revision: first.revision, offset })
    if (first.revision !== latestRevision) return
    if (next.revision !== first.revision) {
      await accept(next)
      return
    }
    items.push(...next.items)
    offset = next.nextOffset
  }
  if (first.revision !== latestRevision || first.revision === snapshot?.revision) return
  const ids = new Set(items.map(item => item.id))
  for (const id of detailsOpen) if (!ids.has(id)) detailsOpen.delete(id)
  snapshot = { revision: first.revision, items, counts: first.counts, nextAutomation: first.nextAutomation, limited: first.limited }
  loadFailed = false
  render()
}

function loadError() {
  if (!snapshot) {
    loadFailed = true
    render()
  }
}

async function runCard(card: Card, name: 'mark_read' | 'open_item') {
  if (!api || pending.has(card.id)) return
  const focus = document.activeElement as HTMLElement | null
  pending.add(card.id)
  render()
  try {
    const input = { id: card.id, fingerprint: card.fingerprint }
    if (name === 'mark_read') await api.request(name, input)
    else {
      const result = await api.request(name, input)
      if (result.focusMissed || !result.readSaved) {
        const note = result.focusMissed
          ? result.readSaved ? copy.focusMissed : copy.focusAndReadMissed
          : copy.openedUnread
        announce(note, true)
      }
    }
    await api.request('get_snapshot').then(accept).catch(loadError)
  } catch {
    announce(name === 'mark_read' ? copy.readFailed : copy.openFailed, true)
  } finally {
    pending.delete(card.id)
    render()
    if (document.activeElement === el.list && focus?.dataset.focusKey) {
      const key = focus.dataset.focusKey
      const buttons = Array.from(el.list.querySelectorAll<HTMLButtonElement>('[data-focus-key]'))
      const rowButton = buttons.find(button => button.dataset.focusKey === key) ??
        buttons.find(button => button.dataset.focusKey === 'open-' + card.id)
      rowButton?.focus({ preventScroll: true })
    }
  }
}

el.refresh.addEventListener('click', async () => {
  if (!api || refreshing) return
  refreshing = true
  render()
  try {
    await accept(await api.request('refresh'))
  } catch {
    loadError()
    announce(copy.refreshFailed, true)
  } finally {
    refreshing = false
    render()
  }
})

el.markAll.addEventListener('click', async () => {
  if (!api || markingAll || !snapshot) return
  markingAll = true
  render()
  try {
    await api.request('mark_all_read', { revision: snapshot.revision })
    announce(copy.allRead)
    await accept(await api.request('get_snapshot'))
  } catch {
    announce(copy.readFailed, true)
  } finally {
    markingAll = false
    render()
  }
})

el.searchToggle.addEventListener('click', () => setSearch(el.search.hidden))
el.searchInput.addEventListener('input', () => {
  query = el.searchInput.value
  el.list.scrollTop = 0
  render()
})
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape' && !el.search.hidden) {
    event.preventDefault()
    setSearch(false)
  }
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey &&
      !(event.target instanceof HTMLInputElement)) {
    event.preventDefault()
    setSearch(true)
  }
})

render()
if (api) {
  api.on('board_snapshot', first => { void accept(first).catch(loadError) })
  void api.request('get_snapshot').then(accept).catch(loadError)
} else loadError()
