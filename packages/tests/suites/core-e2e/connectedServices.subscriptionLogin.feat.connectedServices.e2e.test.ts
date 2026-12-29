import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { buildSubscriptionLogin, managedByMachine, storeProviderAccount } from '../../src/testkit/connectedAccounts';
import { startClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { waitForFakeClaudeNativeAuthContract } from '../../src/testkit/fakeClaude';
import { startFakeTokenServer } from '../../src/testkit/fakeTokenServer';
import { fetchJson } from '../../src/testkit/http';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

/** A `codex` that shows its input box and copies the login it was started with to a file. */
async function writeCodexStandIn(folder: string, loginCopy: string): Promise<void> {
  const path = join(folder, 'codex');
  await writeFile(path, `#!/bin/sh
[ "$1" = --version ] && echo 'codex-cli 0.180.0' && exit 0
[ -t 0 ] || exit 1
cp "$CODEX_HOME/auth.json" '${loginCopy}'
printf '\\033[1m›\\033[0m \\033[2mAsk Codex to do anything\\033[0m\\n'
exec cat > /dev/null
`);
  await chmod(path, 0o755);
}

/** Lets the token server answer what the daemon asks Claude's service after a renewal: whose login it is now. */
function claudeServiceAt(url: string): string {
  const module = `const ask = globalThis.fetch;
globalThis.fetch = (url, init) => ask(typeof url === 'string' ? url.replace('https://api.anthropic.com', '${url}') : url, init);`;
  return `--import=data:text/javascript,${encodeURIComponent(module)}`;
}

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: the login of a subscription in a session', () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
  }, 60_000);

  /** An account with a login that has run out, and a daemon on the machine that manages the logins. */
  async function setUp(
    { agentId, serviceId }: { agentId: 'claude'; serviceId: 'claude-subscription' } | { agentId: 'codex'; serviceId: 'openai-codex' },
    respond: Parameters<typeof startFakeTokenServer>[0]['respond'],
  ) {
    const testDir = run.testDir(`subscription-login-${agentId}-${Date.now()}`);
    const directory = join(testDir, 'workspace');
    const programs = join(testDir, 'bin');
    await mkdir(directory);
    await mkdir(programs);
    const codexLogin = join(testDir, 'codex-login.json');
    await writeCodexStandIn(programs, codexLogin);

    const tokenServer = await startFakeTokenServer({ respond });
    cleanups.push(tokenServer.stop);
    const relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(relay.stop);
    const claude = await startClaudeDaemon({
      testDir,
      relayUrl: relay.baseUrl,
      env: {
        PATH: `${programs}${delimiter}${process.env.PATH}`,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, claudeServiceAt(new URL(tokenServer.tokenUrl).origin)].filter(Boolean).join(' '),
        PIGGERCODE_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '1',
        PIGGERCODE_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL: tokenServer.tokenUrl,
        PIGGERCODE_CONNECTED_SERVICES_OPENAI_CODEX_OAUTH_TOKEN_URL: tokenServer.tokenUrl,
      },
    });
    cleanups.push(claude.stop);

    await storeProviderAccount({
      serverBaseUrl: relay.baseUrl,
      token: claude.token,
      material: { type: 'legacy', secret: claude.secret },
      record: buildSubscriptionLogin({
        serviceId,
        profileId: 'work',
        expiresAt: Date.now() - 60_000,
        accessToken: 'expired-access',
        refreshToken: 'expired-refresh',
      }),
    });
    const settingsVersion = await upsertEncryptedAccountSettingsV2({
      baseUrl: relay.baseUrl,
      token: claude.token,
      secret: claude.secret,
      settings: managedByMachine(claude.machineId),
    });

    return {
      relayUrl: relay.baseUrl,
      claude,
      codexLogin,
      renewals: () => tokenServer.requests().filter((request) => request.path === new URL(tokenServer.tokenUrl).pathname),
      startSession: async () => await claude.startSession({
        directory,
        backendTarget: { kind: 'builtInAgent', agentId },
        accountSettingsVersionHint: settingsVersion,
        connectedServices: {
          v: 1,
          bindingsByServiceId: { [serviceId]: { source: 'connected', selection: 'profile', profileId: 'work' } },
        },
      }),
    };
  }

  it('is renewed before Claude starts, which finds the new one in its own home', async () => {
    const { claude, renewals, startSession } = await setUp({ agentId: 'claude', serviceId: 'claude-subscription' }, (request) => ({
      status: 200,
      body: request.path.endsWith('/profile')
        ? { account: { uuid: 'account-work', email_address: 'user@example.test' } }
        : { access_token: 'fresh-access', refresh_token: 'rotated-refresh', expires_in: 3600 },
    }));

    await startSession();

    expect(renewals()).toEqual([expect.objectContaining({ body: expect.stringContaining('expired-refresh') })]);
    const found = await waitForFakeClaudeNativeAuthContract(claude.claudeLog, (contract) => contract.mode === 'local');
    // Only the new access token: the refresh token stays with the daemon, and none of the two is in the environment.
    expect(found).toMatchObject({ ok: true, hasRefreshToken: false, hasOauthEnvToken: false, hasSetupEnvToken: false });
    expect(JSON.parse(await readFile(found.credentialsPath, 'utf8'))).toMatchObject({
      claudeAiOauth: { accessToken: 'fresh-access' },
    });
  }, 240_000);

  it('stops a Claude session from starting when it cannot be renewed, and is marked for a new sign-in', async () => {
    const { claude, relayUrl, renewals, startSession } = await setUp({ agentId: 'claude', serviceId: 'claude-subscription' }, () => ({
      status: 400,
      body: { error: 'invalid_grant', error_description: 'refresh token expired' },
    }));

    await expect(startSession()).rejects.toThrow('subscription_account_unavailable');

    expect(renewals()).not.toEqual([]);
    const { data } = await fetchJson<{ profiles: unknown[] }>(`${relayUrl}/v2/connect/claude-subscription/profiles`, {
      headers: { Authorization: `Bearer ${claude.token}` },
      timeoutMs: 20_000,
    });
    expect(data.profiles).toEqual([expect.objectContaining({ profileId: 'work', status: 'needs_reauth' })]);
  }, 240_000);

  it('is handed to Codex as it is, which renews it itself', async () => {
    const { codexLogin, renewals, startSession } = await setUp({ agentId: 'codex', serviceId: 'openai-codex' }, () => ({
      status: 500,
      body: {},
    }));

    await startSession();

    let login = '';
    await waitFor(async () => (login = await readFile(codexLogin, 'utf8').catch(() => '')) !== '', {
      timeoutMs: 30_000,
      context: 'codex was started',
    });
    expect(JSON.parse(login)).toMatchObject({ tokens: { access_token: 'expired-access', refresh_token: 'expired-refresh' } });
    expect(renewals()).toEqual([]);
  }, 240_000);
});
