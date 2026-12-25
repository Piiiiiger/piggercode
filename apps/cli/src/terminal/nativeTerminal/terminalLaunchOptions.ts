import {
  readSpawnConfigOptionOverrideValue,
  type AcpConfigOptionOverridesV1,
  type SpawnConfigOptionValue,
} from '@piggercode/protocol';

import type { PermissionMode } from '@/api/types';

/** What a start from the command line asks an agent's own terminal for, aliases merged (`mergeSpawnConfigOptionAliases`). */
export type TerminalLaunchOptions = Readonly<{
  modelId: string | null;
  /** Only a permission option that was typed: a launch profile's or the account's default may give way to an agent mode. */
  typedPermissionMode: PermissionMode | null;
  agentModeId: string | null;
  configOptionOverrides: AcpConfigOptionOverridesV1 | null;
  /** The launch profile named, by id or name. */
  launchProfile: string | null;
}>;

/**
 * Says, one sentence each, which of the choices the agent's launch would drop without a word, and why; nothing when
 * every choice reaches the agent. Each agent answers with the functions its launch itself uses, so that the answer
 * cannot differ from what the launch does.
 */
export type TerminalLaunchOptionCheck = (options: TerminalLaunchOptions) => readonly string[];

/** The options chosen by id; one that was cleared is no choice. */
export function chosenConfigOptions(
  overrides: AcpConfigOptionOverridesV1 | null,
): ReadonlyArray<Readonly<{ id: string; value: SpawnConfigOptionValue }>> {
  return Object.keys(overrides?.overrides ?? {}).flatMap((id) => {
    const value = readSpawnConfigOptionOverrideValue(overrides, id);
    return value === undefined ? [] : [{ id, value }];
  });
}
