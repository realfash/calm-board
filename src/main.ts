import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import { countCards } from './board'
import type { Card, Counts, ItemAction, OpenResult, Snapshot, SnapshotPage } from './board'
import { createCollector, retryDelay } from './collector'
import type { BoardData, CollectedCard } from './collector'

const READ_STORAGE = 'read:records'
const EVENTS = ['agent.status.changed', 'workspace.changed', 'workspace.created', 'workspace.removed'] as const
const DEBOUNCE_MS = 250
const FALLBACK_MS = 15_000
const MIN_REFRESH_MS = 1_000
const PAGE_SIZE = 64

type Reads = Record<string, string>
type BoardStatus = { text: string; tone: 'warning' | 'accent' | 'neutral' }
let stopWorker: (() => void) | undefined

function failure(code: 'invalid_params' | 'conflict' | 'unavailable' | 'action_failed', message: string) {
  return Object.assign(new Error(message), { code })
}

function readKey(id: string): string {
  return 'read:' + id
}

function statusFor(counts: Counts): BoardStatus {
  if (counts.attention) return { text: counts.attention + ' needs you', tone: 'warning' }
  if (counts.working) return { text: counts.working + ' working', tone: 'accent' }
  return { text: 'Calm', tone: 'neutral' }
}

function page(snapshot: Snapshot, offset = 0): SnapshotPage {
  const end = offset + PAGE_SIZE
  return { ...snapshot, items: snapshot.items.slice(offset, end), nextOffset: end < snapshot.items.length ? end : null }
}

function toCard(item: CollectedCard, reads: Reads): Card {
  const { workspaceId, terminalId, initiallyUnread, ...card } = item
  const saved = reads[readKey(item.id)]
  return { ...card, unread: saved === undefined ? initiallyUnread : saved !== item.fingerprint }
}

