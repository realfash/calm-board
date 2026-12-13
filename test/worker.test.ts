import { hostError, mockHost, mountWorker, test } from 'orca/testing'
import * as worker from '../src/main'
import { agent, assert, equal, NOW, rejects, workspace } from './fixtures'
import type { Workspace } from './fixtures'
import type { JsonValue } from 'orca/host'

function makeHost(rows: Workspace[], storage?: Record<string, JsonValue>) {
  return mockHost({
    storage,
    results: {
      'workspace.list': { workspaces: rows, truncated: false },
      'agents.list': { agents: [] },
      'automation.list': { automations: [], truncated: false },
      'workspace.open': { opened: true },
      'terminal.focus': { focused: true },
      'statusBar.update': { ok: true }
    }
  })
}

test('publishes a snapshot and status bar tone with the documented SDK calls', async () => {
  const host = makeHost([workspace('build', 'working'), workspace('review', 'permission'), workspace('old', 'done')])
  const app = await mountWorker(worker, { host })
  try {
    const snapshot = await app.request('get_snapshot')
    equal(snapshot.counts, { all: 3, attention: 1, working: 1, unread: 3, done: 1 })
    assert(app.posts.some(post => post.event === 'board_snapshot'))
    equal(host.callsOf('statusBar.update'), [{ id: 'calm-status', text: '1 needs you', tone: 'warning' }])
    equal(app.refusals, [])
  } finally {
    await app.deactivate()
  }
})

test('opens a workspace and focuses the matching terminal before saving its read state', async () => {
  const host = makeHost([workspace('build', 'working')])
  host.respond('agents.list', { agents: [agent('terminal-one', 'working')] })
  const app = await mountWorker(worker, { host })
  try {
    const [item] = (await app.request('get_snapshot')).items
    equal(item.unread, true)
    equal(await app.request('open_item', item), { focusMissed: false, readSaved: true })
    equal(host.callsOf('workspace.open'), [{ workspaceId: 'build' }])
    equal(host.callsOf('terminal.focus'), [{ terminalId: 'terminal-one' }])
    const methods = host.calls.map(call => call.method)
    assert(methods.indexOf('workspace.open') < methods.indexOf('terminal.focus'))
    assert(methods.indexOf('terminal.focus') < methods.indexOf('storage.set'))
    equal((await app.request('get_snapshot')).items[0].unread, false)
    assert(!JSON.stringify((await app.request('get_snapshot')).items).includes('/example/'))
  } finally {
    await app.deactivate()
  }
})

test('keeps the read mark when the workspace opened and a terminal disappeared', async () => {
  const host = makeHost([workspace('build', 'working')])
  host.respond('agents.list', { agents: [agent('terminal-one', 'working')] })
  host.respond('terminal.focus', () => { throw hostError('unavailable') })
  const app = await mountWorker(worker, { host })
  try {
    const [item] = (await app.request('get_snapshot')).items
    equal(await app.request('open_item', item), { focusMissed: true, readSaved: true })
    equal((await app.request('get_snapshot')).items[0].unread, false)
  } finally {
    await app.deactivate()
  }
})

test('keeps a row unread when workspace.open fails and rejects unknown card IDs', async () => {
  const host = makeHost([workspace('closed', 'working')])
  host.respond('workspace.open', () => { throw hostError('unavailable') })
  const app = await mountWorker(worker, { host })
  try {
    const [item] = (await app.request('get_snapshot')).items
    await rejects(app.request('open_item', item), 'unavailable')
    await rejects(app.request('open_item', { id: 'missing', fingerprint: item.fingerprint }), 'conflict')
    equal(host.callsOf('storage.set').length, 0)
    equal(host.callsOf('terminal.focus').length, 0)
    equal((await app.request('get_snapshot')).items[0].unread, true)
  } finally {
    await app.deactivate()
  }
})

test('persists per-item fingerprints across worker starts and reopens unread on activity or state changes', async () => {
  const initial = workspace('notes', 'active')
  const host = makeHost([initial])
  const app = await mountWorker(worker, { host })
  let storage: Record<string, JsonValue>
  try {
    const [item] = (await app.request('get_snapshot')).items
    await app.request('mark_read', item)
    storage = host.data().storage as Record<string, JsonValue>
    equal(storage['read:records'], { ['read:' + item.id]: item.fingerprint })
  } finally {
    await app.deactivate()
  }
  const derived = [
    [initial, false],
    [workspace('notes', 'working'), true],
    [workspace('notes', 'active', { status: { state: 'active', unread: false, terminalCount: 1, lastActivityAt: NOW } }), true]
  ] as const
  for (const [row, unread] of derived) {
    const restarted = await mountWorker(worker, { host: makeHost([row], storage) })
    try {
      equal((await restarted.request('get_snapshot')).items[0].unread, unread)
    } finally {
      await restarted.deactivate()
    }
  }
})

test('marks the entire snapshot across pages in one write and interprets stale revisions safely', async () => {
  const host = makeHost(Array.from({ length: 135 }, (_, index) => workspace(String(index), 'done')))
  const app = await mountWorker(worker, { host })
  try {
    const first = await app.request('get_snapshot')
    equal(first.items.length, 64)
    assert(first.nextOffset !== null)
    const next = await app.request('get_snapshot', { revision: first.revision, offset: first.nextOffset })
    equal(next.items.length, 64)
    assert(next.nextOffset !== null)
    const last = await app.request('get_snapshot', { revision: first.revision, offset: next.nextOffset })
    equal(last.items.length, 7)
    equal(last.nextOffset, null)
    equal(new Set([...first.items, ...next.items, ...last.items].map(item => item.id)).size, 135)
    await app.request('mark_all_read', { revision: first.revision })
    equal((await app.request('get_snapshot')).counts.unread, 0)
    equal(host.callsOf('storage.set').length, 1)
    await rejects(app.request('mark_all_read', { revision: first.revision }), 'conflict')
    equal((await app.request('get_snapshot', { revision: first.revision, offset: next.nextOffset })).items.length, 64)
    await rejects(app.request('get_snapshot', { revision: first.revision, offset: -1 }), 'invalid_params')
  } finally {
    await app.deactivate()
  }
})

test('concurrent mark-read actions merge correctly and stale actions cannot erase fresh activity', async () => {
  const host = makeHost([workspace('one', 'working'), workspace('two', 'working')])
  const app = await mountWorker(worker, { host })
  try {
    const [one, two] = (await app.request('get_snapshot')).items
    await rejects(app.request('mark_read', { id: one.id, fingerprint: 'older-state' }), 'conflict')
    await Promise.all([app.request('mark_read', one), app.request('mark_read', two)])
    equal((await app.request('get_snapshot')).counts.unread, 0)
    equal(Object.keys(host.data().storage['read:records'] as Record<string, string>).length, 2)
  } finally {
    await app.deactivate()
  }
})

test('a failed durable write does not mark items read in memory', async () => {
  const host = makeHost([workspace('one', 'working')])
  host.respond('storage.set', () => { throw hostError('unavailable') })
  const app = await mountWorker(worker, { host })
  try {
    const before = await app.request('get_snapshot')
    await rejects(app.request('mark_all_read', { revision: before.revision }), 'unavailable')
    equal((await app.request('get_snapshot')).counts.unread, 1)
    equal(await app.request('open_item', before.items[0]), { focusMissed: false, readSaved: false })
  } finally {
    await app.deactivate()
  }
})
