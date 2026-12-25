import type { TerminalHostAdapter, TerminalHostHandle, TerminalHostLiveness } from './_types';

async function evaluateOnce(
  adapter: TerminalHostAdapter,
  handle: TerminalHostHandle,
): Promise<TerminalHostLiveness> {
  try {
    return await adapter.evaluateLiveness(handle);
  } catch {
    return 'inconclusive';
  }
}

/** Looks a second time before it leaves open whether the host lives. */
export async function evaluateTerminalHostLivenessForRecovery(
  adapter: TerminalHostAdapter,
  handle: TerminalHostHandle,
): Promise<TerminalHostLiveness> {
  const first = await evaluateOnce(adapter, handle);
  return first === 'inconclusive' ? await evaluateOnce(adapter, handle) : first;
}
