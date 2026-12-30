import { describe, expect, it, vi } from 'vitest';

import { handleMcpCommand } from './mcp';
import type { McpCommandDeps } from './mcp/deps';

describe('piggercode mcp --help', () => {
  it('prints usage for --help without requiring authentication', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const readCredentials = vi.fn(async () => null);

    try {
      await handleMcpCommand(['--help'], { readCredentials } satisfies Partial<McpCommandDeps>);

      expect(readCredentials).not.toHaveBeenCalled();
      const output = logSpy.mock.calls.flat().join('\n');
      expect(output).toContain('piggercode mcp serve');
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('says what there is when it is asked for the MCP servers it no longer manages', async () => {
    await expect(handleMcpCommand(['servers', 'list'])).rejects.toThrow('Usage: piggercode mcp serve');
  });
});
