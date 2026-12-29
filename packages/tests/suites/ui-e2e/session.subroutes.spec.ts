import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { ensureAccountReadyForConnect } from '../../src/testkit/uiE2e/ensureAccountReadyForConnect';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { sessionTerminal } from '../../src/testkit/uiE2e/sessionTerminal';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const SESSION_ROOT_UNAVAILABLE_TEST_ID = 'session-root-unavailable';
const SESSION_INVALID_LINK_TEST_ID = 'session-invalid-link';

declare global {
  interface Window {
    __happierSessionRouteUnavailableMonitor?: {
      seenUnavailableTestIds: string[];
    };
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sessionRouteUrlPattern(params: { sessionId: string; suffix?: string }): RegExp {
  return new RegExp(`/session/${escapeRegExp(params.sessionId)}${escapeRegExp(params.suffix ?? '')}(?:\\?.*)?$`);
}

async function installSessionUnavailableFlashMonitor(page: Page): Promise<void> {
  await page.addInitScript((testIds: string[]) => {
    const state = { seenUnavailableTestIds: [] as string[] };
    window.__happierSessionRouteUnavailableMonitor = state;

    const recordVisibleUnavailable = () => {
      for (const testId of testIds) {
        if (document.querySelector(`[data-testid="${testId}"]`)) {
          state.seenUnavailableTestIds.push(testId);
        }
      }
    };

    const start = () => {
      recordVisibleUnavailable();
      new MutationObserver(recordVisibleUnavailable).observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-testid'],
      });
    };

    if (document.documentElement) {
      start();
    } else {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    }
  }, [SESSION_ROOT_UNAVAILABLE_TEST_ID, SESSION_INVALID_LINK_TEST_ID]);
}

async function expectNoSessionUnavailableFlash(page: Page): Promise<void> {
  const seenUnavailableTestIds = await page.evaluate(() => {
    return window.__happierSessionRouteUnavailableMonitor?.seenUnavailableTestIds ?? [];
  });
  expect(seenUnavailableTestIds).toEqual([]);
}

test.describe('ui e2e: session subroutes', () => {
  test.describe.configure({ mode: 'serial' });

  const suiteDir = run.testDir('session-subroutes-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let uiBaseUrl: string | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });
    await writeFile(resolve(join(cliHomeDir, 'AGENTS.md')), '# UI e2e fixture\n', 'utf8');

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
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}`,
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

  test('opens the info and files pages of a session without a redirect', { tag: "@smoke" }, async ({ page }) => {
    test.setTimeout(180_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    await page.setViewportSize({ width: 1440, height: 900 });
    const testDir = resolve(join(suiteDir, 't1-subroutes'));
    await mkdir(testDir, { recursive: true });
    const signedIn = await authenticateAndStartDaemon({
      page,
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      uiBaseUrl,
      extraEnv: { PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath() },
    });
    daemon = signedIn;
    const sessionId = await spawnSessionFromDaemon({ daemon: signedIn, directory: testDir });
    const sessionUrl = `${uiBaseUrl}/session/${sessionId}`;

    await installSessionUnavailableFlashMonitor(page);
    await page.goto(sessionUrl, { waitUntil: 'domcontentloaded' });
    await expect(sessionTerminal(page)).toBeVisible({ timeout: 120_000 });
    await expectNoSessionUnavailableFlash(page);

    // From the session's own menu.
    await page.getByTestId('session-header-action-menu-trigger').click();
    await page.getByTestId('dropdown-option-header_sessionInfo').click();
    await expect(page).toHaveURL(sessionRouteUrlPattern({ sessionId, suffix: '/info' }), { timeout: 60_000 });
    await expect(page.getByTestId('session-info-screen')).toHaveCount(1, { timeout: 60_000 });

    // By their addresses.
    await page.goto(`${sessionUrl}/info`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('debug-router-pathname')).toHaveText(`/session/${sessionId}/info`, { timeout: 60_000 });
    await expect(page.getByTestId('session-info-screen')).toHaveCount(1, { timeout: 60_000 });

    await page.goto(`${sessionUrl}/files`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(sessionRouteUrlPattern({ sessionId, suffix: '/files' }), { timeout: 60_000 });
    await expect(page.getByTestId('session-files-screen')).toHaveCount(1, { timeout: 60_000 });
  });

  test('renders stable unavailable selectors for missing session routes', async ({ page }) => {
    test.setTimeout(180_000);
    if (!uiBaseUrl) throw new Error('missing ui fixture');

    await page.setViewportSize({ width: 1440, height: 900 });
    await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
    await ensureAccountReadyForConnect({ page, timeoutMs: 120_000 });

    const missingSessionId = `missing-session-${run.runId}`;

    await page.goto(`${uiBaseUrl}/session/${missingSessionId}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(SESSION_ROOT_UNAVAILABLE_TEST_ID)).toHaveCount(1, { timeout: 120_000 });

    await page.goto(`${uiBaseUrl}/session/${missingSessionId}/terminal`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId(SESSION_INVALID_LINK_TEST_ID)).toHaveCount(1, { timeout: 120_000 });
  });
});
