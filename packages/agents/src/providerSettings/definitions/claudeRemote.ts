import { z } from 'zod';
import { buildSettingArtifacts, type SettingDefinitionMap } from '@piggercode/protocol';

import type { ProviderSettingsDefinition } from '../types.js';

export const CLAUDE_REMOTE_PROVIDER_FIELDS = {
  claudeDynamicModelProbeEnabled: {
    schema: z.boolean(),
    default: true,
    description: 'Query the selected Claude account for available models',
    storageScope: 'account',
  },
  claudeRemoteSettingSources: {
    schema: z.enum(['project', 'user_project', 'none']),
    default: 'user_project' as 'project' | 'user_project' | 'none',
    description: 'Older form of claudeRemoteSettingSourcesV2, read when no list is stored',
    storageScope: 'account',
  },
  claudeRemoteSettingSourcesV2: {
    schema: z.array(z.enum(['user', 'project', 'local'])).max(3),
    default: ['user', 'project', 'local'] as readonly ('user' | 'project' | 'local')[],
    description: 'Claude settings the command suggestions of a new session are read from',
    storageScope: 'account',
  },
  claudeCodeIncludeInNativeHistory: {
    schema: z.boolean(),
    default: false,
    description: 'Mark background runs of Claude so they can appear in the history of Claude Code',
    storageScope: 'account',
  },
} as const satisfies SettingDefinitionMap;

const CLAUDE_REMOTE_PROVIDER_ARTIFACTS = buildSettingArtifacts(CLAUDE_REMOTE_PROVIDER_FIELDS);

export const CLAUDE_REMOTE_PROVIDER_SETTINGS_DEFINITION: ProviderSettingsDefinition = Object.freeze({
  providerId: 'claude',
  fields: CLAUDE_REMOTE_PROVIDER_ARTIFACTS.definitions,
});
