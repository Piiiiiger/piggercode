import { test, expect, type Locator, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import {
    gotoDomContentLoadedWithPathFallback,
    normalizeLoopbackBaseUrl,
} from '../../src/testkit/uiE2e/pageNavigation';
import { appendBrowserDiagnostics, collectBrowserDiagnostics } from '../../src/testkit/uiE2e/browserDiagnostics';
import { visibleNewSessionComposer } from '../../src/testkit/uiE2e/createSessionFromNewSessionComposer';
import { waitForDaemonMachineIdFromCliSettings } from '../../src/testkit/uiE2e/daemonMachineId';

const require = createRequire(import.meta.url);
const textareaCaretScriptPath = require.resolve('textarea-caret');
const run = createRunDirs({ runLabel: 'ui-e2e' });

type RectSnapshot = Readonly<{
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}>;

type CaretSnapshot = Readonly<{
  input: RectSnapshot;
  caret: RectSnapshot;
}>;

async function readCaretSnapshot(textarea: Locator): Promise<CaretSnapshot> {
  return await textarea.evaluate((node) => {
    const element = node as HTMLTextAreaElement;
    const browserWindow = window as Window & {
      getCaretCoordinates?: (
        element: HTMLTextAreaElement,
        position: number,
      ) => Readonly<{ left: number; top: number; height: number }>;
    };
    if (!browserWindow.getCaretCoordinates) {
      throw new Error('textarea-caret script was not installed in the page');
    }

    const inputRect = element.getBoundingClientRect();
    const position = element.selectionStart ?? element.value.length;
    const caret = browserWindow.getCaretCoordinates(element, position);
    const caretLeft = inputRect.left + caret.left - element.scrollLeft;
    const caretTop = inputRect.top + caret.top - element.scrollTop;

    return {
      input: {
        left: inputRect.left,
        top: inputRect.top,
        right: inputRect.right,
        bottom: inputRect.bottom,
        width: inputRect.width,
        height: inputRect.height,
      },
      caret: {
        left: caretLeft,
        top: caretTop,
        right: caretLeft,
        bottom: caretTop + caret.height,
        width: 0,
        height: caret.height,
      },
    };
  });
}

async function visibleBoundingBox(locator: Locator, label: string): Promise<Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>> {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`Expected ${label} to have a visible bounding box`);
  }
  return box;
}

async function expectSlashMenuAnchoredToTextareaCaret(params: Readonly<{
  page: Page;
  textarea: Locator;
}>): Promise<void> {
  await params.page.addScriptTag({ path: textareaCaretScriptPath });

  const menuSurface = params.page.getByTestId('agent-input-command-menu:surface');
  await expect(menuSurface).toHaveCount(1, { timeout: 60_000 });
  await expect(menuSurface).toBeVisible({ timeout: 60_000 });

  const caret = await readCaretSnapshot(params.textarea);
  const menuBox = await visibleBoundingBox(menuSurface, 'agent input command menu');
  const menuBottomToCaret = Math.abs((menuBox.y + menuBox.height) - caret.caret.top);
  const menuBottomToInputTop = Math.abs((menuBox.y + menuBox.height) - caret.input.top);
  const menuLeftToCaret = Math.abs(menuBox.x - caret.caret.left);

  expect(caret.caret.top - caret.input.top).toBeGreaterThan(24);
  expect(menuBottomToCaret).toBeLessThanOrEqual(36);
  expect(menuBottomToCaret).toBeLessThan(menuBottomToInputTop);
  expect(menuLeftToCaret).toBeLessThanOrEqual(56);
}

async function selectAutocompleteSuggestion(params: Readonly<{
  page: Page;
  textarea: Locator;
  query: string;
  optionTestId: string;
  expectedValue: RegExp;
}>): Promise<void> {
  await params.textarea.fill(params.query);
  const option = params.page.getByTestId(params.optionTestId);
  await expect(option).toHaveCount(1, { timeout: 120_000 });
  await params.page.keyboard.press('Enter');
  await expect(params.textarea).toHaveValue(params.expectedValue, { timeout: 60_000 });
  await expect(params.page.getByTestId('agent-input-command-menu:surface')).toHaveCount(0, { timeout: 60_000 });
}

test.describe('UI e2e: AgentInput slash command menu', () => {
  const suiteDir = run.testDir('agent-input-slash-menu-suite');
  const cliHomeDir = resolve(join(suiteDir, 'cli-home'));
  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;
  let uiBaseUrl: string | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    await mkdir(cliHomeDir, { recursive: true });

    server = await startServerLight({
      testDir: suiteDir,
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_BUILD_FEATURES_DENY: 'sharing.contentKeys',
        PIGGERCODE_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        PIGGERCODE_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
        PIGGERCODE_E2E_PROVIDER_SKIP_SERVER_GENERATE: '1',
        PIGGERCODE_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
      },
    });

    ui = await startUiWeb({
      testDir: suiteDir,
      env: {
        EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
        EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-agent-input-slash-menu`,
        EXPO_PUBLIC_DEBUG: '1',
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

  test('anchors the command menu to the caret of the first message and inserts commands and files', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    if (!server || !uiBaseUrl) throw new Error('missing server/ui fixtures');

    const browserDiagnostics = collectBrowserDiagnostics({ page });
    const testDir = resolve(join(suiteDir, 't1-agent-input-slash-menu'));
    await mkdir(testDir, { recursive: true });

    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      const repoDir = resolve(join(testDir, 'repo'));
      await initGitRepo({ repoDir });
      await writeFile(resolve(join(repoDir, 'README.md')), '# AgentInput e2e\n', 'utf8');
      execGit(repoDir, ['add', 'README.md']);
      execGit(repoDir, ['commit', '-m', 'chore: seed agent input fixture']);

      daemon = await authenticateAndStartDaemon({
        page,
        testDir,
        cliHomeDir,
        serverUrl: server.baseUrl,
        uiBaseUrl,
        extraEnv: {
          PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
          // The daemon may read the folder of the repository.
          PIGGERCODE_MACHINE_RPC_WORKING_DIRECTORY: testDir,
        },
      });

      const machineId = await waitForDaemonMachineIdFromCliSettings({ cliHomeDir });
      const query = new URLSearchParams({ machineId, directory: repoDir, happier_hmr: '0' });
      await gotoDomContentLoadedWithPathFallback(page, `${uiBaseUrl}/new?${query}`, '/new', 180_000);
      const textarea = visibleNewSessionComposer(page);
      await expect(textarea).toBeEnabled({ timeout: 120_000 });
      await textarea.fill('first line with enough text\nsecond line before slash ');
      await textarea.focus();
      await page.keyboard.type('/');
      await expectSlashMenuAnchoredToTextareaCaret({ page, textarea });

      await selectAutocompleteSuggestion({
        page,
        textarea,
        query: '/go',
        optionTestId: 'agent-input-command-menu:list:command-menu-root:option:cmd-goal',
        expectedValue: /^\/goal\s*$/,
      });

      await selectAutocompleteSuggestion({
        page,
        textarea,
        query: '@REA',
        optionTestId: 'agent-input-command-menu:list:command-menu-root:option:file-README.md',
        expectedValue: /^@README\.md\s*$/,
      });
    } catch (error) {
      throw appendBrowserDiagnostics(error, browserDiagnostics());
    }
  });
});
