import { STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS } from '@piggercode/cli-common/firstPartyRuntime';

import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';
import {
  PIGGERCODE_RUNTIME_CONTEXT_ENV_KEYS,
  resolveHappierRuntimeContextEnv,
  type HappierRuntimeServerContext,
} from '@/utils/env/resolveHappierRuntimeContextEnv';

type ChildServerSelectionEnv = HappierRuntimeServerContext;

const DAEMON_ONLY_ENV_KEYS = [
  'PIGGERCODE_DAEMON_EXECUTION_GENERATION_V1',
  'PIGGERCODE_SESSION_AUTOSTART_DAEMON',
  'PIGGERCODE_DAEMON_RUNTIME_ID',
  'PIGGERCODE_DAEMON_STARTUP_SOURCE',
  'PIGGERCODE_DAEMON_TAKEOVER',
  // Old runner snapshots and terminal servers can outlive the daemon upgrade.
  'PIGGERCODE_DAEMON_SPAWN_SELF_MIGRATE_CGROUP',
  // The desktop management marker a service definition hands its daemon.
  'PIGGERCODE_DAEMON_SERVICE_MANAGED_BY',
  'PIGGERCODE_DAEMON_SERVICE_BUNDLE_ID',
] as const;

export const DAEMON_DECIDED_CHILD_ENV_KEYS = [
  ...PIGGERCODE_RUNTIME_CONTEXT_ENV_KEYS,
  ...STANDARD_MANAGED_CLI_RELEASE_CHANNEL_ENV_KEYS,
  ...DAEMON_ONLY_ENV_KEYS,
] as const;

export function buildSpawnChildProcessEnv(params: {
  processEnv: NodeJS.ProcessEnv;
  extraEnv: Record<string, string | undefined>;
  homeDir?: string;
  serverSelectionEnv?: ChildServerSelectionEnv;
}): NodeJS.ProcessEnv {
  const env = stripNestedSessionDetectionEnv({ ...params.processEnv, ...params.extraEnv });
  for (const key of DAEMON_ONLY_ENV_KEYS) delete env[key];
  Object.assign(env, resolveHappierRuntimeContextEnv({ homeDir: params.homeDir }));

  if (params.serverSelectionEnv) {
    // Clear any stale inherited split URLs, then apply the authoritative selection
    // via the shared runtime-context resolver (single source of truth shared with
    // the coding-agent spawn seam). For a relay with one address the resolver omits the
    // local/public URLs, so they must be cleared here first.
    delete env.PIGGERCODE_PUBLIC_SERVER_URL;
    delete env.PIGGERCODE_LOCAL_SERVER_URL;
    Object.assign(env, resolveHappierRuntimeContextEnv({
      // Older daemons used the stable active-server id for both credentials and daemon
      // lifecycle. Promote that already-resolved daemon selection for children when the explicit
      // lifecycle variable is absent; current daemons keep the two scopes independent.
      daemonLifecycleScopeId:
        String(params.processEnv.PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID ?? '').trim()
        || params.serverSelectionEnv.activeServerId,
      server: params.serverSelectionEnv,
    }));
  }

  return env;
}
