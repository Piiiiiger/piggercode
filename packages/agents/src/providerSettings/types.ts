import type { SettingDefinitionMap } from '@piggercode/protocol';

import type { AgentId } from '../types.js';

export type ProviderSettingsResolveSpawnExtras = (args: Readonly<{
  agentId: AgentId;
  settings: Readonly<Record<string, unknown>>;
}>) => Readonly<Record<string, unknown>>;

export type ProviderSettingsDefinition = Readonly<{
  providerId: AgentId;
  fields: SettingDefinitionMap;
  resolveSpawnExtras?: ProviderSettingsResolveSpawnExtras;
}>;
