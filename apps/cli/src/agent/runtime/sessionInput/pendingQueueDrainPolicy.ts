import {
  DEFAULT_SESSION_PENDING_QUEUE_DELIVERY_TIMING,
  SessionPendingQueueDeliveryTimingSchema,
  type AccountSettings,
  type SessionPendingQueueDeliveryTiming,
} from '@piggercode/protocol';
import type { SessionRuntimeActivityProjectionBoundary } from '@/api/session/runtimeActivityProjection';

export type PendingQueueRuntimeActivityProjection = SessionRuntimeActivityProjectionBoundary;

export function resolveSessionPendingQueueDeliveryTiming(
  settings: Pick<AccountSettings, 'sessionPendingQueueDeliveryTiming'> | null | undefined,
): SessionPendingQueueDeliveryTiming {
  const parsed = SessionPendingQueueDeliveryTimingSchema.safeParse(settings?.sessionPendingQueueDeliveryTiming);
  return parsed.success ? parsed.data : DEFAULT_SESSION_PENDING_QUEUE_DELIVERY_TIMING;
}
