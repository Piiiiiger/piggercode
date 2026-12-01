import { describe, expect, it } from 'vitest';

import {
  TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD,
  TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD,
  TerminalAccountAssignmentV1Schema,
  TerminalAccountDecisionV1Schema,
  TerminalAccountSessionRequestV1Schema,
  TerminalAccountSwitchStateV1Schema,
} from './terminalAccountSwitch.js';

describe('terminalAccountSwitch protocol schemas', () => {
  it('validates auto, native, and profile assignments', () => {
    expect(TerminalAccountAssignmentV1Schema.parse({ v: 1, mode: 'auto', assignedAtMs: 0 })).toEqual({
      v: 1,
      mode: 'auto',
      assignedAtMs: 0,
    });
    expect(TerminalAccountAssignmentV1Schema.parse({ v: 1, mode: 'native', assignedAtMs: 10 })).toEqual({
      v: 1,
      mode: 'native',
      assignedAtMs: 10,
    });
    expect(
      TerminalAccountAssignmentV1Schema.parse({
        v: 1,
        mode: 'profile',
        serviceId: 'openai-codex',
        profileId: 'work',
        assignedAtMs: 20,
      }),
    ).toEqual({
      v: 1,
      mode: 'profile',
      serviceId: 'openai-codex',
      profileId: 'work',
      assignedAtMs: 20,
    });
  });

  it('validates banner states and daemon session requests/decisions', () => {
    expect(TERMINAL_ACCOUNT_ASSIGN_RPC_METHOD).toBe('terminal.accountSwitch.assign');
    expect(TERMINAL_ACCOUNT_SWITCH_CONFIRM_RPC_METHOD).toBe('terminal.accountSwitch.confirm');

    expect(
      TerminalAccountSwitchStateV1Schema.parse({
        v: 1,
        state: 'waiting',
        serviceId: 'claude-subscription',
        toAccountId: 'pro-2',
        reason: 'manual',
        waitingFor: 'limit_dialog',
        handledAssignedAtMs: 55,
        updatedAtMs: 100,
      }),
    ).toMatchObject({
      state: 'waiting',
      reason: 'manual',
      waitingFor: 'limit_dialog',
    });

    expect(
      TerminalAccountSwitchStateV1Schema.parse({
        v: 1,
        state: 'waiting',
        serviceId: 'openai-codex',
        fromAccountId: 'backup',
        toAccountId: 'primary',
        reason: 'priority',
        waitingFor: 'idle',
        updatedAtMs: 120,
      }),
    ).toMatchObject({
      state: 'waiting',
      reason: 'priority',
      waitingFor: 'idle',
    });

    expect(
      TerminalAccountDecisionV1Schema.parse({
        action: 'stop_removed',
        handledAssignedAtMs: 55,
      }),
    ).toEqual({
      action: 'stop_removed',
      handledAssignedAtMs: 55,
    });

    expect(
      TerminalAccountSessionRequestV1Schema.parse({
        kind: 'prepare_switch',
        sessionId: 'sess-1',
        runnerPid: 1234,
        agentId: 'codex',
        requestId: 'req-1',
        toSelection: { kind: 'native' },
        conversationId: null,
        transcriptExists: true,
        cwd: '/project',
      }),
    ).toMatchObject({
      kind: 'prepare_switch',
      toSelection: { kind: 'native' },
    });
  });
});
