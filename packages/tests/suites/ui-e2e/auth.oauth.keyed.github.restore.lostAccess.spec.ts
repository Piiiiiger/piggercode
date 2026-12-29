import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { countInRelayDatabase } from '../../src/testkit/relayDatabase';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { waitForInitialAppUi } from '../../src/testkit/uiE2e/waitForInitialAppUi';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startFakeGitHubOAuthServer, type StopFn } from '../../src/testkit/oauth/fakeGithubOAuthServer';
import { requireAppCredentials } from '../../src/testkit/uiE2e/appCredentials';
import { clickWelcomeSignupProvider } from '../../src/testkit/uiE2e/clickWelcomeSignupProvider';

const run = createRunDirs({ runLabel: 'ui-e2e' });

type GithubOAuthHarness = Readonly<{
  baseUrl: string;
  stop: StopFn;
  getCounts: () => Readonly<Record<string, number>>;
}>;

test.describe('ui e2e: keyed GitHub OAuth restore + lost access', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('auth-oauth-keyed-github-restore-lost-access-suite');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let oauth: GithubOAuthHarness | null = null;

  test.beforeAll(async () => {
    test.setTimeout(600_000);
    await mkdir(suiteDir, { recursive: true });

    oauth = await startFakeGitHubOAuthServer();

    const uiPort = await reserveAvailablePort();
    const uiReturnBaseUrl = `http://127.0.0.1:${uiPort}`;

    const serverPort = await reserveAvailablePort();
    const serverBaseUrl = `http://127.0.0.1:${serverPort}`;

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      __portAllocator: async () => serverPort,
      extraEnv: {
        AUTH_ANONYMOUS_SIGNUP_ENABLED: '0',
        AUTH_SIGNUP_PROVIDERS: 'github',

        PIGGERCODE_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '0',
        PIGGERCODE_FEATURE_AUTH_OAUTH__KEYLESS_ENABLED: '0',
        PIGGERCODE_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',

        PIGGERCODE_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
        PIGGERCODE_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',

        PIGGERCODE_FEATURE_AUTH_RECOVERY__PROVIDER_RESET_ENABLED: '1',

        GITHUB_CLIENT_ID: 'gh_client',
        GITHUB_CLIENT_SECRET: 'gh_secret',
        GITHUB_REDIRECT_URL: `${serverBaseUrl}/v1/oauth/github/callback`,
        PIGGERCODE_WEBAPP_URL: uiReturnBaseUrl,

        GITHUB_OAUTH_AUTHORIZE_URL: `${oauth.baseUrl}/login/oauth/authorize`,
        GITHUB_OAUTH_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
        GITHUB_API_USER_URL: `${oauth.baseUrl}/user`,
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      port: uiPort,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    await oauth?.stop().catch(() => {});
  });

  test('signs up with keyed GitHub OAuth and requires restore on another browser', async ({ page, browser }) => {
    test.setTimeout(180_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!server) throw new Error('missing server');
    if (!oauth) throw new Error('missing oauth');

    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
    await waitForInitialAppUi({ page, timeoutMs: 120_000 });
    await clickWelcomeSignupProvider({ page, timeoutMs: 120_000 });

    await expect.poll(() => new URL(page.url()).pathname, { timeout: 120_000 }).toBe('/');
    await expect
      .poll(async () => await page.getByTestId('session-getting-started-kind-connect_machine').count(), { timeout: 120_000 })
      .toBeGreaterThan(0);

    const { secret } = await requireAppCredentials(page);
    if (!secret) throw new Error('the new account has no key');

    expect(countInRelayDatabase(server, "AccountIdentity where provider = 'github'")).toBe(1);
    expect(countInRelayDatabase(server, 'Account where publicKey is not null')).toBe(1);

    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    try {
      await gotoDomContentLoadedWithRetries(page2, uiBaseUrl);
      await waitForInitialAppUi({ page: page2, timeoutMs: 120_000 });
      await clickWelcomeSignupProvider({ page: page2, timeoutMs: 120_000 });

      await expect.poll(() => new URL(page2.url()).pathname, { timeout: 120_000 }).toBe('/restore');

      await page2.getByTestId('restore-open-manual').click();
      await page2.getByTestId('restore-manual-secret-input').fill(secret);
      await page2.getByTestId('restore-manual-submit').click();

      await expect(page2.getByTestId('restore-manual-secret-input')).toHaveCount(0, { timeout: 120_000 });
      await expect
        .poll(async () => await page2.getByTestId('main-header-start-new-session').count(), { timeout: 120_000 })
        .toBeGreaterThan(0);
    } finally {
      await ctx2.close();
    }

    const counts = oauth.getCounts();
    expect((counts.authorize ?? 0) > 0).toBe(true);
    expect((counts.token ?? 0) > 0).toBe(true);
    expect((counts.user ?? 0) > 0).toBe(true);
  });

  test('supports provider reset (lost access) via GitHub OAuth', async ({ browser }) => {
    test.setTimeout(180_000);
    if (!uiBaseUrl) throw new Error('missing ui base url');
    if (!server) throw new Error('missing server');

    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    try {
      await gotoDomContentLoadedWithRetries(p, uiBaseUrl);
      await waitForInitialAppUi({ page: p, timeoutMs: 120_000 });
      await clickWelcomeSignupProvider({ page: p, timeoutMs: 120_000 });
      await expect.poll(() => new URL(p.url()).pathname, { timeout: 120_000 }).toBe('/restore');

      if ((await p.getByTestId('restore-open-lost-access').count()) === 0) {
        await expect(p.getByTestId('restore-show-qr-instead')).toHaveCount(1, { timeout: 120_000 });
        await p.getByTestId('restore-show-qr-instead').click();
        await expect.poll(() => new URL(p.url()).pathname, { timeout: 120_000 }).toBe('/restore/show-qr');
      }

      await expect(p.getByTestId('restore-open-lost-access')).toHaveCount(1, { timeout: 120_000 });
      await p.getByTestId('restore-open-lost-access').click();

      await expect.poll(() => new URL(p.url()).pathname, { timeout: 120_000 }).toBe('/restore/lost-access');
      await expect(p.getByTestId('lost-access-provider-github')).toHaveCount(1, { timeout: 120_000 });
      await p.getByTestId('lost-access-provider-github').click();

      await expect(p.getByTestId('web-modal-confirm')).toHaveCount(1, { timeout: 120_000 });
      await p.getByTestId('web-modal-confirm').click({ timeout: 120_000 });

      await expect
        .poll(async () => await p.getByTestId('main-header-start-new-session').count(), { timeout: 120_000 })
        .toBeGreaterThan(0);
    } finally {
      await ctx.close();
    }

    expect(countInRelayDatabase(server, 'Account')).toBe(2);
  });
});
