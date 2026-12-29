import { afterEach, describe, expect, it, vi } from 'vitest';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { tryHandleApprovalRequestCreated } from './tryHandleApprovalRequestCreated';

const TTYS = [process.stdin, process.stdout] as const;
const previousTtys = TTYS.map((stream) => stream.isTTY);

afterEach(() => {
  vi.unstubAllEnvs();
  TTYS.forEach((stream, index) => { stream.isTTY = previousTtys[index]!; });
});

/** What a command prints whose action waits for approval, with a person at the terminal or not. */
async function printed(isPerson: boolean, actions: Record<string, unknown> = {}): Promise<string> {
  TTYS.forEach((stream) => { stream.isTTY = isPerson; });
  // An agent's shell has no terminal of its own.
  vi.stubEnv('PIGGERCODE_NONINTERACTIVE', isPerson ? '' : '1');
  vi.stubEnv('PIGGERCODE_ACTIONS_SETTINGS_V1', JSON.stringify({ v: 1, actions }));
  const output = captureConsoleText();
  try {
    await tryHandleApprovalRequestCreated({
      envelopeKind: 'session_stop', json: false, result: { kind: 'approval_request_created', artifactId: 'request-1' },
    });
    return output.text();
  } finally {
    output.restore();
  }
}

describe('tryHandleApprovalRequestCreated', () => {
  it('tells the person at the terminal how to decide', async () => {
    const text = await printed(true);
    expect(text).toContain('piggercode session approve request-1');
    expect(text).toContain('piggercode session reject request-1');
  });

  it('leaves the decision to the user when an agent runs the command', async () => {
    const text = await printed(false);
    expect(text).toContain('request-1');
    expect(text).not.toContain('session approve');
  });

  it('offers no command that is turned off', async () => {
    const text = await printed(true, { 'approval.request.decide': { disabledSurfaces: ['cli'] } });
    expect(text).toContain('request-1');
    expect(text).not.toContain('session approve');
    expect(text).toContain('Settings');
  });
});
