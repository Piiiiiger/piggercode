import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { ConnectedServiceBindingsV1 } from '@piggercode/protocol';

import { createTestAuth } from '../auth';
import { seedCliAuthForServer } from '../cliAuth';
import { storeApiKeyAccount, useApiKeyAccount } from '../connectedAccounts';
import { fakeClaudeFixturePath } from '../fakeClaude';
import { fetchMachineIdentities } from '../machineIdentity';
import { waitFor } from '../timing';
import { askDaemon } from './controlServerClient';
import { startTestDaemon, type StartedDaemon } from './daemon';
import { createSessionHome } from './sessionHome';

export type ClaudeDaemon = Readonly<{
  token: string;
  secret: Uint8Array;
  machineId: string;
  homeDir: string;
  env: NodeJS.ProcessEnv;
  /** Where the stand-in for Claude writes down how it was started and what it was told. */
  claudeLog: string;
  daemon: StartedDaemon;
  /** Names the API key of the account in a start; a background run does not take it from its session. */
  connectedServices: ConnectedServiceBindingsV1;
  /** Starts a session in its terminal and returns its id: Claude with an API key of the account, unless the request says otherwise. */
  startSession: (request: Readonly<{ directory: string; [option: string]: unknown }>) => Promise<string>;
  /** Stops the daemon and its sessions and deletes the home; the logs stay with those of the test. */
  stop: () => Promise<void>;
}>;

/** A daemon that can start Claude sessions, of a new account on the relay unless one is given. They need tmux. */
export async function startClaudeDaemon(params: Readonly<{
  testDir: string;
  relayUrl: string;
  /** The account of another daemon, which this one joins as a second computer. */
  account?: Pick<ClaudeDaemon, 'token' | 'secret'>;
  env?: NodeJS.ProcessEnv;
}>): Promise<ClaudeDaemon> {
  const { token, secret } = params.account ?? {
    token: (await createTestAuth(params.relayUrl)).token,
    secret: Uint8Array.from(randomBytes(32)),
  };
  const connectedServices = params.account ? useApiKeyAccount('anthropic') : await storeApiKeyAccount({
    serverBaseUrl: params.relayUrl,
    token,
    material: { type: 'legacy', secret },
    serviceId: 'anthropic',
  });
  const home = await createSessionHome(params.testDir);
  try {
    const { machineId } = await seedCliAuthForServer({ cliHome: home.dir, serverUrl: params.relayUrl, token, secret });
    const claudeLog = join(params.testDir, 'fake-claude.jsonl');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PIGGERCODE_VARIANT: 'dev',
      PIGGERCODE_SERVER_URL: params.relayUrl,
      PIGGERCODE_WEBAPP_URL: params.relayUrl,
      PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
      PIGGERCODE_E2E_FAKE_CLAUDE_LOG: claudeLog,
      ...params.env,
    };
    const daemon = await startTestDaemon({ testDir: params.testDir, happyHomeDir: home.dir, env });
    // The daemon answers here before its machine is known to the relay; until then it starts nothing with a subscription.
    await waitFor(async () => (await fetchMachineIdentities({ baseUrl: params.relayUrl, token })).some((machine) => machine.id === machineId && machine.active), {
      timeoutMs: 30_000,
      context: 'the machine is online',
    });
    return {
      token,
      secret,
      machineId,
      homeDir: home.dir,
      env,
      claudeLog,
      daemon,
      connectedServices,
      startSession: async (request) => {
        const answer = await askDaemon<{ sessionId?: string }>(daemon.state, '/spawn-session', {
          connectedServices,
          spawnNonce: randomUUID(),
          ...request,
        });
        if (!answer.sessionId) throw new Error(`The daemon named no session: ${JSON.stringify(answer)}`);
        return answer.sessionId;
      },
      stop: home.remove,
    };
  } catch (error) {
    await home.remove();
    throw error;
  }
}
