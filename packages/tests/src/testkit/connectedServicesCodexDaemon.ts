import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { patchAccountSettingsV2 } from './accountSettings';
import { createTestAuth, type TestAuth } from './auth';
import { seedCliDataKeyAuthForServer } from './cliAuth';
import { buildSubscriptionLogin, managedByMachine, storeProviderAccount } from './connectedAccounts';
import { startTestDaemon, type StartedDaemon } from './daemon/daemon';
import { ensureCliSharedDepsBuilt } from './process/cliDist';
import { startServerLight, type StartedServer } from './process/serverLight';

export type StartedConnectedServicesCodexDaemonFixture = Readonly<{
  server: StartedServer;
  serverBaseUrl: string;
  auth: TestAuth;
  machineId: string;
  machineKey: Uint8Array;
  serverId: string;
  daemon: StartedDaemon;
  daemonHomeDir: string;
  workspaceDir: string;
}>;

/** A relay, and the daemon of an account with one Codex login: the profile `work`, valid long enough that nobody renews it. */
export async function startConnectedServicesCodexDaemon(params: Readonly<{
  testDir: string;
  /** Names this daemon's machine as the managing machine before the daemon starts. */
  managedByThisMachine?: boolean;
  serverExtraEnv?: Record<string, string>;
  daemonExtraEnv?: Record<string, string>;
  /** Puts into the daemon's home what it shall find there when it starts. */
  prepareDaemonHome?: (daemonHomeDir: string) => Promise<unknown>;
}>): Promise<StartedConnectedServicesCodexDaemonFixture> {
  const server = await startServerLight({
    testDir: params.testDir,
    dbProvider: 'sqlite',
    ...(params.serverExtraEnv ? { extraEnv: params.serverExtraEnv } : {}),
  });
  const serverBaseUrl = server.baseUrl;
  const auth = await createTestAuth(serverBaseUrl);
  const daemonHomeDir = join(params.testDir, 'daemon-home');
  const workspaceDir = join(params.testDir, 'workspace');
  await mkdir(daemonHomeDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });
  await params.prepareDaemonHome?.(daemonHomeDir);

  const machineKey = Uint8Array.from(randomBytes(32));
  const { serverId, machineId } = await seedCliDataKeyAuthForServer({
    cliHome: daemonHomeDir,
    serverUrl: serverBaseUrl,
    token: auth.token,
    machineKey,
  });
  const material = { type: 'dataKey', machineKey } as const;
  await storeProviderAccount({
    serverBaseUrl,
    token: auth.token,
    material,
    record: buildSubscriptionLogin({ serviceId: 'openai-codex', profileId: 'work', expiresAt: Date.now() + 6 * 60 * 60_000 }),
  });
  if (params.managedByThisMachine) {
    await patchAccountSettingsV2({
      baseUrl: serverBaseUrl,
      token: auth.token,
      material,
      settingsPatch: managedByMachine(machineId),
    });
  }

  const daemonEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PIGGERCODE_VARIANT: 'dev',
    PIGGERCODE_SERVER_URL: serverBaseUrl,
    PIGGERCODE_WEBAPP_URL: serverBaseUrl,
    PIGGERCODE_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    ...(params.daemonExtraEnv ?? {}),
  };
  await ensureCliSharedDepsBuilt({ testDir: params.testDir, env: daemonEnv });
  const daemon = await startTestDaemon({
    testDir: params.testDir,
    happyHomeDir: daemonHomeDir,
    env: daemonEnv,
    startupTimeoutMs: 120_000,
  });

  return { server, serverBaseUrl, auth, machineId, machineKey, serverId, daemon, daemonHomeDir, workspaceDir };
}
