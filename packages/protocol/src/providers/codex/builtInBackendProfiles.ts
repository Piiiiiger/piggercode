import type { AIBackendProfile } from '../../profiles/backendProfileSchema.js';
import { BUILT_IN_BACKEND_PROFILE_VERSION } from '../../profiles/builtInProfileVersion.js';

export const CODEX_BUILT_IN_BACKEND_PROFILES: ReadonlyArray<AIBackendProfile> = [
  {
    id: 'codex',
    name: 'Codex (Default)',
    authMode: 'machineLogin',
    requiresMachineLoginTargetKey: 'agent:codex',
    environmentVariables: [],
    defaultPermissionModeByTargetKey: { 'agent:codex': 'default' },
    defaultPermissionModeByAgent: {},
    defaultPersistenceModeByTargetKey: {},
    defaultPersistenceModeByAgent: {},
    compatibilityByTargetKey: { 'agent:claude': false, 'agent:codex': true },
    compatibility: {},
    envVarRequirements: [],
    isBuiltIn: true,
    defaultEnabled: true,
    createdAt: 0,
    updatedAt: 0,
    version: BUILT_IN_BACKEND_PROFILE_VERSION,
  },
] as const;
