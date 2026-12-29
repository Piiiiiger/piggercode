import { test, expect, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { requireAppCredentials } from '../../src/testkit/uiE2e/appCredentials';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import {
  gotoDomContentLoadedWithPathFallback,
  normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';
import { createPlainSession } from '../../src/testkit/uiE2e/sessionFoldersDrag';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function createAccount(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
}>): Promise<void> {
  await gotoDomContentLoadedWithPathFallback(params.page, `${params.uiBaseUrl}/`, '/', 120_000);
  await ensureAccountReadyForConnect({ page: params.page, timeoutMs: 120_000 });
}

test.describe('ui e2e: server retention visibility', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('server-retention-visibility-suite');

  let server: StartedServer | null = null;
  let secondaryServer: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(suiteDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        PIGGERCODE_SERVER_RETENTION__ENABLED: '1',
        PIGGERCODE_SERVER_RETENTION__INTERVAL_MS: '200',
        PIGGERCODE_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
        PIGGERCODE_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
        PIGGERCODE_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: 'delete_older_than',
        PIGGERCODE_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: '45',
      },
    });

    secondaryServer = await startServerLight({
      testDir: resolve(join(suiteDir, 'secondary-server')),
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        PIGGERCODE_SERVER_RETENTION__ENABLED: '1',
        PIGGERCODE_SERVER_RETENTION__INTERVAL_MS: '200',
        PIGGERCODE_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
        PIGGERCODE_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '60',
        PIGGERCODE_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: 'delete_older_than',
        PIGGERCODE_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: '90',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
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
    await secondaryServer?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('shows retention in server settings for the active server', async ({ page }) => {
    test.setTimeout(180_000);
    if (!uiBaseUrl) throw new Error('missing ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccount({ page, uiBaseUrl });
    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await expect(page.getByTestId('server-retention-summary')).toContainText('30', { timeout: 120_000 });
    await expect(page.getByTestId('server-retention-row-accountChanges')).toContainText('45', { timeout: 60_000 });
  });

  test('shows session info retention for an active-server session', async ({ page }) => {
    test.setTimeout(180_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccount({ page, uiBaseUrl });
    const sessionId = await createPlainSession({
      baseUrl: server.baseUrl,
      token: (await requireAppCredentials(page)).token,
      title: 'kept for 30 days',
      rootPath: '/home/one/project',
      machineId: 'seeded-retention-machine',
      tagPrefix: 'retention-visibility',
    });

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/session/${sessionId}/info`, `/session/${sessionId}/info`, 120_000);
    await expect(page.getByTestId('session-info-screen')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId('session-retention-notice')).toContainText('30', { timeout: 60_000 });
  });

  test('shows retention metadata for a newly added relay in saved relays', async ({ page }) => {
    test.setTimeout(180_000);
    if (!secondaryServer || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    await createAccount({ page, uiBaseUrl });

    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    await page.getByTestId('server-settings-add-server-toggle').click();
    await page.getByTestId('server-settings-add-url-input').fill(secondaryServer.baseUrl);
    await page.getByTestId('server-settings-add-name-input').fill('Retention B');
    await page.getByTestId('server-settings-add-confirm').click();
    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });
    await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/server`, '/server', 120_000);
    const retentionBRow = page.locator('[data-testid^="saved-server-row-"]').filter({ hasText: 'Retention B' });
    await expect(retentionBRow).toHaveCount(1, { timeout: 120_000 });
    await expect(retentionBRow).toContainText('Signed out', { timeout: 120_000 });
    await expect(page.getByText('Deletes inactive sessions after 60 days.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('server-retention-summary')).toContainText('30', { timeout: 120_000 });
    await expect(page.getByTestId('server-retention-row-accountChanges')).toContainText('45', { timeout: 60_000 });
  });
});
