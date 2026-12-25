import type { PendingForegroundSteerability } from '@/api/session/pendingForegroundSteerability';
import type { SessionPendingQueueDeliveryTiming } from '@piggercode/protocol';

export type { PendingForegroundSteerability };

export type PendingQueueDeliveryTiming = SessionPendingQueueDeliveryTiming;

export type DrainPendingStoppedReason =
  | 'aborted'
  | 'auth_failure'
  | 'deferred'
  | 'drain_disallowed'
  | 'error'
  | 'materialization_blocked'
  | 'max_pop_per_wake'
  | 'no_pending';

export type DrainPendingOptions = {
  maxPopPerWake?: number | undefined;
  reason?: string | undefined;
  abortSignal?: AbortSignal | undefined;
  shouldContinue?: (() => boolean) | undefined;
  logPrefix?: string | undefined;
  activeTurnSteerability?: PendingForegroundSteerability | undefined;
  resolveActiveTurnSteerability?: (() => PendingForegroundSteerability) | undefined;
  pendingQueueDeliveryTiming?: PendingQueueDeliveryTiming | undefined;
  resolvePendingQueueDeliveryTiming?: (() => PendingQueueDeliveryTiming | undefined) | undefined;
};

export type DrainPendingResult = {
  materialized: number;
  stoppedReason: DrainPendingStoppedReason;
};

export type ActiveTurnPendingPumpOptions = Omit<DrainPendingOptions, 'abortSignal'> & {
  abortSignal: AbortSignal;
};
