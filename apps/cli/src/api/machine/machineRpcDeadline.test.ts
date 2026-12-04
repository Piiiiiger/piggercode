import { describe, expect, it } from 'vitest';

import { withinMachineRpcDeadline } from './machineRpcDeadline';

describe('withinMachineRpcDeadline', () => {
  it('stops the requests at the deadline, and their failure then is the timeout', async () => {
    let requestSignal: AbortSignal | undefined;
    const call = withinMachineRpcDeadline(Date.now() + 30, (signal) => {
      requestSignal = signal;
      return new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
      });
    });

    await expect(call).rejects.toMatchObject({ code: 'MACHINE_RPC_TIMEOUT' });
    expect(requestSignal?.aborted).toBe(true);
  });

  it('takes a failure that comes after the deadline for the timeout, also before the deadline has stopped the requests', async () => {
    const deadlineAtMs = Date.now() + 30;
    const call = withinMachineRpcDeadline(deadlineAtMs, async () => {
      // The loop is busy past the deadline, so its timer has not run when the request fails.
      while (Date.now() <= deadlineAtMs + 10) {
        // busy
      }
      throw new Error('connection reset');
    });

    await expect(call).rejects.toMatchObject({ code: 'MACHINE_RPC_TIMEOUT' });
  });

  it('keeps the failure of a request that fails before the deadline', async () => {
    const call = withinMachineRpcDeadline(Date.now() + 5_000, async () => {
      throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
    });

    await expect(call).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
