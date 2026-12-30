import { describe, expect, it } from 'vitest';

import { executionRunStartToolInputSchema, normalizeExecutionRunStartToolInput } from './manualToolContracts';

describe('normalizeExecutionRunStartToolInput connected-services error contract (R4-3)', () => {
  it('rejects a malformed connected-services selection with invalid_parameters (canonical actionspec contract)', () => {
    const result = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: {
        intent: 'review',
        backendId: 'codex',
        connectedServices: 123,
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected rejection');
    // The canonical action path (actionExecutor) returns `invalid_parameters` for a malformed
    // connected-services selection; the legacy manual tool must not drift to `invalid_action_input`.
    expect(result.errorCode).toBe('invalid_parameters');
  });

  it('still rejects an unparseable run payload with invalid_action_input (unrelated codes unchanged)', () => {
    const result = normalizeExecutionRunStartToolInput({
      sessionId: 'sess-1',
      args: { intent: 'not-a-real-intent' },
    });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected rejection');
    expect(result.errorCode).toBe('invalid_action_input');
  });
});

describe('executionRunStartToolInputSchema', () => {
  it('offers what a run can be started for and on, not what an old one can be read as', () => {
    const start = { intent: 'delegate', backendId: 'codex' };
    const backendTarget = { kind: 'builtInAgent', agentId: 'codex' };
    const accepts = (args: unknown) => executionRunStartToolInputSchema.safeParse(args).success;

    expect(accepts(start)).toBe(true);
    expect(accepts({ ...start, intent: 'voice_agent' })).toBe(false);
    expect(accepts({ ...start, intent: 'memory_hints' })).toBe(false);
    expect(accepts({ ...start, resumeHandle: { kind: 'vendor_session.v1', backendTarget, vendorSessionId: 'v1' } })).toBe(true);
    expect(accepts({
      ...start,
      resumeHandle: { kind: 'voice_agent_sessions.v1', backendTarget, chatVendorSessionId: 'c1', commitVendorSessionId: 'c2' },
    })).toBe(false);
  });
});