export default function activate(orca: OrcaWorkerApi): void {
  stopWorker?.()
  const collect = createCollector(orca.host)
  const subscriptions: Disposable[] = []
  let stopped = false
  let records: Reads | undefined
  let reading: Promise<Reads> | undefined
  let data: BoardData | undefined
  let itemsById = new Map<string, CollectedCard>()
  let snapshot: Snapshot | undefined
  let lastContents = ''
  let inFlight: Promise<void> | undefined
  let debounce: ReturnType<typeof setTimeout> | undefined
  let dirty = false
  let nextEventAt = 0
  let nextRefreshAt = 0
  let pendingStatus: BoardStatus | undefined
  let lastStatus = ''
  let writingStatus = false
  let actionTail: Promise<unknown> = Promise.resolve()

  function loadReads(): Promise<Reads> {
    if (records) return Promise.resolve(records)
    if (!reading) {
      reading = orca.storage.get(READ_STORAGE).then(stored => {
        records = Object.fromEntries(Object.entries(stored ?? {}).filter((entry): entry is [string, string] =>
          /^read:[aw]-[a-z0-9]{14}$/.test(entry[0]) && typeof entry[1] === 'string' &&
          /^[a-z0-9]{14}$/.test(entry[1])))
        return records
      }).finally(() => { reading = undefined })
    }
    return reading
  }

  async function updateStatus(): Promise<void> {
    if (writingStatus) return
    writingStatus = true
    try {
      while (!stopped && pendingStatus) {
        const status = pendingStatus
        pendingStatus = undefined
        if (status.text === lastStatus) continue
        try {
          await orca.host.call('statusBar.update', { id: 'calm-status', ...status })
          lastStatus = status.text
        } catch {
          if (!pendingStatus) break // A later refresh retries this write.
        }
      }
    } finally {
      writingStatus = false
    }
  }

  function publish(): void {
    if (stopped || !data) return
    const items = data.items.map(item => toCard(item, records ?? {}))
    const counts = countCards(items)
    const contents = { items, counts, nextAutomation: data.nextAutomation, limited: data.limited }
    const signature = JSON.stringify(contents)
    if (!snapshot || signature !== lastContents) {
      snapshot = { ...contents, revision: Math.max(Date.now(), (snapshot?.revision ?? 0) + 1) }
      lastContents = signature
      orca.panels.post('board_snapshot', page(snapshot))
    }
    pendingStatus = statusFor(counts)
    void updateStatus()
  }

  function armRefresh(): void {
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      if (stopped || !dirty || inFlight) return
      if (Date.now() < nextEventAt || Date.now() < nextRefreshAt) {
        armRefresh()
        return
      }
      void refresh().catch(() => {})
    }, Math.max(0, Math.max(nextEventAt, nextRefreshAt) - Date.now()))
  }

  function schedule(): void {
    if (stopped) return
    dirty = true
    nextEventAt = Date.now() + DEBOUNCE_MS
    armRefresh()
  }

  function refresh(): Promise<void> {
    if (inFlight) return inFlight
    if (stopped) return Promise.reject(failure('unavailable', 'Calm Board is stopping.'))
    if (Date.now() < nextRefreshAt) {
      schedule()
      if (snapshot) return Promise.resolve()
      return Promise.reject(failure('unavailable', 'Calm Board will retry shortly.'))
    }
    dirty = false
    clearTimeout(debounce)
    nextRefreshAt = Date.now() + MIN_REFRESH_MS
    inFlight = Promise.all([collect(), loadReads().catch(() => undefined)]).then(([collected]) => {
      if (stopped) return
      data = collected
      itemsById = new Map(collected.items.map(item => [item.id, item]))
      publish()
    }).catch(error => {
      nextRefreshAt = Math.max(nextRefreshAt, Date.now() + (retryDelay(error) ?? MIN_REFRESH_MS))
      if (data && !data.limited) {
        data = { ...data, limited: true }
        publish()
      }
      throw error
    }).finally(() => {
      inFlight = undefined
      if (dirty) armRefresh()
    })
    return inFlight
  }

  async function getSnapshot(): Promise<Snapshot> {
    if (!snapshot) await refresh()
    if (!snapshot) throw failure('unavailable', 'Calm Board is loading.')
    return snapshot
  }

  function enqueue<T>(action: () => Promise<T>): Promise<T> {
    const next = actionTail.then(() => {
      if (stopped) throw failure('unavailable', 'Calm Board is stopping.')
      return action()
    })
    actionTail = next.catch(() => {})
    return next
  }

  async function saveRead(items: readonly { id: string; fingerprint: string }[]): Promise<void> {
    if (!items.length) return
    const current = await loadReads()
    const updated = { ...current }
    for (const item of items) updated[readKey(item.id)] = item.fingerprint
    // A single durable write keeps Mark all read atomic and avoids one host call per row.
    await orca.storage.set(READ_STORAGE, updated)
    records = updated
    publish()
  }

  function itemFor(input: ItemAction): CollectedCard {
    if (!input || typeof input.id !== 'string' || typeof input.fingerprint !== 'string') {
      throw failure('invalid_params', 'A card ID and fingerprint are required.')
    }
    const item = itemsById.get(input.id)
    if (!item) throw failure('conflict', 'This item is no longer on the board.')
    return item
  }

  subscriptions.push(
    orca.panels.handle('get_snapshot', async input => {
      const current = await getSnapshot()
      if (input === undefined) return page(current)
      if (!input || !Number.isSafeInteger(input.revision) || !Number.isSafeInteger(input.offset) ||
          input.offset < 0 || input.offset % PAGE_SIZE !== 0) {
        throw failure('invalid_params', 'Invalid board page.')
      }
      if (input.revision !== current.revision) return page(current)
      if (input.offset >= current.items.length) {
        throw failure('invalid_params', 'Invalid board page.')
      }
      return page(current, input.offset)
    }),
    orca.panels.handle('refresh', async () => {
      await refresh()
      return page(await getSnapshot())
    }),
    orca.panels.handle('mark_read', input => enqueue(async () => {
      const item = itemFor(input)
      if (input.fingerprint !== item.fingerprint) throw failure('conflict', 'This item changed.')
      await saveRead([item])
      return null
    })),
    orca.panels.handle('mark_all_read', input => enqueue(async () => {
      const current = await getSnapshot()
      if (!input || input.revision !== current.revision) throw failure('conflict', 'The board changed.')
      await saveRead(current.items.filter(item => item.unread))
      return null
    })),
    orca.panels.handle('open_item', input => enqueue(async (): Promise<OpenResult> => {
      const item = itemFor(input)
      const { opened } = await orca.host.call('workspace.open', { workspaceId: item.workspaceId })
      if (!opened) throw failure('action_failed', 'Orca could not open the workspace.')
      let focusMissed = false
      if (item.terminalId && orca.host.has('terminal.focus')) {
        try {
          const { focused } = await orca.host.call('terminal.focus', { terminalId: item.terminalId })
          focusMissed = !focused
        } catch {
          focusMissed = true
        }
      }
      let readSaved = false
      if (input.fingerprint === itemsById.get(item.id)?.fingerprint) {
        try {
          await saveRead([{ id: item.id, fingerprint: input.fingerprint }])
          readSaved = true
        } catch {
          // The workspace has already opened. Report the write failure separately to the panel.
        }
      }
      return { focusMissed, readSaved }
    })),
    ...EVENTS.map(event => orca.events.on(event, schedule))
  )
  const fallback = setInterval(() => { void refresh().catch(() => {}) }, FALLBACK_MS)
  stopWorker = () => {
    stopped = true
    clearTimeout(debounce)
    clearInterval(fallback)
    for (const subscription of subscriptions) subscription.dispose()
  }
  void refresh().catch(() => {})
}

export function deactivate(): void {
  stopWorker?.()
  stopWorker = undefined
}
