import { configuration } from '@/configuration';

import {
  resolveHappierRuntimeContextEnv,
} from '@/utils/env/resolveHappierRuntimeContextEnv';

/**
 * Resolve the authoritative Happier runtime-context env from the process's
 * resolved `configuration` singleton.
 *
 * It goes in front of the `piggercode tools` command a background run is given
 * for its shell, so that this command reads the credentials of the right home
 * folder and talks to the right server whatever the shell inherited.
 *
 * `configuration` has already merged env overrides with persisted server
 * selection, so this is the single resolved view; consumers do not re-resolve.
 */
export function resolveHappierRuntimeContextEnvFromConfiguration(): Record<string, string> {
  return resolveHappierRuntimeContextEnv({
    homeDir: configuration.happyHomeDir,
    daemonLifecycleScopeId:
      String(process.env.PIGGERCODE_DAEMON_LIFECYCLE_SCOPE_ID ?? '').trim()
      || configuration.activeServerId,
    server: {
      activeServerId: configuration.activeServerId,
      canonicalServerUrl: configuration.serverUrl,
      apiServerUrl: configuration.apiServerUrl,
      webappUrl: configuration.webappUrl,
    },
  });
}
