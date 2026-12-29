import { test, expect, type Page } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { mutateUiE2eLocalSettings } from '../../src/testkit/uiE2e/localSettingsStorage';
import { createCodexFixturePet, useCodexFixturePetOnThisDevice } from '../../src/testkit/pets/codexFixturePet';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';

const run = createRunDirs({ runLabel: 'ui-e2e' });

async function expectPetState(page: Page, expected: RegExp): Promise<void> {
  await expect
    .poll(
      async () => {
        const companionState = page.getByTestId('pet-companion-state');
        if ((await companionState.count()) === 0) return null;
        return await companionState.getAttribute('data-pet-state');
      },
      { timeout: 120_000 },
    )
    .toMatch(expected);
}

test.describe('ui e2e: pets session state mapping', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('pets-session-state-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(900_000);
    await mkdir(cliHomeDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        ...process.env,
        EXPO_PUBLIC_DEBUG: '1',
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-pets-session-state-${run.runId}`,
        PIGGERCODE_E2E_UI_WEB_MODE: 'export',
      },
    });

    uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('shows the companion at work while a session works, and at rest before and after', async ({ page }) => {
    test.setTimeout(300_000);
    if (!server || !uiBaseUrl) throw new Error('missing fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });

    const testDir = resolve(join(suiteDir, 'session-state'));
    const codexHomeDir = resolve(join(testDir, 'codex-home'));
    // The stand-in for Claude works as long as this file exists.
    const workingFile = resolve(join(testDir, 'claude-is-working'));
    await mkdir(testDir, { recursive: true });
    await writeFile(workingFile, '', 'utf8');
    await createCodexFixturePet(codexHomeDir);

    const signedIn = await authenticateAndStartDaemon({
      page,
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      uiBaseUrl,
      extraEnv: {
        PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
        PIGGERCODE_E2E_FAKE_CLAUDE_WORKING_FILE: workingFile,
        CODEX_HOME: codexHomeDir,
      },
    });
    daemon = signedIn;

    await mutateUiE2eLocalSettings({
      page,
      settingsPatch: { petsEnabledOverride: 'enabled' },
    });
    // No built-in pet exists: the companion is one this device took from the daemon.
    await useCodexFixturePetOnThisDevice({ page, uiBaseUrl });

    await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/?happier_hmr=0`, 180_000);
    await expect(page.getByTestId('pet-companion-state')).toHaveCount(1, { timeout: 120_000 });
    await expect(page.getByTestId('pet-app-shell-companion-root')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('pet-app-shell-companion-sprite')).toHaveCount(1, { timeout: 120_000 });
    await expectPetState(page, /^idle$/);

    await spawnSessionFromDaemon({ daemon: signedIn, directory: testDir });
    await expectPetState(page, /^running$/);

    await rm(workingFile);
    await expectPetState(page, /^(idle|review)$/);
  });
});
