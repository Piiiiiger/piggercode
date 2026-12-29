import { z } from 'zod';

import { SessionSummaryShardV1Schema } from '../../structuredMessages/sessionSummaryShardV1.js';
import { SessionSynopsisV1Schema } from '../../structuredMessages/sessionSynopsisV1.js';

export const MemorySummaryShardSystemRecordPayloadSchema = z
  .object({
    kind: z.literal('summary_shard.v1'),
    payload: SessionSummaryShardV1Schema,
  })
  .passthrough();
export type MemorySummaryShardSystemRecordPayload = z.infer<typeof MemorySummaryShardSystemRecordPayloadSchema>;

export const MemorySynopsisSystemRecordPayloadSchema = z
  .object({
    kind: z.literal('synopsis.v1'),
    payload: SessionSynopsisV1Schema,
  })
  .passthrough();
export type MemorySynopsisSystemRecordPayload = z.infer<typeof MemorySynopsisSystemRecordPayloadSchema>;

export const MemorySessionSystemRecordPayloadSchema = z.discriminatedUnion('kind', [
  MemorySummaryShardSystemRecordPayloadSchema,
  MemorySynopsisSystemRecordPayloadSchema,
]);
export type MemorySessionSystemRecordPayload = z.infer<typeof MemorySessionSystemRecordPayloadSchema>;

export const MemorySessionSystemRecordRawPayloadSchema = z.union([
  SessionSummaryShardV1Schema,
  SessionSynopsisV1Schema,
]);
export type MemorySessionSystemRecordRawPayload = z.infer<typeof MemorySessionSystemRecordRawPayloadSchema>;
