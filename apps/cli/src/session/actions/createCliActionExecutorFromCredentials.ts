import type { Credentials } from '@/persistence';
import type { DirectSpawnedSessionTransport } from '@/session/services/createSpawnedSession';
import type { ActionExecutorDeps } from '@piggercode/protocol';
import { resolveSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import { NO_CALLING_SESSION_ID, readCurrentHappierSessionIdFromEnv } from '@/agent/runtime/session/currentSessionIdEnv';

import { createCliActionExecutor } from './createCliActionExecutor';

export function createCliActionExecutorFromCredentials(params: Readonly<{
  credentials: Credentials;
  directSpawnTransport?: DirectSpawnedSessionTransport;
  overrides?: Partial<ActionExecutorDeps>;
  processEnv?: NodeJS.ProcessEnv;
}>): ReturnType<typeof createCliActionExecutor> {
  const ctx = resolveSessionEncryptionContextFromCredentials(params.credentials);
  const callerSessionId = readCurrentHappierSessionIdFromEnv(params.processEnv ?? process.env);

  return createCliActionExecutor({
    token: params.credentials.token,
    credentials: params.credentials,
    sessionId: callerSessionId ?? NO_CALLING_SESSION_ID,
    currentSessionPermissionAuthority: 'ambient_context',
    ctx,
    ...(params.directSpawnTransport ? { directSpawnTransport: params.directSpawnTransport } : {}),
  }, params.overrides);
}
