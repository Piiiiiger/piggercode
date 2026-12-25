import { describe, expect, it } from 'vitest';

import { AGENT_IDS, isAgentExecutionRunsSupported, isAgentTaskRunsSupported } from './index.js';

describe('execution runs of the agents', () => {
  it('has all of them read for an audit, and gives a task only to those whose runs may do more than read', () => {
    expect(AGENT_IDS.filter(isAgentExecutionRunsSupported)).toEqual(['claude', 'codex', 'agy']);
    expect(AGENT_IDS.filter(isAgentTaskRunsSupported)).toEqual(['claude', 'codex']);
  });
});
