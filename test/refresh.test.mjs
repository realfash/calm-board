import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import * as worker from '../src/main.ts'
import { workspace } from './fixtures.ts'

const events = ['agent.status.changed', 'workspace.changed', 'workspace.created', 'workspace.removed']
const settle = () => new Promise(resolve => setImmediate(resolve))

test('debounces native events, polls every 15 seconds and clears timers on deactivation', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1_800_000_000_000 })
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'automation.list': { automations: [], truncated: false },
      'statusBar.update': { ok: true }
    }
  })
  const app = await mountWorker(worker, { host, events })
  try {
    assert.equal((await app.request('get_snapshot')).counts.all, 0)
    await settle()
    const calls = () => host.callsOf('workspace.list').length
    assert.equal(calls(), 1)
    context.mock.timers.tick(1_000)
    await settle()
    context.mock.timers.tick(1_000)
    const beforeEvents = calls()

    host.respond('workspace.list', { workspaces: [workspace('review', 'permission')], truncated: false })
    host.respond('agents.list', { agents: [] })
    const item = { workspaceId: 'review', kind: 'worktree', path: '/example/review', branch: 'main' }
    await app.emit('workspace.created', item)
    context.mock.timers.tick(100)
    await app.emit('workspace.changed', { context: null })
    await app.emit('agent.status.changed', { workspaceId: null, paneKey: 'sample', state: 'working', receivedAt: Date.now() })
    context.mock.timers.tick(249)
    assert.equal(calls(), beforeEvents)
    context.mock.timers.tick(1)
    await settle()
    assert.equal(calls(), beforeEvents + 1)
    assert.equal((await app.request('get_snapshot')).counts.attention, 1)
    assert.equal(app.posts.length, 2)

    context.mock.timers.tick(12_650)
    await settle()
    assert.equal(calls(), beforeEvents + 2)
    assert.equal(app.posts.length, 2)
    await app.emit('workspace.removed', item)
  } finally {
    await app.deactivate()
  }
  const stoppedAt = host.callsOf('workspace.list').length
  context.mock.timers.tick(30_000)
  await settle()
  assert.equal(host.callsOf('workspace.list').length, stoppedAt)
})
