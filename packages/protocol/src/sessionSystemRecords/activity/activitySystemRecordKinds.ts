import { z } from 'zod';

export const SESSION_SYSTEM_RECORD_ACTIVITY_NAMESPACE = 'activity' as const;

/**
 * Durable record kinds in the `activity` namespace.
 *
 * Append only. CLI versions up to 0.3.83 name their kinds by tuple index, so reordering this list
 * silently retargets a publisher.
 */
export const ACTIVITY_SESSION_SYSTEM_RECORD_KINDS = [
  'workflow_run.v1',
  'background_task.v1',
] as const;

export const ActivitySessionSystemRecordKindSchema = z.enum(ACTIVITY_SESSION_SYSTEM_RECORD_KINDS);
export type ActivitySessionSystemRecordKind = z.infer<typeof ActivitySessionSystemRecordKindSchema>;
