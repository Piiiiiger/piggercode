/**
 * The path picker in a real browser: the folder chip opens the shared selection list with its input, the button for the
 * folder tree and the keyboard hints. Completion, going up a folder, committing a path once, Windows and UNC paths are
 * covered in the app by `PathSelectionList.test.tsx`, `browseInputBehavior.test.ts`, `browseSegments.test.ts` and
 * `useSelectionListAutocomplete.test.ts`.
 */

import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { enableEnhancedSessionWizard } from '../../src/testkit/uiE2e/enableEnhancedSessionWizard';

const run = createRunDirs({ runLabel: 'ui-e2e' });

test.describe('ui e2e: /new path picker', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('new-session-path-picker-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let uiBaseUrl: string | null = null;
    let daemon: StartedDaemon | null = null;

    test.beforeAll(async () => {
        test.setTimeout(540_000);
        await mkdir(cliHomeDir, { recursive: true });

        server = await startServerLight({ testDir: suiteDir });
        ui = await startUiWeb({
            testDir: suiteDir,
            env: {
                ...process.env,
                EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl,
            },
        });
        uiBaseUrl = ui.baseUrl;
    });

    test.afterAll(async () => {
        try { await daemon?.stop?.(); } catch { /* best-effort */ }
        try { await ui?.stop?.(); } catch { /* best-effort */ }
        try { await server?.stop?.(); } catch { /* best-effort */ }
    });

    test('the path popover renders the new PathSelectionList surface with the open-tree-browser button', async ({ page }) => {
        if (!server || !ui || !uiBaseUrl) {
            throw new Error('test infra failed to start');
        }
        test.setTimeout(180_000);

        daemon = await authenticateAndStartDaemon({
            page,
            testDir: suiteDir,
            cliHomeDir,
            serverUrl: server.baseUrl,
            uiBaseUrl,
            initialUiGotoTimeoutMs: 420_000,
            initialUiReadyTimeoutMs: 420_000,
            terminalConnectUrlTimeoutMs: 90_000,
            daemonStartupTimeoutMs: 180_000,
            extraEnv: {
                ...process.env,
            },
        });

        await enableEnhancedSessionWizard({ page, baseUrl: uiBaseUrl });
        await gotoDomContentLoadedWithRetries(page, `${uiBaseUrl}/new`, 60_000);

        // Open the agent-input path chip → popover.
        await page.getByTestId('agent-input-path-chip').click();
        const activePopover = page.getByTestId('agent-input-content-popover');
        await expect(activePopover).toHaveCount(1, { timeout: 30_000 });

        // The new PathSelectionList surface mounts under the path-selection-list root testID.
        await expect(activePopover.getByTestId('path-selection-list')).toBeVisible({ timeout: 30_000 });
        // The input prefix/value field is part of the SelectionList header.
        await expect(activePopover.getByTestId('path-selection-list:header:input')).toBeVisible();
        // The open-tree-browser escape hatch lives inside the input suffix slot (NOT the footer).
        await expect(activePopover.getByTestId('path-selection-list:open-tree-browser')).toBeVisible();
        // The legacy PathSelector testIDs are gone.
        await expect(page.getByTestId('path-selector-input')).toHaveCount(0);
    });
});
