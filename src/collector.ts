import type { HostApi, HostResult } from 'orca/host'
import { needsYou } from './board'
import type { Automation, Card, CardState } from './board'

type Workspace = HostResult<'workspace.list'>['workspaces'][number]
type Agent = HostResult<'agents.list'>['agents'][number]
type Host = HostApi<'worker'>

export type CollectedCard = Omit<Card, 'unread'> & {
  initiallyUnread: boolean
  workspaceId: string
  terminalId: string | null
}
export type BoardData = {
  items: CollectedCard[]
  nextAutomation: Automation | null
  limited: boolean
}

export const AGENT_LOOKUP_LIMIT = 12
export const AGENT_CONCURRENCY = 3
const RECENT_ACTIVITY_MS = 30 * 60_000
const WORKSPACE_STATE: Record<NonNullable<Workspace['status']>['state'], CardState> = {
  permission: 'permission', working: 'working', done: 'done', active: 'idle', inactive: 'idle'
}
const STATE_ORDER: Record<CardState, number> = {
  waiting: 0, blocked: 0, permission: 0, working: 1, done: 2, idle: 3
}

export function retryDelay(error: unknown): number | null {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'rate_limited') {
    return null
  }
  const hint = 'retryAfterMs' in error ? error.retryAfterMs : null
  return typeof hint === 'number' && Number.isFinite(hint) ? Math.max(250, hint) : 15_000
}

function rank(workspace: Workspace, now: number): number {
  const status = workspace.status
  if (!status) return Infinity
  if (status.state === 'permission') return 0
  if (status.state === 'working') return 1
  if (status.state === 'active') return 2
  if (status.terminalCount > 0 && status.lastActivityAt !== null &&
      status.lastActivityAt >= now - RECENT_ACTIVITY_MS) return 3
  return Infinity
}

function short(value: string | null | undefined): string | null {
  const text = value?.trim()
  if (!text) return null
  return text.length > 120 ? text.slice(0, 119).trimEnd() + '…' : text
}

// Two independent 32-bit hashes keep IDs short and avoid storing host paths or session IDs.
function token(...parts: (string | number | null | undefined)[]): string {
  const input = JSON.stringify(parts)
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < input.length; index++) {
    const character = input.charCodeAt(index)
    first = Math.imul(first ^ character, 0x01000193)
    second = Math.imul(second ^ character, 0x85ebca6b)
  }
  return (first >>> 0).toString(36).padStart(7, '0') + (second >>> 0).toString(36).padStart(7, '0')
}

function distinctAgents(agents: Agent[]): Agent[] {
  const terminals = new Set<string>()
  const sessions = new Set<string>()
  const anonymous = new Set<string>()
  const ordered = [...agents].sort((a, b) =>
    b.stateStartedAt - a.stateStartedAt || STATE_ORDER[a.state] - STATE_ORDER[b.state])
  return ordered.filter(agent => {
    if (agent.terminalId && terminals.has(agent.terminalId)) return false
    if (agent.sessionId && sessions.has(agent.sessionId)) return false
    if (agent.terminalId) terminals.add(agent.terminalId)
    if (agent.sessionId) sessions.add(agent.sessionId)
    if (agent.terminalId || agent.sessionId) return true
    const key = token(agent.agent, agent.title, agent.task?.title, agent.stateStartedAt)
    if (anonymous.has(key)) return false
    anonymous.add(key)
    return true
  })
}

function workspaceCards(workspace: Workspace, agents: Agent[]): CollectedCard[] {
  const status = workspace.status
  const workspaceState = status ? WORKSPACE_STATE[status.state] : 'idle'
  const name = short(workspace.name) ?? workspace.kind
  const shared = {
    workspaceId: workspace.id,
    workspace: name,
    project: short(workspace.project),
    branch: short(workspace.branch)
  }
  const activityAt = status?.lastActivityAt ?? null
  const cards: CollectedCard[] = distinctAgents(agents).map(agent => {
    const identity = agent.terminalId ?? agent.sessionId ??
      token(agent.agent, agent.title, agent.task?.title, agent.stateStartedAt)
    return {
      ...shared,
      id: 'a-' + token(workspace.id, identity),
      fingerprint: token(agent.state, agent.stateStartedAt, agent.sessionId),
      kind: 'agent',
      title: short(agent.task?.title) ?? short(agent.title) ?? short(agent.agent) ?? name,
      agent: short(agent.agent),
      state: agent.state,
      attention: needsYou(agent.state),
      initiallyUnread: true,
      activityAt: agent.stateStartedAt,
      terminalId: agent.terminalId,
      terminalCount: null
    }
  })

  const represented = cards.some(card =>
    (workspaceState === 'permission' && card.attention) || card.state === workspaceState)
  if (represented || (workspaceState === 'idle' && cards.length)) return cards

  cards.push({
    ...shared,
    id: 'w-' + token(workspace.id),
    fingerprint: token(status?.state, activityAt),
    kind: 'workspace',
    title: name,
    agent: null,
    state: workspaceState,
    attention: needsYou(workspaceState),
    initiallyUnread: Boolean(status?.unread) || workspaceState !== 'idle',
    activityAt,
    terminalId: null,
    terminalCount: status?.terminalCount ?? null
  })
  return cards
}

