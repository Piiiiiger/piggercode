import { describe, expect, it } from 'vitest';

import { resolveClaudeProviderTaskAdmission } from './claudeProviderTaskClassification';

describe('Claude provider task admission', () => {
  it('counts every typed task it does not know rather than dropping it', () => {
    for (const taskType of ['local_bash', 'local_workflow', 'shell', 'monitor', 'monitor_mcp', 'container_bash', 'future_thing']) {
      expect(resolveClaudeProviderTaskAdmission(taskType)).toBe('admit');
    }
  });

  it('counts an agent only with evidence that it runs in the background', () => {
    for (const taskType of ['agent', 'local_agent', 'remote_agent', 'subagent', ' SUBAGENT ']) {
      expect(resolveClaudeProviderTaskAdmission(taskType)).toBe('known-only');
    }
    expect(resolveClaudeProviderTaskAdmission('local_agent', true)).toBe('admit');
  });

  it('does not count bookkeeping or a task without a type', () => {
    for (const taskType of ['plan', 'dream', null, undefined, '', '   ']) {
      expect(resolveClaudeProviderTaskAdmission(taskType)).toBe('known-only');
    }
  });
});
