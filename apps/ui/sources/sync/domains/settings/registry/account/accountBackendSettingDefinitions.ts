import { buildBackendTargetKey, defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

import { AGENT_IDS } from '@/agents/registry/registryCore';

const DEFAULT_BACKEND_ENABLED_BY_TARGET_KEY: Record<string, boolean> = Object.fromEntries(
    AGENT_IDS.map((id) => [buildBackendTargetKey({ kind: 'builtInAgent', agentId: id }), true]),
);

const BACKEND_CLI_SOURCE_PREFERENCE_VALUES = ['system-first', 'managed-first'] as const;

export const BackendCliSourcePreferenceSchema = z.enum(BACKEND_CLI_SOURCE_PREFERENCE_VALUES);
export const BackendCliSourcePreferenceByIdSchema = z.preprocess((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).filter(
            ([, value]) => value === 'system-first' || value === 'managed-first',
        ),
    );
}, z.record(z.string(), BackendCliSourcePreferenceSchema)).default({});

export const ACCOUNT_BACKEND_SETTING_DEFINITIONS = defineSettingDefinitions({
    backendEnabledByTargetKey: {
        schema: z.record(z.string(), z.boolean()).default(DEFAULT_BACKEND_ENABLED_BY_TARGET_KEY),
        default: DEFAULT_BACKEND_ENABLED_BY_TARGET_KEY,
        description: 'Per-backend enable/disable toggles',
        storageScope: 'account',
    },
    backendCliSourcePreferenceById: {
        schema: BackendCliSourcePreferenceByIdSchema,
        default: {},
        description: 'Per-backend CLI source preference (system-first or managed-first)',
        storageScope: 'account',
    },
});
