import type { ApiClient } from '@/api/api'
import type { ApiSessionClient } from '@/api/session/sessionClient'
import type { AgentState, Metadata } from '@/api/types'
import { createBaseSessionForAttach } from '@/agent/runtime/createBaseSessionForAttach'
import { mergeSessionMetadataForAttach } from '@/agent/runtime/mergeSessionMetadataForAttach'
import { readSessionAttachMetadataIdentityPolicyFromEnv } from '@/agent/runtime/readSessionAttachMetadataIdentityPolicyFromEnv'
import {
  persistTerminalAttachmentInfoIfNeeded,
  primeAgentStateForUi,
  reportSessionToDaemonIfRunning,
} from '@/agent/runtime/startupSideEffects'
import { claimSessionRunnerOwnership } from '@/daemon/sessionRunnerLock'
import { createSessionRuntimeActivity } from '@/session/runtimeActivity/createSessionRuntimeActivity'
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers'

export type InitializeBackendRunSessionOptions = Readonly<{
  api: Pick<ApiClient, 'getOrCreateSession' | 'sessionSyncClient'>
  sessionTag: string
  /** What this process knows about the session it runs. */
  metadata: Metadata
  state: AgentState
  /** The session to reopen; without one a new session is created. */
  existingSessionId?: string
  logPrefix: string
  /** What a reopened session no longer has once this process runs it. */
  metadataKeysToUnsetOnAttach?: readonly string[]
}>

type InitializeBackendRunSessionDeps = Readonly<{
  createBaseSessionForAttachFn?: typeof createBaseSessionForAttach
  reportSessionToDaemonIfRunningFn?: typeof reportSessionToDaemonIfRunning
  persistTerminalAttachmentInfoIfNeededFn?: typeof persistTerminalAttachmentInfoIfNeeded
}>

/** Takes over an existing session, or creates one, for the process that runs its agent. */
export async function initializeBackendRunSession(
  opts: InitializeBackendRunSessionOptions,
  deps: InitializeBackendRunSessionDeps = {},
): Promise<ApiSessionClient> {
  const createBaseSessionForAttachFn = deps.createBaseSessionForAttachFn ?? createBaseSessionForAttach
  const reportSessionToDaemonIfRunningFn = deps.reportSessionToDaemonIfRunningFn ?? reportSessionToDaemonIfRunning
  const persistTerminalAttachmentInfoIfNeededFn = deps.persistTerminalAttachmentInfoIfNeededFn ?? persistTerminalAttachmentInfoIfNeeded

  // What runs beside the agent in this session (its execution runs) starts out idle, whatever the
  // process that had the session before said last.
  const activity = createSessionRuntimeActivity('not_applicable')
  const openClient = (session: Parameters<ApiClient['sessionSyncClient']>[0]): ApiSessionClient => (
    opts.api.sessionSyncClient(session, { executionRunContributionHandle: activity.executionRunsContributionHandle })
  )
  // The relay counts the session as running from here on.
  const publishActivity = async (client: ApiSessionClient): Promise<void> => {
    const publisher = client.getRuntimeActivitySnapshotPublisher?.() ?? null
    if (publisher) await activity.bindPublisher(publisher)
  }

  try {
    const existingSessionId = readNonBlankOpaqueIdentifier(opts.existingSessionId)
    if (existingSessionId) {
      await claimSessionRunnerOwnership(existingSessionId)
      const client = openClient(await createBaseSessionForAttachFn({
        existingSessionId,
        metadata: opts.metadata,
        state: opts.state,
      }))
      const metadata = await takeOverSessionMetadata(client, opts)
      await publishActivity(client)
      primeAgentStateForUi(client, opts.logPrefix)
      // The daemon answers a reopened session late when it is still coming up itself; the agent
      // does not wait for that.
      void Promise.resolve(reportSessionToDaemonIfRunningFn({ sessionId: existingSessionId, metadata })).catch(() => {})
      await persistTerminalAttachmentInfoIfNeededFn({ sessionId: existingSessionId, terminal: opts.metadata.terminal })
      return client
    }

    const created = await opts.api.getOrCreateSession({
      tag: opts.sessionTag,
      metadata: opts.metadata,
      state: opts.state,
    })
    if (!created) throw new Error('Failed to create session')
    await claimSessionRunnerOwnership(created.id)
    const client = openClient(created)
    await publishActivity(client)
    primeAgentStateForUi(client, opts.logPrefix)
    await reportSessionToDaemonIfRunningFn({ sessionId: created.id, metadata: opts.metadata })
    await persistTerminalAttachmentInfoIfNeededFn({ sessionId: created.id, terminal: opts.metadata.terminal })
    return client
  } catch (error) {
    await activity.dispose().catch(() => {})
    throw error
  }
}

/**
 * Writes this process into the metadata of the session it reopens, and returns the result. Until that is done the
 * session must not count as running: the app and `piggercode session send` read there what runs it, and one that was a
 * chat before would go on being sent messages that nobody reads.
 */
async function takeOverSessionMetadata(
  client: ApiSessionClient,
  opts: InitializeBackendRunSessionOptions,
): Promise<Metadata> {
  const attachMetadataIdentityPolicy = readSessionAttachMetadataIdentityPolicyFromEnv()
  const nowMs = Date.now()
  const merge = (session: Metadata): Metadata => mergeSessionMetadataForAttach({
    current: session,
    next: opts.metadata,
    nowMs,
    metadataKeysToUnsetOnAttach: opts.metadataKeysToUnsetOnAttach,
    attachMetadataIdentityPolicy,
  })
  try {
    const current = await client.ensureMetadataSnapshot({ timeoutMs: 30_000 })
    if (!current) throw new Error('the data of the session did not arrive in time')
    await client.updateMetadata(merge)
    return merge(current)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `The session was not opened, because the relay did not record that it runs here now: ${reason}`,
      { cause: error },
    )
  }
}
