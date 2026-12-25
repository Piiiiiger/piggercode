import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  initializeBackendRunSession,
  type InitializeBackendRunSessionOptions,
} from '@/agent/runtime/initializeBackendRunSession'
import type { ApiSessionClient } from '@/api/session/sessionClient'
import type { AgentState, Metadata, Session } from '@/api/types'
import type { SessionRuntimeActivitySnapshotPublisher } from '@/session/runtimeActivity/types'
import { createDeferred } from '@/testkit/async/deferred'

const HERE = {
  path: '/workspace/here',
  machineId: 'machine-here',
  hostPid: 321,
  terminal: { mode: 'tmux', tmux: { target: 'happy:window-1' } },
} as unknown as Metadata
const STATE: AgentState = { controlledByUser: false }

function sessionRecord(id: string): Session {
  return {
    id, seq: 0, encryptionMode: 'plain', metadata: HERE, metadataVersion: 0, agentState: STATE, agentStateVersion: 0,
  }
}

/** The relay and the daemon are the boundaries; `events` says in which order they are spoken to. */
function start(params: Readonly<{
  /** What the relay has for the session that is reopened. */
  relayMetadata?: Metadata
  /** What the relay answers when the change is written; null = it does not even give what it has. */
  relayRefusal?: Error | null
  options?: Partial<InitializeBackendRunSessionOptions>
  created?: Session | null
  reportToDaemon?: () => Promise<void>
  persistTerminal?: () => Promise<void>
}> = {}) {
  const events: string[] = []
  const written: Metadata[] = []
  const reported: Array<Readonly<{ sessionId: string; metadata: Metadata }>> = []
  const persisted: unknown[] = []
  const published: unknown[] = []
  const publisher: SessionRuntimeActivitySnapshotPublisher = {
    publish: vi.fn(async (snapshot) => {
      published.push(snapshot)
      events.push('running')
    }),
    close: vi.fn(async () => {}),
  }
  const relayMetadata = params.relayMetadata ?? ({ path: '/workspace/here' } as unknown as Metadata)
  const client = {
    getRuntimeActivitySnapshotPublisher: () => publisher,
    ensureMetadataSnapshot: async () => (params.relayRefusal === null ? null : relayMetadata),
    updateMetadata: async (update: (current: Metadata) => Metadata) => {
      await Promise.resolve()
      if (params.relayRefusal) throw params.relayRefusal
      written.push(update(relayMetadata))
      events.push('metadata')
    },
    updateAgentState: async () => { events.push('agent state') },
  } as unknown as ApiSessionClient
  const opened: Session[] = []

  const session = initializeBackendRunSession({
    api: {
      getOrCreateSession: async () => (params.created === undefined ? sessionRecord('session-new') : params.created),
      sessionSyncClient: (record) => {
        opened.push(record)
        return client
      },
    },
    sessionTag: 'tag',
    metadata: HERE,
    state: STATE,
    logPrefix: '[Test]',
    ...params.options,
  }, {
    createBaseSessionForAttachFn: async ({ existingSessionId }) => sessionRecord(existingSessionId),
    reportSessionToDaemonIfRunningFn: async (report) => {
      reported.push(report)
      events.push('report')
      await params.reportToDaemon?.()
    },
    persistTerminalAttachmentInfoIfNeededFn: async (record) => {
      persisted.push(record)
      events.push('window')
      await params.persistTerminal?.()
    },
  })
  return { client, events, opened, persisted, published, publisher, reported, session, written }
}

afterEach(() => { vi.unstubAllEnvs() })

