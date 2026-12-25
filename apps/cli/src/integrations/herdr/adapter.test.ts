import { describe, expect, it } from 'vitest';

import type { TerminalHostHandle } from '@/integrations/terminalHost/_types';

import { createHerdrTerminalHostAdapter } from './adapter';
import { withHerdrApi } from './herdrApi.testkit';

const adapter = createHerdrTerminalHostAdapter({ binary: 'herdr', actionTimeoutMs: 100, startupTimeoutMs: 100 });

const hostOn = (socketPath: string): TerminalHostHandle => ({
  kind: 'herdr',
  sessionName: 'work',
  socketPath,
  terminalId: 'terminal_1',
  // The user moved the terminal since: only its terminal id still names it.
  paneId: 'old-pane',
  attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared' },
});

describe('createHerdrTerminalHostAdapter', () => {
  it('finds a moved terminal, and takes one the server no longer has for dead', async () => {
    await withHerdrApi(async (api) => {
      api.panes.add('managed');
      await expect(adapter.evaluateLiveness(hostOn(api.socketPath))).resolves.toBe('alive');
      api.panes.delete('managed');
      await expect(adapter.evaluateLiveness(hostOn(api.socketPath))).resolves.toBe('dead');
    });
  });

  it('says nothing about a terminal whose server does not answer', async () => {
    await withHerdrApi(async (api) => {
      await expect(adapter.evaluateLiveness(hostOn(`${api.socketPath}.absent`))).resolves.toBe('inconclusive');
      api.faults.set('pane.list', 'timeout');
      await expect(adapter.evaluateLiveness(hostOn(api.socketPath))).resolves.toBe('inconclusive');
    });
  });

  it('closes the pane that holds the terminal now, and nothing when it is gone', async () => {
    await withHerdrApi(async (api) => {
      api.panes.add('managed').add('user-pane');

      await adapter.dispose(hostOn(api.socketPath));
      await adapter.dispose(hostOn(api.socketPath));

      expect([...api.panes]).toEqual(['user-pane']);
      expect(api.requests.map((request) => request.method)).toEqual(['pane.list', 'pane.close', 'pane.list']);
    });
  });
});
