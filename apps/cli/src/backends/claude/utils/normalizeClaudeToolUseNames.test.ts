import { describe, expect, it } from 'vitest';

import { normalizeClaudeToolNameToCanonicalToolNameV2 } from './normalizeClaudeToolUseNames';

describe('normalizeClaudeToolUseNames', () => {
  it('maps Claude Agent Teams tool names to canonical tool names', () => {
    expect(normalizeClaudeToolNameToCanonicalToolNameV2('TeamCreate')).toBe('AgentTeamCreate');
    expect(normalizeClaudeToolNameToCanonicalToolNameV2('TeamDelete')).toBe('AgentTeamDelete');
    expect(normalizeClaudeToolNameToCanonicalToolNameV2('SendMessage')).toBe('AgentTeamSendMessage');
    expect(normalizeClaudeToolNameToCanonicalToolNameV2('sendMessage')).toBe('AgentTeamSendMessage');
  });

  it('maps Claude teammate Agent tool uses to canonical Task', () => {
    expect(normalizeClaudeToolNameToCanonicalToolNameV2('Agent')).toBe('SubAgent');
  });
});
