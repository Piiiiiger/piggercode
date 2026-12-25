import { describe, expect, it, vi } from 'vitest';

import type { TerminalHostAdapter, TerminalHostHandle } from './_types';
import { evaluateTerminalHostLivenessForRecovery } from './livenessPolicy';
import { ZellijActionTimeoutError } from '../zellij/actions';

const handle: TerminalHostHandle = {
  kind: 'zellij',
  sessionName: 'session-a',
  paneId: 'terminal_1',
  attachMetadata: {
    attachStrategy: 'terminal_host',
    topology: 'shared',
    locality: 'same_machine',
    liveProbe: 'required',
  },
};

function buildAdapter(evaluateLiveness: TerminalHostAdapter['evaluateLiveness']): TerminalHostAdapter {
  return {
    kind: 'zellij',
    evaluateLiveness,
    dispose: vi.fn(),
  };
}

describe('evaluateTerminalHostLivenessForRecovery', () => {
  it('looks a second time, and leaves it open when the host does not answer then either', async () => {
    const adapter = buildAdapter(vi.fn(async () => {
      throw new ZellijActionTimeoutError('list-panes');
    }));

    await expect(evaluateTerminalHostLivenessForRecovery(adapter, handle)).resolves.toBe('inconclusive');
    expect(adapter.evaluateLiveness).toHaveBeenCalledTimes(2);

    const slow = buildAdapter(vi.fn<TerminalHostAdapter['evaluateLiveness']>().mockResolvedValueOnce('inconclusive').mockResolvedValue('alive'));
    await expect(evaluateTerminalHostLivenessForRecovery(slow, handle)).resolves.toBe('alive');
  });

  it('takes the first clear answer', async () => {
    const adapter = buildAdapter(vi.fn(async () => 'dead' as const));

    await expect(evaluateTerminalHostLivenessForRecovery(adapter, handle)).resolves.toBe('dead');
    expect(adapter.evaluateLiveness).toHaveBeenCalledTimes(1);
  });
});
