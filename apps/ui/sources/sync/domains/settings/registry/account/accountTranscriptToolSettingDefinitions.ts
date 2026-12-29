import { defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

export const ACCOUNT_TRANSCRIPT_TOOL_SETTING_DEFINITIONS = defineSettingDefinitions({
    transcriptStreamingCoalesceEnabled: {
        schema: z.boolean(),
        default: true,
        description: 'Whether transcript streaming updates are coalesced into frame-sized batches',
        storageScope: 'account',
    },
    transcriptStreamingCoalesceWindowMs: {
        schema: z.number(),
        default: 16,
        description: 'Coalescing window for transcript streaming (ms)',
        storageScope: 'account',
    },
    transcriptStreamingCoalesceMaxBatchSize: {
        schema: z.number(),
        default: 200,
        description: 'Maximum message batch size per coalesced flush',
        storageScope: 'account',
    },
});
