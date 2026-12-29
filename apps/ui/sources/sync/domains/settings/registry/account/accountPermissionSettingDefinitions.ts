import { buildBackendTargetKey, defineSettingDefinitions } from '@piggercode/protocol';
import { z } from 'zod';

import { AGENT_IDS } from '@/agents/registry/registryCore';
import { PERMISSION_MODES } from '@/constants/PermissionModes';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';

const DEFAULT_SESSION_PERMISSION_MODE_BY_TARGET_KEY: Record<string, PermissionMode> = Object.fromEntries(
    AGENT_IDS.map((id) => [buildBackendTargetKey({ kind: 'builtInAgent', agentId: id }), 'default']),
);

export const ACCOUNT_PERMISSION_SETTING_DEFINITIONS = defineSettingDefinitions({
    sessionDefaultPermissionModeByTargetKey: {
        schema: z.record(z.string(), z.enum(PERMISSION_MODES)).default(DEFAULT_SESSION_PERMISSION_MODE_BY_TARGET_KEY),
        default: DEFAULT_SESSION_PERMISSION_MODE_BY_TARGET_KEY,
        description: 'Default permission mode per agent for new sessions',
        storageScope: 'account',
    },
});