function uniqueWorkspaces(workspaces: Workspace[], now: number): Workspace[] {
  const unique = new Map<string, Workspace>()
  for (const entry of workspaces) {
    const previous = unique.get(entry.id)
    if (!previous || rank(entry, now) < rank(previous, now) ||
        (rank(entry, now) === rank(previous, now) &&
          (entry.status?.lastActivityAt ?? 0) > (previous.status?.lastActivityAt ?? 0))) {
      unique.set(entry.id, entry)
    }
  }
  return [...unique.values()]
}

export function createCollector(host: Host, now: () => number = Date.now) {
  let agentRetryAt = 0
  let automationRetryAt = 0
  let previousAutomation: Automation | null = null

  async function upcoming(at: number): Promise<{ next: Automation | null; limited: boolean }> {
    if (!host.has('automation.list')) return { next: null, limited: false }
    if (at >= automationRetryAt) {
      try {
        const { automations, truncated } = await host.call('automation.list')
        previousAutomation = null
        for (const row of automations) {
          if (!row.enabled || row.nextRunAt === null || row.nextRunAt < at ||
              (previousAutomation && row.nextRunAt >= previousAutomation.at)) continue
          previousAutomation = { title: short(row.name) ?? 'Automation', at: row.nextRunAt }
        }
        return { next: previousAutomation, limited: truncated }
      } catch (error) {
        automationRetryAt = now() + (retryDelay(error) ?? 0)
      }
    }
    return { next: previousAutomation && previousAutomation.at >= at ? previousAutomation : null, limited: true }
  }

  async function agentsFor(workspaces: Workspace[], at: number) {
    const candidates = workspaces
      .filter(workspace => rank(workspace, at) < Infinity)
      .sort((a, b) => rank(a, at) - rank(b, at) ||
        (b.status?.lastActivityAt ?? 0) - (a.status?.lastActivityAt ?? 0))
      .slice(0, AGENT_LOOKUP_LIMIT)
    const found = new Map<string, Agent[]>()
    let limited = false
    for (let index = 0; index < candidates.length; index += AGENT_CONCURRENCY) {
      if (now() < agentRetryAt) {
        limited = true
        break
      }
      await Promise.all(candidates.slice(index, index + AGENT_CONCURRENCY).map(async workspace => {
        try {
          const result = await host.call('agents.list', { workspaceId: workspace.id })
          found.set(workspace.id, result.agents)
        } catch (error) {
          limited = true
          const retry = retryDelay(error)
          if (retry !== null) agentRetryAt = Math.max(agentRetryAt, now() + retry)
        }
      }))
    }
    return { found, limited }
  }

  return async function collect(): Promise<BoardData> {
    const result = await host.call('workspace.list', { includeStatus: true })
    const at = now()
    const workspaces = uniqueWorkspaces(result.workspaces, at)
    const [agents, automation] = await Promise.all([agentsFor(workspaces, at), upcoming(at)])
    const items = workspaces.flatMap(workspace => workspaceCards(workspace, agents.found.get(workspace.id) ?? []))
    items.sort((a, b) => Number(b.attention) - Number(a.attention) ||
      (STATE_ORDER[a.state] === 1 ? 0 : 1) - (STATE_ORDER[b.state] === 1 ? 0 : 1) ||
      (b.activityAt ?? 0) - (a.activityAt ?? 0) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    return {
      items,
      nextAutomation: automation.next,
      limited: Boolean(result.truncated || result.statusTruncated || agents.limited || automation.limited)
    }
  }
}
