import { expect, type Locator, type Page } from '@playwright/test';

import { gotoDomContentLoadedWithPathFallback } from './pageNavigation';
import { sessionTerminal } from './sessionTerminal';

export function visibleNewSessionComposer(page: Page): Locator {
  return page.locator('textarea[data-testid="new-session-composer-input"]:visible').first();
}

/** Starts a session with a first message the way a person does, on the account's only machine, and returns its id once its terminal is on screen. */
export async function createSessionFromNewSessionComposer(params: Readonly<{
  page: Page;
  uiBaseUrl: string;
  prompt: string;
  /** Changes what the page offers before the message is sent. */
  choose?: (page: Page) => Promise<void>;
}>): Promise<string> {
  const { page } = params;
  await gotoDomContentLoadedWithPathFallback(page, `${params.uiBaseUrl}/new`, '/new');
  await expect(visibleNewSessionComposer(page)).toBeVisible({ timeout: 60_000 });
  await params.choose?.(page);
  await visibleNewSessionComposer(page).fill(params.prompt);
  const send = page.getByTestId('new-session-composer-send');
  await expect(send).toBeEnabled({ timeout: 60_000 });
  await send.click();

  await page.waitForURL((url) => url.pathname.startsWith('/session/'), { timeout: 180_000 });
  await expect(sessionTerminal(page)).toBeVisible({ timeout: 120_000 });
  const sessionId = new URL(page.url()).pathname.split('/')[2];
  if (!sessionId) throw new Error(`The page of the new session has no id: ${page.url()}`);
  return sessionId;
}
