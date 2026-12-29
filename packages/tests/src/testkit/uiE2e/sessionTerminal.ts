import type { Locator, Page } from '@playwright/test';

/** The terminal of the session on screen, which is what the page of a running session shows. */
export function sessionTerminal(page: Page): Locator {
  return page.getByTestId('session-native-terminal-xterm');
}
