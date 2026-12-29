import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { probeEnv } from '@/backends/agy/accounts/probeAgyAccountUsage';
import { configuration } from '@/configuration';
import type { BackendIsolationBundle, BackendIsolationRequest } from '@/runtime/isolation/types';

export const PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR = 'PIGGERCODE_AGY_LOGIN_HOME' as const;

export function resolveIsolation(
  request: BackendIsolationRequest,
  baseBundle: BackendIsolationBundle,
): BackendIsolationBundle {
  const root = join(
    configuration.activeServerDir,
    'isolation',
    request.backendId,
    request.scope,
    request.isolationId,
  );
  const isolatedCwd = join(root, 'cwd');
  const statePath = join(root, 'state.json');

  const separateLoginHome =
    typeof baseBundle.env[PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR] === 'string'
    && baseBundle.env[PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR].trim().length > 0
      ? baseBundle.env[PIGGERCODE_AGY_LOGIN_HOME_ENV_VAR].trim()
      : null;

  const separateRuntimeDir = separateLoginHome ? join(root, 'run') : null;

  mkdirSync(isolatedCwd, { recursive: true, mode: 0o700 });
  if (separateRuntimeDir) {
    mkdirSync(separateRuntimeDir, { recursive: true, mode: 0o700 });
  }

  const effectiveHome = separateLoginHome ?? baseBundle.env.HOME ?? homedir();
  const agyEnv = probeEnv(statePath, effectiveHome, separateRuntimeDir);

  const normalizedEnv: Record<string, string> = {};
  for (const [key, val] of Object.entries(agyEnv)) {
    if (typeof val === 'string') {
      normalizedEnv[key] = val;
    }
  }

  return {
    ...baseBundle,
    env: normalizedEnv,
    // agy files a conversation under the folder it works in: in the project's, `agy --continue` would take up a run's.
    workingDirectory: isolatedCwd,
    cleanup: async () => {
      try {
        await rm(root, { recursive: true, force: true });
      } finally {
        await baseBundle.cleanup?.();
      }
    },
  };
}
