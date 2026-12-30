import type { AIBackendProfile } from '../../profiles/backendProfileSchema.js';
import { BUILT_IN_BACKEND_PROFILE_VERSION } from '../../profiles/builtInProfileVersion.js';

export const CLAUDE_BUILT_IN_BACKEND_PROFILES: ReadonlyArray<AIBackendProfile> = [
  {
    id: 'anthropic',
    name: 'Anthropic (Default)',
    authMode: 'machineLogin',
    requiresMachineLoginTargetKey: 'agent:claude',
    environmentVariables: [],
    defaultPermissionModeByTargetKey: { 'agent:claude': 'default' },
    defaultPermissionModeByAgent: {},
    defaultPersistenceModeByTargetKey: {},
    defaultPersistenceModeByAgent: {},
    compatibilityByTargetKey: { 'agent:claude': true, 'agent:codex': false },
    compatibility: {},
    envVarRequirements: [],
    isBuiltIn: true,
    defaultEnabled: true,
    createdAt: 0,
    updatedAt: 0,
    version: BUILT_IN_BACKEND_PROFILE_VERSION,
  },
] as const;
