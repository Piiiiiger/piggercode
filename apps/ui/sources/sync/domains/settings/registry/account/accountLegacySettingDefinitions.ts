import { defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

export const ACCOUNT_LEGACY_SETTING_DEFINITIONS = defineSettingDefinitions({
    compactSessionView: {
        schema: z.boolean(),
        default: true,
        description: 'Whether to use compact view for active sessions',
        storageScope: 'account',
    },
    compactSessionViewMinimal: {
        schema: z.boolean(),
        default: true,
        description: 'Whether compact session view should use the narrow layout',
        storageScope: 'account',
    },
});
