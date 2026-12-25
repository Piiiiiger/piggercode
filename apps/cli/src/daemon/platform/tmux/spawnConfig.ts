import { buildHappyCliSubprocessLaunchSpec, type HappyCliSubprocessLaunchOptions } from '@/utils/spawnHappyCLI';
import type { CatalogAgentId } from '@/backends/types';
import { buildSpawnChildProcessEnv, DAEMON_DECIDED_CHILD_ENV_KEYS } from '../../spawn/buildSpawnChildProcessEnv';
import type { HappierRuntimeServerContext } from '@/utils/env/resolveHappierRuntimeContextEnv';
import { resolveSystemdUserSessionLaunchSpec } from '../linux/resolveSystemdUserSessionLaunchSpec';

type TmuxSpawnAgentId = CatalogAgentId;

export function buildTmuxWindowEnv(
  daemonEnv: NodeJS.ProcessEnv,
  extraEnv: Record<string, string>,
): Record<string, string> {
  const essentialKeys = [
    'PATH',
    'HOME',
    'SHELL',
    'LANG',
    'LC_ALL',
    'LC_CTYPE',
    'TERM',
    'TMPDIR',
    'TSX_TSCONFIG_PATH',
    'USER',
    'LOGNAME',
    'DBUS_SESSION_BUS_ADDRESS',
    'XDG_RUNTIME_DIR',
  ] as const;

  const filteredDaemonEnv = Object.fromEntries(
    essentialKeys
      .map((key) => [key, daemonEnv[key]] as const)
      .filter(([, value]) => typeof value === 'string' && value.length > 0),
  ) as Record<string, string>;

  return { ...filteredDaemonEnv, ...extraEnv };
}

/** The command line and environment of a session runner in its tmux window. */
export async function buildTmuxSpawnConfig(params: Readonly<{
  agent: TmuxSpawnAgentId;
  extraEnv: Record<string, string>;
  extraArgs?: string[];
  launchOptions?: HappyCliSubprocessLaunchOptions;
  processEnv?: NodeJS.ProcessEnv;
  homeDir?: string;
  serverSelectionEnv?: HappierRuntimeServerContext;
}>): Promise<{
  commandTokens: string[];
  tmuxEnv: Record<string, string>;
}> {
  const args = [
    params.agent,
    '--happy-starting-mode',
    'local',
    '--started-by',
    'daemon',
    ...(params.extraArgs ?? []),
  ];

  const launchSpec = buildHappyCliSubprocessLaunchSpec(args, params.launchOptions);
  const processEnv = params.processEnv ?? process.env;
  const extraEnv = { ...params.extraEnv, ...(launchSpec.env ?? {}) };
  // tmux's server environment may be stale; empty values explicitly mask inherited keys.
  const childEnv = buildSpawnChildProcessEnv({
    processEnv,
    extraEnv,
    homeDir: params.homeDir,
    serverSelectionEnv: params.serverSelectionEnv,
  });
  const daemonDecidedEnv = Object.fromEntries(
    DAEMON_DECIDED_CHILD_ENV_KEYS.map((key) => [key, childEnv[key] ?? '']),
  );
  const tmuxEnv = buildTmuxWindowEnv(processEnv, { ...extraEnv, ...daemonDecidedEnv });
  const effectiveLaunchSpec = await resolveSystemdUserSessionLaunchSpec({ launchSpec, environment: tmuxEnv }) ?? launchSpec;

  return {
    commandTokens: [effectiveLaunchSpec.filePath, ...effectiveLaunchSpec.args],
    tmuxEnv: { ...tmuxEnv, ...(effectiveLaunchSpec.env ?? {}) },
  };
}
