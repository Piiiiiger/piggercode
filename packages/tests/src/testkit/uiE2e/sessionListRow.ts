import type { Locator, Page } from '@playwright/test';

/** Something in the session list itself: the groups above the list show some of the same sessions again. */
export function inSessionList(page: Page, testId: string): Locator {
  return page.locator(`[data-testid="${testId}"]:not([data-testid="session-list-overview"] *)`);
}

/** A session's row in the list. */
export function sessionListRow(page: Page, sessionId: string): Locator {
  return inSessionList(page, `session-list-item-${sessionId}`);
}
