import { defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

export const ServerSelectionGroupSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(100),
    serverIds: z.array(z.string()).default([]),
    presentation: z.enum(['grouped', 'flat-with-badge']).default('grouped'),
});

export const ACCOUNT_SERVER_SELECTION_SETTING_DEFINITIONS = defineSettingDefinitions({
    serverSelectionGroups: {
        schema: z.array(ServerSelectionGroupSchema),
        default: [],
        description: 'Saved server selection groups',
        storageScope: 'account',
    },
    serverSelectionActiveTargetId: {
        schema: z.string().nullable(),
        default: null,
        description: 'Explicit active server selection target id',
        storageScope: 'account',
    },
});
