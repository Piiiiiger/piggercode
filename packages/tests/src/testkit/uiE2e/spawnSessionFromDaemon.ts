import { randomUUID } from 'node:crypto';

import { useApiKeyAccount } from '../connectedAccounts';
import type { StartedDaemon } from '../daemon/daemon';
import { daemonControlPostJson } from '../daemon/controlServerClient';

type SpawnSessionSuccessResponse = Readonly<{
  success: true;
  sessionId: string;
}>;

function isSpawnSessionSuccessResponse(value: unknown): value is SpawnSessionSuccessResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    'success' in value &&
    value.success === true &&
    'sessionId' in value &&
    typeof value.sessionId === 'string'
  );
}

/** Starts a session on the computer of `authenticateAndStartDaemon`. It needs tmux. */
export async function spawnSessionFromDaemon(params: Readonly<{
  daemon: StartedDaemon;
  directory: string;
  agent?: 'claude' | 'codex';
}>): Promise<string> {
  const agentId = params.agent ?? 'claude';
  const token = params.daemon.state.controlToken;
  if (!token) throw new Error('daemon control token missing');

  const response = await daemonControlPostJson<unknown>({
    port: params.daemon.state.httpPort,
    path: '/spawn-session',
    controlToken: token,
    body: {
      directory: params.directory,
      spawnNonce: randomUUID(),
      backendTarget: { kind: 'builtInAgent', agentId },
      connectedServices: useApiKeyAccount(agentId === 'codex' ? 'openai' : 'anthropic'),
    },
  });
  if (response.status < 200 || response.status >= 300 || !isSpawnSessionSuccessResponse(response.data)) {
    throw new Error(`Failed to spawn session (status=${response.status}): ${JSON.stringify(response.data)}`);
  }
  return response.data.sessionId;
}
