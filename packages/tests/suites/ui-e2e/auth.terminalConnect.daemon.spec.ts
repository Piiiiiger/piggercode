import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { readSignedInAccount, storeClaudeSubscription } from '../../src/testkit/connectedAccounts';
import type { StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { approveTerminalConnect } from '../../src/testkit/uiE2e/approveTerminalConnect';
import { startSignedInDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { startCliAuthLoginForTerminalConnect } from '../../src/testkit/uiE2e/cliTerminalConnect';
import { createSessionFromNewSessionComposer } from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { waitForDaemonMachineIdFromCliSettings } from '../../src/testkit/uiE2e/daemonMachineId';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { sessionListRow } from '../../src/testkit/uiE2e/sessionListRow';
import { sessionTerminal } from '../../src/testkit/uiE2e/sessionTerminal';

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.describe('ui e2e: from the link of the command line to a session in the browser', () => {
  const testDir = run.testDir('auth-terminal-connect');
  const cliHomeDir = join(testDir, 'cli-home');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });
    ui = await startUiWeb({
      testDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
      },
    });
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('a new account gets its computer, starts a session on the page and works in its terminal', { tag: '@smoke' }, async ({ page }) => {
    test.setTimeout(480_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    const serverUrl = server.baseUrl;
    const uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    const claudeLog = join(testDir, 'fake-claude.jsonl');
    const diagnostics = collectBrowserDiagnostics({ page });

    try {
      await page.setViewportSize({ width: 1440, height: 900 });

      await test.step('the link leads through the sign-up to the approval', async () => {
        const login = await startCliAuthLoginForTerminalConnect({
          testDir,
          cliHomeDir,
          serverUrl,
          webappUrl: uiBaseUrl,
          env: {
            ...process.env,
            CI: '1',
            PIGGERCODE_DISABLE_CAFFEINATE: '1',
            PIGGERCODE_VARIANT: 'dev',
            PIGGERCODE_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
          },
        });
        try {
          await gotoDomContentLoadedWithRetries(page, login.connectUrl);
          await expect(page.getByTestId('welcome-terminal-connect-intent')).toBeVisible({ timeout: 60_000 });
          await page.getByTestId('welcome-primary-start').click();
          await expect(page.getByTestId('terminal-connect-approve')).toBeVisible({ timeout: 120_000 });
          await approveTerminalConnect({ page });
          await login.waitForSuccess();
        } finally {
          await login.stop().catch(() => {});
        }
      });

      await test.step('the page notices the computer', async () => {
        await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
        await expect(page.getByTestId('session-getting-started-kind-connect_machine')).toHaveCount(1, { timeout: 120_000 });
        daemon = await startSignedInDaemon({
          testDir,
          cliHomeDir,
          serverUrl,
          uiBaseUrl,
          extraEnv: { PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(), PIGGERCODE_E2E_FAKE_CLAUDE_LOG: claudeLog },
        });
        await expect(page.getByTestId('session-getting-started-kind-create_session')).toHaveCount(1, { timeout: 120_000 });
      });

      await storeClaudeSubscription({
        ...await readSignedInAccount({ serverBaseUrl: serverUrl, cliHomeDir }),
        machineId: await waitForDaemonMachineIdFromCliSettings({ cliHomeDir }),
      });
      const firstMessage = `first message ${run.runId}`;
      const sessionId = await test.step('a session starts with the first message', async () => {
        const id = await createSessionFromNewSessionComposer({ page, uiBaseUrl, prompt: firstMessage });
        await waitForFakeClaudeInvocation(claudeLog, (invocation) => invocation.mode === 'local' && invocation.argv.includes(firstMessage));
        return id;
      });

      const typed = `typed in the browser ${run.runId}`;
      await test.step('what is typed reaches the agent and is seen', async () => {
        await sessionTerminal(page).click();
        await page.keyboard.type(typed);
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await readFakeClaudeLogEvents(claudeLog))
          .filter((event) => event.type === 'local_stdin_turn_completed')
          .map((event) => event.userTextPreview), { timeout: 60_000 }).toEqual([typed]);
        await expect(sessionTerminal(page)).toHaveAttribute('data-happier-terminal-text', new RegExp(typed));
      });

      await test.step('the session is reopened from the list', async () => {
        await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
        await sessionListRow(page, sessionId).click({ timeout: 120_000 });
        await expect(page).toHaveURL(new RegExp(`/session/${sessionId}(?:[/?#]|$)`));
        await expect(sessionTerminal(page)).toHaveAttribute('data-happier-terminal-text', new RegExp(typed), { timeout: 60_000 });
      });
    } catch (error) {
      throw appendBrowserDiagnostics(error, diagnostics());
    }
  });
});