describe('a process that reopens a session', () => {
  it('writes itself into the session before it counts as running, then tells the daemon and notes its window', async () => {
    const run = start({
      relayMetadata: {
        path: '/workspace/of-the-session', machineId: 'machine-here', permissionMode: 'safe-yolo', agentRuntimeDescriptorV1: { v: 1 },
      } as unknown as Metadata,
      // A session id is opaque: it is used exactly as the daemon gave it.
      options: { existingSessionId: ' session-old ', metadataKeysToUnsetOnAttach: ['agentRuntimeDescriptorV1'] },
    })

    await expect(run.session).resolves.toBe(run.client)

    expect(run.opened.map(({ id }) => id)).toEqual([' session-old '])
    expect(run.events).toEqual(['metadata', 'running', 'agent state', 'report', 'window'])
    const taken = { path: '/workspace/of-the-session', hostPid: 321, permissionMode: 'safe-yolo', lifecycleState: 'running' }
    expect(run.written).toEqual([expect.objectContaining(taken)])
    expect(run.written[0]).not.toHaveProperty('agentRuntimeDescriptorV1')
    expect(run.reported).toEqual([{ sessionId: ' session-old ', metadata: run.written[0] }])
    expect(run.persisted).toEqual([{ sessionId: ' session-old ', terminal: HERE.terminal }])
  })

  it('lives here from now on when the session was handed over to this machine', async () => {
    vi.stubEnv('PIGGERCODE_SESSION_ATTACH_METADATA_IDENTITY_POLICY', 'replace_with_runtime_identity')
    const run = start({
      relayMetadata: { path: '/workspace/there', machineId: 'machine-there' } as unknown as Metadata,
      options: { existingSessionId: 'session-old' },
    })
    await run.session

    expect(run.written).toEqual([expect.objectContaining({ path: '/workspace/here', machineId: 'machine-here' })])
    expect(run.reported[0]?.metadata).toEqual(run.written[0])
  })

  // Whoever sends a message to a running session reads there whether anybody takes it.
  it.each([
    ['give what it has', null, 'the data of the session did not arrive in time'],
    ['take the change', new Error('socket is not connected'), 'socket is not connected'],
  ])('does not run it when the relay does not %s, and says so', async (_case, relayRefusal, reason) => {
    const run = start({ relayRefusal, options: { existingSessionId: 'session-old' } })

    await expect(run.session).rejects.toThrow(
      `The session was not opened, because the relay did not record that it runs here now: ${reason}`,
    )
    expect(run.events).toEqual([])
    expect(run.published).toEqual([])
  })

  it('does not wait for the daemon, which may itself be starting', async () => {
    const answer = createDeferred<void>()
    const run = start({ options: { existingSessionId: 'session-old' }, reportToDaemon: async () => await answer.promise })

    await expect(run.session).resolves.toBe(run.client)

    expect(run.events).toEqual(['metadata', 'running', 'agent state', 'report', 'window'])
    answer.resolve()
  })
})

describe('a process that creates its session', () => {
  it('waits until the daemon knows the session', async () => {
    const answer = createDeferred<void>()
    const run = start({ reportToDaemon: async () => await answer.promise })
    await vi.waitFor(() => expect(run.reported).toEqual([{ sessionId: 'session-new', metadata: HERE }]))

    expect(run.events).toEqual(['running', 'agent state', 'report'])
    answer.resolve()

    await expect(run.session).resolves.toBe(run.client)
    expect(run.persisted).toEqual([{ sessionId: 'session-new', terminal: HERE.terminal }])
    expect(run.written).toEqual([])
  })

  it('fails when the relay does not create it', async () => {
    const run = start({ created: null })

    await expect(run.session).rejects.toThrow('Failed to create session')
    expect(run.opened).toEqual([])
  })
})

describe('what runs beside the agent', () => {
  it.each([undefined, 'session-old'])('is idle when the process begins (reopened: %s)', async (existingSessionId) => {
    const run = start({ options: existingSessionId ? { existingSessionId } : {} })
    await run.session

    expect(run.published).toEqual([{ state: 'idle', activeCount: 0 }])
    expect(run.publisher.close).not.toHaveBeenCalled()
  })

  it('is no longer reported by a process that did not come up', async () => {
    const run = start({ persistTerminal: async () => { throw new Error('the disk is full') } })

    await expect(run.session).rejects.toThrow('the disk is full')
    expect(run.publisher.close).toHaveBeenCalledOnce()
  })
})
