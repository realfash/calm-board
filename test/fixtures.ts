import type { HostResult } from 'orca/host'
import type { Card } from '../src/board'

export type Workspace = HostResult<'workspace.list'>['workspaces'][number]
export type Agent = HostResult<'agents.list'>['agents'][number]
export type Scheduled = HostResult<'automation.list'>['automations'][number]
export const NOW = 1_800_000_000_000

export function workspace(id: string, state: NonNullable<Workspace['status']>['state'], overrides: Partial<Workspace> = {}): Workspace {
  return {
    id, name: 'Workspace ' + id, kind: 'worktree', hostId: 'local', path: '/example/' + id,
    project: 'Sample project', branch: 'review', status: {
      state, unread: false, terminalCount: state === 'inactive' ? 0 : 1, lastActivityAt: NOW - 1000
    },
    ...overrides
  }
}

export function agent(terminalId: string | null, state: Agent['state'], overrides: Partial<Agent> = {}): Agent {
  return {
    terminalId, state, stateStartedAt: NOW, title: 'Sample agent', agent: 'codex',
    task: { title: 'Review changes' }, ...overrides
  }
}

export function automation(name: string, nextRunAt: number | null, enabled = true): Scheduled {
  return {
    id: name, name, agent: 'codex', prompt: 'Sample prompt', promptTruncated: false, projectId: null,
    hostId: null, workspaceId: null, workspaceMode: 'existing', schedule: '0 9 * * *', timezone: 'UTC',
    enabled, nextRunAt, lastRunAt: null, createdByThisPlugin: false
  }
}

export function card(id: string, overrides: Partial<Card> = {}): Card {
  return {
    id, title: 'Release checklist', workspace: 'Design system', project: 'Example', branch: 'release',
    kind: 'workspace', state: 'idle', attention: false, unread: false, activityAt: null,
    terminalCount: null, agent: null, fingerprint: 'sample', ...overrides
  }
}

export function assert(value: unknown, message = 'Expected a truthy value'): asserts value {
  if (!value) throw new Error(message)
}
export function equal(actual: unknown, expected: unknown): void {
  const received = JSON.stringify(actual)
  const wanted = JSON.stringify(expected)
  if (received !== wanted) throw new Error('Expected ' + wanted + ', received ' + received)
}

export async function rejects(action: Promise<unknown>, code: string) {
  try {
    await action
  } catch (error) {
    assert(error && typeof error === 'object' && 'code' in error)
    equal(error.code, code)
    return
  }
  throw new Error('Expected a rejection with ' + code)
}
