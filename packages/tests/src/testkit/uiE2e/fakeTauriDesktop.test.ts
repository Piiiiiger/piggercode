import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';

import {
  createFakeTauriDesktopState,
  installFakeTauriDesktopBridge,
  readFakeTauriDesktopState,
} from './fakeTauriDesktop';

type BrowserScript = (state: ReturnType<typeof createFakeTauriDesktopState>) => void;

function createBridgeHarness() {
  const browserWindow: Record<string, unknown> = {};
  const previousWindow = (globalThis as Record<string, unknown>).window;
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  const page = {
    addInitScript: async (script: BrowserScript, state: ReturnType<typeof createFakeTauriDesktopState>) => {
      (globalThis as Record<string, unknown>).window = browserWindow;
      const isolatedScript = new Function('state', `return (${script.toString()})(state);`) as BrowserScript;
      isolatedScript(state);
    },
    evaluate: async <Result, Arg>(
      callback: (arg: Arg) => Result | Promise<Result>,
      arg?: Arg,
    ): Promise<Result> => {
      (globalThis as Record<string, unknown>).window = browserWindow;
      return await callback(arg as Arg);
    },
    url: () => 'about:blank',
  };

  return {
    page: page as unknown as Page,
    restore: () => {
      if (hadWindow) {
        (globalThis as Record<string, unknown>).window = previousWindow;
      } else {
        delete (globalThis as Record<string, unknown>).window;
      }
    },
  };
}

describe('fakeTauriDesktop', () => {
  it('emits desktop window state events from installed bridge commands', async () => {
    const harness = createBridgeHarness();
    try {
      await installFakeTauriDesktopBridge(harness.page, {
        state: {
          platform: 'windows',
          strategy: 'custom-controls',
        },
      });

      const observed: unknown[] = [];
      await harness.page.evaluate(async () => {
        const win = window as Window & {
          __TAURI_INTERNALS__?: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
            transformCallback?: (callback: (event: unknown) => void) => number;
          };
        };
        const handler = win.__TAURI_INTERNALS__?.transformCallback?.((event) => {
          (window as Window & { __OBSERVED_EVENTS__?: unknown[] }).__OBSERVED_EVENTS__ = [
            ...((window as Window & { __OBSERVED_EVENTS__?: unknown[] }).__OBSERVED_EVENTS__ ?? []),
            event,
          ];
        });
        await win.__TAURI_INTERNALS__?.invoke('plugin:event|listen', {
          event: 'desktopWindow://state',
          handler,
        });
        await win.__TAURI_INTERNALS__?.invoke('desktop_toggle_window_maximize');
      });

      observed.push(...await harness.page.evaluate(() => {
        return (window as Window & { __OBSERVED_EVENTS__?: unknown[] }).__OBSERVED_EVENTS__ ?? [];
      }));

      expect(observed).toEqual([
        expect.objectContaining({
          event: 'desktopWindow://state',
          payload: { isMaximized: true },
        }),
      ]);
      await expect(readFakeTauriDesktopState(harness.page)).resolves.toMatchObject({
        isMaximized: true,
      });
    } finally {
      harness.restore();
    }
  });
});
