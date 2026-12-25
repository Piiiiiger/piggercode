import type { TerminalHostAdapter, TerminalHostHandle } from '@/integrations/terminalHost/_types';

import { createHerdrClient, type HerdrClient } from './client';

export function createHerdrTerminalHostAdapter(params: Readonly<{
  binary: string;
  actionTimeoutMs: number;
  startupTimeoutMs: number;
}>): TerminalHostAdapter {
  const clientFor = (handle: TerminalHostHandle): HerdrClient => createHerdrClient({
    binary: params.binary,
    sessionName: handle.sessionName,
    ...(handle.socketPath ? { socketPath: handle.socketPath } : {}),
    actionTimeoutMs: params.actionTimeoutMs,
    startupTimeoutMs: params.startupTimeoutMs,
  });

  /** The pane that holds the terminal now: a pane id changes when the user moves the terminal. */
  async function resolvePane(client: HerdrClient, handle: TerminalHostHandle): Promise<Readonly<{ paneId: string }> | null> {
    if (!handle.terminalId?.trim()) return null;
    return await client.findPane(handle.terminalId);
  }

  return {
    kind: 'herdr',
    async evaluateLiveness(handle) {
      try {
        return await resolvePane(clientFor(handle), handle) ? 'alive' : 'dead';
      } catch {
        return 'inconclusive';
      }
    },
    async dispose(handle) {
      const client = clientFor(handle);
      const pane = await resolvePane(client, handle);
      if (!pane) return;
      await client.closePane(pane.paneId);
    },
  };
}
