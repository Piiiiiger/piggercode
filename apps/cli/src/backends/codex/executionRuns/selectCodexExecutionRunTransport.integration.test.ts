import { describe, expect, it } from 'vitest';

import { selectCodexExecutionRunTransport } from './selectCodexExecutionRunTransport';

describe('selectCodexExecutionRunTransport', () => {
  it('allows an explicit app-server execution-run transport opt-in', () => {
    expect(selectCodexExecutionRunTransport({
      hasInteractiveTty: false,
      preferredTransport: 'appServer',
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
    })).toBe('appServer');
  });

  it('prefers app-server for execution runs by default', () => {
    expect(selectCodexExecutionRunTransport({
      hasInteractiveTty: false,
      start: {
        intent: 'delegate',
        retentionPolicy: 'ephemeral',
      },
    })).toBe('appServer');
  });

  it('preserves explicit MCP overrides', () => {
    expect(selectCodexExecutionRunTransport({
      hasInteractiveTty: true,
      preferredTransport: 'mcp',
      start: {
        intent: 'delegate',
        retentionPolicy: 'resumable',
      },
    })).toBe('mcp');
  });
});
