import { describe, expect, it } from 'vitest';

import {
  AGENTS_CORE,
  isAgentExecutionRunsSupported,
  isAgentTerminalOnly,
} from './index.js';

describe('AGENTS_CORE executionRuns capability (U1b)', () => {
  it('declares executionRuns supported across claude, codex, and agy while keeping agy terminalOnly', () => {
    expect(AGENTS_CORE.claude.executionRuns).toEqual({ supported: true });
    expect(AGENTS_CORE.codex.executionRuns).toEqual({ supported: true });
    expect(AGENTS_CORE.agy.executionRuns).toEqual({ supported: true });

    expect(isAgentExecutionRunsSupported('claude')).toBe(true);
    expect(isAgentExecutionRunsSupported('codex')).toBe(true);
    expect(isAgentExecutionRunsSupported('agy')).toBe(true);

    expect(isAgentTerminalOnly('agy')).toBe(true);
    expect(isAgentTerminalOnly('claude')).toBe(false);
    expect(isAgentTerminalOnly('codex')).toBe(false);
  });
});
