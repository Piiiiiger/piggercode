/**
 * The new-session page in guided mode, in a real browser: it opens at its first step whatever the window's size, and the
 * folder chip opens the shared selection list with its input and the button for the folder tree. Completion, going up a folder, committing a path once, Windows and UNC paths are
 * covered in the app by `PathSelectionList.test.tsx`, `browseInputBehavior.test.ts`, `browseSegments.test.ts` and
 * `useSelectionListAutocomplete.test.ts`.
 */

import { test, expect, type Page } from '@playwright/test';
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

test.describe('ui e2e: /new in guided mode', () => {
    test.describe.configure({ mode: 'serial' });

    const suiteDir = run.testDir('new-session-path-picker-suite');
    const cliHomeDir = resolve(join(suiteDir, 'cli-home'));

    let server: StartedServer | null = null;
    let ui: StartedUiWeb | null = null;
    let daemon: StartedDaemon | null = null;
    let page: Page;

    test.beforeAll(async ({ browser }) => {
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

        page = await browser.newPage();
        daemon = await authenticateAndStartDaemon({
            page,
            testDir: suiteDir,
            cliHomeDir,
            serverUrl: server.baseUrl,
            uiBaseUrl: ui.baseUrl,
            initialUiGotoTimeoutMs: 420_000,
            initialUiReadyTimeoutMs: 420_000,
            terminalConnectUrlTimeoutMs: 90_000,
            daemonStartupTimeoutMs: 180_000,
            extraEnv: {
                ...process.env,
            },
        });
        await enableEnhancedSessionWizard({ page, baseUrl: ui.baseUrl });
    });

    test.afterAll(async () => {
        try { await daemon?.stop?.(); } catch { /* best-effort */ }
        try { await ui?.stop?.(); } catch { /* best-effort */ }
        try { await server?.stop?.(); } catch { /* best-effort */ }
    });

    test('the path popover renders the new PathSelectionList surface with the open-tree-browser button', async () => {
        test.setTimeout(180_000);
        await gotoDomContentLoadedWithRetries(page, `${ui!.baseUrl}/new`, 60_000);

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

    for (const [device, viewport] of [
        ['a phone', { width: 390, height: 844 }],
        ['a computer', { width: 1280, height: 900 }],
    ] as const) {
        test(`the page opens at its first step on ${device}`, async () => {
            test.setTimeout(180_000);
            await page.setViewportSize(viewport);
            await gotoDomContentLoadedWithRetries(page, `${ui!.baseUrl}/new`, 60_000);

            // The folder list is a step further down. It must not pull the page to itself when it appears: two frames
            // after that nothing moves by itself any more.
            await expect(page.getByTestId('path-selection-list:header:input')).toBeAttached({ timeout: 60_000 });
            await page.evaluate(() => new Promise((settled) => requestAnimationFrame(() => requestAnimationFrame(settled))));
            await expect(page.getByTestId('new-session-agent:claude')).toBeInViewport();
        });
    }
});
