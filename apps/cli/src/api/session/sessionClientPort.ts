import type { RpcHandlerManagerLike } from '@/api/rpc/types';
import type { ACPMessageData, ACPProvider, SessionEventMessage } from './sessionMessageTypes';
import type { AgentState, Metadata } from '../types';
import type { AgentStateWriteOptions } from './sessionWritesBestEffort';
import type { CommittedUserMessageSeqWaitOptions } from './committedUserMessageSeqTracker';
import type { SessionTurnLifecycleController } from '@/agent/runtime/session/turn/types';
import type {
  SessionRuntimeActivitySnapshotPublisher,
} from '@/session/runtimeActivity/types';
import type {
  PendingMaterializationDeliveryState,
} from './pendingQueueV2Transport';
import type {
  PendingProviderAction,
  PendingRequestedActionV1,
  SessionTranscriptObservationProvenanceV1,
  SessionTurnsProjectionV1,
} from '@piggercode/protocol';
import type { EphemeralSendResult } from './ephemeralSendOutcome';
import type { SessionPermissionRpcRouter } from '@/agent/permissions/sessionPermissionRpcRouter';

export type MaterializeNextPendingResult =
  | {
    type: 'materialized';
    localId: string;
    seq: number | null;
    content: unknown | null;
    createdAt?: number;
    updatedAt?: number;
    deliveryState?: PendingMaterializationDeliveryState;
  }
  | { type: 'no_pending' }
  | { type: 'retryable_transport'; retryAfterMs?: number }
  | { type: 'auth_failure'; statusCode: 401 | 403 }
  | {
    type: 'deferred';
    reason: 'supervisor_offline' | 'supervisor_auth_failed' | 'waiting_for_runtime_activity' | 'runtime_activity_unknown' | 'pending_version_mismatch' | 'waiting_for_predecessor' | 'waiting_for_foreground_turn' | 'local_input_queued' | 'request_auth_source_cutover';
    retryAfterMs?: number;
  };

export type PendingMaterializationDiagnosticPhase =
  | 'materialize.delivery_reconcile'
  | 'materialize.pending_snapshot'
  | 'materialize.turn_status'
  | 'materialize.server_claim'
  | 'materialize.compatibility_transcript_lookup'
  | 'materialize.daemon_lifecycle'
  | 'materialize.provider_handoff'
  | 'materialize.delivery_settlement';

export type SessionUserMessageDeliveryInfo = Readonly<{
  seq: number | null;
  providerAcceptancePending?: boolean | undefined;
  pendingProviderAction?: PendingProviderAction | undefined;
  pendingRequestedAction?: PendingRequestedActionV1 | undefined;
}>;

export interface SessionClientPort {
  sessionId: string;
  updateAgentStateRequestSettlement(updater: (state: AgentState) => AgentState): Promise<void>;
  rpcHandlerManager: RpcHandlerManagerLike;
  getOrCreatePermissionRpcRouter?(): SessionPermissionRpcRouter;

  sendSessionEvent(event: SessionEventMessage, id?: string): void;
  wakePendingMaterialization?(): void;
  sendAgentMessage(provider: ACPProvider, body: ACPMessageData, opts?: { localId?: string; meta?: Record<string, unknown> }): void;
  sendAgentMessageCommitted(provider: ACPProvider, body: ACPMessageData, opts: { localId: string; meta?: Record<string, unknown>; provenance?: SessionTranscriptObservationProvenanceV1 }): Promise<void>;
  sendAgentMessageEphemeral?(
    provider: ACPProvider,
    body: ACPMessageData,
    opts: { localId: string; createdAt: number; updatedAt?: number; meta?: Record<string, unknown>; tick?: number },
  ): EphemeralSendResult;
  sendAgentMessageEphemeralDelta?(
    provider: ACPProvider,
    body: ACPMessageData,
    opts: { localId: string; tick: number; baseLength: number; createdAt: number; updatedAt?: number; meta?: Record<string, unknown> },
  ): EphemeralSendResult;
  getEphemeralStreamConnectionEpoch?(): number;

  updateMetadata(updater: (metadata: Metadata) => Metadata): void | Promise<void>;
  updateAgentState(updater: (state: AgentState) => AgentState, options?: AgentStateWriteOptions): void | Promise<void>;
  /** Phase-5 transport seam; absent until a client owns a real journal-backed snapshot handle. */
  getRuntimeActivitySnapshotPublisher?(): SessionRuntimeActivitySnapshotPublisher | null;
  getAgentStateSnapshot?(): AgentState | null;
  readSessionTurnsProjection?(): Promise<SessionTurnsProjectionV1 | null>;
  sessionTurnLifecycle?: SessionTurnLifecycleController;

  keepAlive(thinking: boolean, mode: 'local' | 'remote'): void;

  getMetadataSnapshot(): Metadata | null;
  getLastObservedMessageSeq?(): number;
  getCommittedUserMessageSeq?(localId: string): number | null;
  waitForCommittedUserMessageSeq?(
    localId: string,
    options?: CommittedUserMessageSeqWaitOptions,
  ): Promise<number | null>;
  reconcilePendingQueueState?(opts?: { force?: boolean }): Promise<boolean>;

  sendSessionDeath(): void;
  flush(): Promise<void>;
  close(): Promise<void>;

  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
}
