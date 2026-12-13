import type { HostApi } from 'orca/host'
import { hostError, test } from 'orca/testing'
import { AGENT_CONCURRENCY, AGENT_LOOKUP_LIMIT, createCollector } from '../src/collector'
import { needsYou } from '../src/board'
import { agent, assert, automation, equal, NOW, workspace } from './fixtures'
import type { Agent, Scheduled, Workspace } from './fixtures'

function collector(workspaces: Workspace[], listAgents: (workspaceId: string) => Agent[] | Promise<Agent[]>,
    automations?: Scheduled[], clock: () => number = () => NOW) {
  const calls: { method: string; params: unknown }[] = []
  const host = {
    has: (method: string) => method === 'automation.list' && automations !== undefined,
    async call(method: string, params?: { workspaceId?: string }) {
      calls.push({ method, params })
      if (method === 'workspace.list') return { workspaces, truncated: false }
      if (method === 'automation.list') return { automations, truncated: false }
      if (method === 'agents.list' && params?.workspaceId) return { agents: await listAgents(params.workspaceId) }
      throw new Error('Unexpected host call ' + method)
    }
  } as HostApi<'worker'>
  return { collect: createCollector(host, clock), calls }
}

test('needs-you is limited to waiting, blocked and permission', () => {
  equal(['waiting', 'blocked', 'permission', 'working', 'done', 'idle'].map(state =>
    needsYou(state as Parameters<typeof needsYou>[0])), [true, true, true, false, false, false])
})

test('aggregates folders and worktrees with no duplicate status cards or dormant lookups', async () => {
  const { collect, calls } = collector([
    workspace('build', 'working'), workspace('build', 'inactive'),
    workspace('approval', 'permission'), workspace('paused', 'permission'),
    workspace('finished', 'done', {
      status: { state: 'done', terminalCount: 2, unread: true, lastActivityAt: NOW - 86_400_000 }
    }),
    workspace('notes', 'inactive', { kind: 'folder', branch: null })
  ], id => ({
    build: [agent('run', 'working'), agent('run', 'done', { stateStartedAt: NOW - 1000 })],
    approval: [
      agent('wait', 'waiting', { sessionId: 'session-1' }),
      agent('mirror', 'waiting', { sessionId: 'session-1', stateStartedAt: NOW - 1 }),
      agent('block', 'blocked')
    ],
    paused: [agent('later', 'done')]
  })[id] ?? [])
  const board = await collect()
  equal(calls[0], { method: 'workspace.list', params: { includeStatus: true } })
  equal(calls.filter(call => call.method === 'agents.list').length, 3)
  const byWorkspace = (id: string) => board.items.filter(item => item.workspaceId === id).map(item => item.state).sort()
  equal(byWorkspace('build'), ['working'])
  equal(byWorkspace('approval'), ['blocked', 'waiting'])
  equal(byWorkspace('paused'), ['done', 'permission'])
  equal(byWorkspace('finished'), ['done'])
  equal(byWorkspace('notes'), ['idle'])
  equal(board.items.filter(item => item.attention).length, 3)
  assert(board.items.some(item => item.title === 'Review changes'))
  equal(board.limited, false)
})

test('uses aggregate permission even when the same workspace has a working agent', async () => {
  const { collect } = collector([workspace('approval', 'permission')], () => [agent('build', 'working')])
  equal((await collect()).items.map(item => [item.state, item.attention]), [['permission', true], ['working', false]])
})

test('bounds lookup count and concurrency, prioritizing permissions over activity', async () => {
  const called: string[] = []
  let pending = 0
  let peak = 0
  const { collect } = collector([
    ...Array.from({ length: 32 }, (_, index) => workspace('sleep-' + index, 'inactive')),
    ...Array.from({ length: 24 }, (_, index) => workspace('active-' + index, 'active')),
    workspace('priority', 'permission')
  ], async id => {
    called.push(id)
    peak = Math.max(peak, ++pending)
    await Promise.resolve()
    pending--
    return []
  })
  const result = await collect()
  equal(called.length, AGENT_LOOKUP_LIMIT)
  equal(peak, AGENT_CONCURRENCY)
  equal(called[0], 'priority')
  equal(called.some(id => id.startsWith('sleep-')), false)
  equal(result.items.length, 57)
})

test('queries recently active terminals after live workspaces', async () => {
  const calls: string[] = []
  const { collect } = collector([
    workspace('recent', 'done'),
    workspace('inactive', 'inactive', { status: { state: 'inactive', terminalCount: 2, unread: false, lastActivityAt: NOW - 60_000 } }),
    workspace('working', 'working')
  ], id => { calls.push(id); return [] })
  await collect()
  equal(calls, ['working', 'recent', 'inactive'])
})

test('stops further batches on a rate limit and resumes after the host deadline', async () => {
  let at = NOW
  let throttle = true
  const { collect, calls } = collector(Array.from({ length: 8 }, (_, index) =>
    workspace('busy-' + index, 'working')), () => {
    if (throttle) throw hostError('rate_limited', 'Slow down', 40_000)
    return [agent('one', 'working')]
  }, undefined, () => at)
  const agentCalls = () => calls.filter(call => call.method === 'agents.list').length
  const fallback = await collect()
  equal(agentCalls(), AGENT_CONCURRENCY)
  equal(fallback.limited, true)
  equal(fallback.items.length, 8)
  assert(fallback.items.every(item => item.kind === 'workspace'))
  at += 39_999
  await collect()
  equal(agentCalls(), AGENT_CONCURRENCY)
  at++
  throttle = false
  const recovered = await collect()
  equal(agentCalls(), AGENT_CONCURRENCY + 8)
  equal(recovered.limited, false)
  assert(recovered.items.every(item => item.kind === 'agent'))
})

test('keeps aggregate data when one agent lookup fails', async () => {
  const { collect } = collector([workspace('one', 'permission'), workspace('two', 'working')], id => {
    if (id === 'one') throw hostError('unavailable')
    return [agent('term', 'working')]
  })
  const board = await collect()
  equal(board.items.map(item => item.kind), ['workspace', 'agent'])
  equal(board.items.filter(item => item.attention).length, 1)
  equal(board.limited, true)
})

test('chooses the nearest enabled future automation and keeps its payload minimal', async () => {
  const { collect } = collector([], () => [], [
    automation('A late run', NOW + 10_000), automation('Past run', NOW - 1),
    automation('Disabled run', NOW + 10, false), automation('Unscheduled run', null),
    automation('Team sync', NOW + 2_000)
  ])
  equal((await collect()).nextAutomation, { title: 'Team sync', at: NOW + 2_000 })
})

test('uses feature detection for an older host without automation.list', async () => {
  const { collect, calls } = collector([], () => [])
  equal((await collect()).nextAutomation, null)
  equal(calls.map(call => call.method), ['workspace.list'])
})
