import { type Page } from '@playwright/test';

import { readSignedInAccount, storeApiKeyAccount } from '../connectedAccounts';
import { startTestDaemon, type StartedDaemon } from '../daemon/daemon';
import { moveToSessionHome } from '../daemon/sessionHome';
import { approveTerminalConnect } from './approveTerminalConnect';
import { startCliAuthLoginForTerminalConnect } from './cliTerminalConnect';
import { acknowledgeTerminalConnectSuccessIfPresent } from './acknowledgeTerminalConnectSuccessIfPresent';
import { gotoCommittedWithRetries, gotoDomContentLoadedWithPathFallback } from './pageNavigation';
import { ensureAccountReadyForConnect } from './ensureAccountReadyForConnect';
import { waitForInitialAppUi } from './waitForInitialAppUi';

type SignedInDaemonParams = Readonly<{
  testDir: string;
  cliHomeDir: string;
  serverUrl: string;
  cliServerUrl?: string;
  uiBaseUrl: string;
  daemonStartupTimeoutMs?: number;
  extraEnv?: NodeJS.ProcessEnv;
}>;

/**
 * Starts the daemon of a computer whose command line is signed in. The account gets an API key for Claude and one for
 * Codex, which `spawnSessionFromDaemon` uses: no session starts without an account.
 */
export async function startSignedInDaemon(params: SignedInDaemonParams): Promise<StartedDaemon> {
  const account = await readSignedInAccount({ serverBaseUrl: params.serverUrl, cliHomeDir: params.cliHomeDir });
  await storeApiKeyAccount({ ...account, serviceId: 'anthropic' });
  await storeApiKeyAccount({ ...account, serviceId: 'openai' });

  const home = await moveToSessionHome(params.cliHomeDir, params.testDir);
  const withHome = (daemon: StartedDaemon): StartedDaemon => ({
    ...daemon,
    stop: async () => {
      await daemon.stop();
      await home.remove();
    },
    restart: async () => withHome(await daemon.restart()),
  });
  try {
    return withHome(await startTestDaemon({
      testDir: params.testDir,
      happyHomeDir: home.dir,
      startupTimeoutMs: params.daemonStartupTimeoutMs,
      env: {
        ...process.env,
        ...(params.extraEnv ?? {}),
        CI: '1',
        PIGGERCODE_SERVER_URL: params.cliServerUrl ?? params.serverUrl,
        PIGGERCODE_WEBAPP_URL: params.uiBaseUrl,
        PIGGERCODE_VARIANT: 'dev',
        PIGGERCODE_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
      },
    }));
  } catch (error) {
    await home.remove();
    throw error;
  }
}

/** Signs the page in, connects a command line to its account and starts that computer's daemon. */
export async function authenticateAndStartDaemon(params: SignedInDaemonParams & Readonly<{
  page: Page;
  createAccount?: boolean;
  accountReadyTimeoutMs?: number;
  beforeTerminalConnect?: (page: Page) => Promise<void>;
  initialUiGotoTimeoutMs?: number;
  initialUiReadyTimeoutMs?: number;
  terminalConnectUrlTimeoutMs?: number;
}>): Promise<StartedDaemon> {
  await gotoCommittedWithRetries(params.page, params.uiBaseUrl, params.initialUiGotoTimeoutMs);
  await waitForInitialAppUi({
    page: params.page,
    timeoutMs: params.initialUiReadyTimeoutMs,
    reloadOnFailure: false,
  });
  await ensureAccountReadyForConnect({
    page: params.page,
    timeoutMs: params.accountReadyTimeoutMs ?? 120_000,
    clickCreateAccount: params.createAccount !== false,
  });

  await params.beforeTerminalConnect?.(params.page);

  const cliLogin = await startCliAuthLoginForTerminalConnect({
    testDir: params.testDir,
    cliHomeDir: params.cliHomeDir,
    serverUrl: params.cliServerUrl ?? params.serverUrl,
    webappUrl: params.uiBaseUrl,
    connectUrlTimeoutMs: params.terminalConnectUrlTimeoutMs,
    env: {
      ...process.env,
      ...(params.extraEnv ?? {}),
      CI: '1',
      PIGGERCODE_DISABLE_CAFFEINATE: '1',
      PIGGERCODE_VARIANT: 'dev',
      PIGGERCODE_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    },
  });

  try {
    await gotoDomContentLoadedWithPathFallback(params.page, cliLogin.connectUrl, '/terminal/connect', 90_000);
    await approveTerminalConnect({ page: params.page });
    await cliLogin.waitForSuccess();
    await acknowledgeTerminalConnectSuccessIfPresent(params.page);
  } finally {
    await cliLogin.stop().catch(() => {});
  }

  return await startSignedInDaemon(params);
}
