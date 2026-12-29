import { test, expect, type Page } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readSignedInAccount, storeClaudeSubscription } from '../../src/testkit/connectedAccounts';
import type { StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { waitForDaemonMachineIdFromCliSettings } from '../../src/testkit/uiE2e/daemonMachineId';
import { gotoDomContentLoadedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { sessionTerminal } from '../../src/testkit/uiE2e/sessionTerminal';

const run = createRunDirs({ runLabel: 'ui-e2e' });

const CLAUDE_CONVERSATION = '4d0f5f0e-3c1e-4f43-9a52-0f6f0c1b2a3d';
const CODEX_CONVERSATION = '019a0000-0000-7000-8000-000000000001';

function jsonl(...entries: readonly unknown[]): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
}

async function openConversationBrowser(page: Page, uiBaseUrl: string, agent: 'claude' | 'codex'): Promise<void> {
  await gotoDomContentLoadedWithRetries(page, uiBaseUrl);
  const entry = page.getByTestId('session-list-browse-provider-sessions').first();
  const agentMenu = page.getByTestId('session-list-agent-picker').first();
  await expect(agentMenu).toBeVisible({ timeout: 120_000 });
  // Beside an empty list the entry is a button; above sessions it is the last item of the agent menu.
  if (!(await entry.isVisible())) await agentMenu.click();
  await entry.click({ timeout: 60_000 });
  await expect(page.getByTestId('direct-sessions-browse-modal')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('direct-session-provider-picker-trigger').click({ timeout: 60_000 });
  await page.getByTestId(`dropdown-option-${agent}`).click({ timeout: 60_000 });
}

test.describe('ui e2e: conversations the computer already has', () => {
  test.describe.configure({ mode: 'serial' });

  const testDir = run.testDir('session-direct-browse-open');
  const cliHomeDir = join(testDir, 'cli-home');
  const projectDir = join(testDir, 'project');
  const claudeConfigDir = join(testDir, 'claude-config');
  const codexHomeDir = join(testDir, 'codex-home');
  const claudeLog = join(testDir, 'fake-claude.jsonl');

  let server: StartedServer | null = null;
  let ui: StartedUiWeb | null = null;
  let daemon: StartedDaemon | null = null;

  test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(process.env));
    const claudeProject = join(claudeConfigDir, 'projects', 'project');
    const codexDay = join(codexHomeDir, 'sessions', '2026', '03', '06');
    await Promise.all([cliHomeDir, projectDir, claudeProject, codexDay].map((dir) => mkdir(dir, { recursive: true })));
    await writeFile(join(claudeProject, `${CLAUDE_CONVERSATION}.jsonl`), jsonl(
      { type: 'user', uuid: 'u1', cwd: projectDir, sessionId: CLAUDE_CONVERSATION, message: { role: 'user', content: 'asked Claude in a terminal' } },
      { type: 'assistant', uuid: 'a1', cwd: projectDir, sessionId: CLAUDE_CONVERSATION, message: { model: 'claude-test', role: 'assistant', content: [{ type: 'text', text: 'answered in a terminal' }] } },
    ));
    await writeFile(join(codexDay, `rollout-2026-03-06T00-00-00-${CODEX_CONVERSATION}.jsonl`), jsonl(
      { type: 'session_meta', payload: { id: CODEX_CONVERSATION, timestamp: '2026-03-06T00:00:00.000Z', cwd: projectDir } },
      { type: 'response_item', timestamp: '2026-03-06T00:00:01.000Z', payload: { type: 'message', role: 'user', content: [{ type: 'text', text: 'asked Codex in a terminal' }] } },
      { type: 'response_item', timestamp: '2026-03-06T00:00:02.000Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'answered by Codex' }] } },
    ));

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

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test.afterAll(async () => {
    test.setTimeout(120_000);
    await daemon?.stop().catch(() => {});
    await ui?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  test('a Claude conversation joins the list and goes on in its terminal; a Codex one is found by its words', async ({ page }) => {
    test.setTimeout(480_000);
    if (!server || !ui) throw new Error('missing server/ui fixtures');
    const uiBaseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
    daemon = await authenticateAndStartDaemon({
      page,
      testDir,
      cliHomeDir,
      serverUrl: server.baseUrl,
      uiBaseUrl,
      extraEnv: {
        PIGGERCODE_CLAUDE_CONFIG_DIR: claudeConfigDir,
        CODEX_HOME: codexHomeDir,
        PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
        PIGGERCODE_E2E_FAKE_CLAUDE_LOG: claudeLog,
      },
    });
    await storeClaudeSubscription({
      ...await readSignedInAccount({ serverBaseUrl: server.baseUrl, cliHomeDir }),
      machineId: await waitForDaemonMachineIdFromCliSettings({ cliHomeDir }),
    });

    await test.step('Claude', async () => {
      await openConversationBrowser(page, uiBaseUrl, 'claude');
      const found = page.getByTestId(`direct-session-candidate:${CLAUDE_CONVERSATION}`);
      await expect(found).toContainText('asked Claude in a terminal', { timeout: 120_000 });
      await found.click();
      await expect(page).toHaveURL(/\/session\/[^/?]+/, { timeout: 60_000 });

      await page.getByTestId('session-native-terminal-reopen').click({ timeout: 60_000 });
      await expect(sessionTerminal(page)).toBeVisible({ timeout: 120_000 });
      await waitForFakeClaudeInvocation(claudeLog, (invocation) => invocation.mode === 'local'
        && invocation.argv.join(' ').includes(`--resume ${CLAUDE_CONVERSATION}`));
    });

    await test.step('Codex', async () => {
      await openConversationBrowser(page, uiBaseUrl, 'codex');
      await page.getByTestId('direct-session-candidates-search-input').fill('asked Codex');
      const found = page.getByTestId(`direct-session-candidate:${CODEX_CONVERSATION}`);
      await expect(found).toContainText('asked Codex in a terminal', { timeout: 120_000 });
      await found.click();
      await expect(page.getByTestId('session-native-terminal-reopen')).toBeVisible({ timeout: 60_000 });
    });
  });
});
