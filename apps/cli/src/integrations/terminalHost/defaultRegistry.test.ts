import { describe, expect, it, vi } from 'vitest';

vi.mock('@/configuration', () => ({
  configuration: {
    happyHomeDir: '/home/happier',
    claudeUnifiedTerminalHostActionTimeoutMs: 15_000,
  },
}));
vi.mock('@/integrations/tmux', () => ({
  createTmuxTerminalHostAdapter: () => ({ kind: 'tmux' }),
}));
vi.mock('@/integrations/zellij/adapter', () => ({
  createZellijTerminalHostAdapter: () => ({ kind: 'zellij' }),
}));
vi.mock('@/integrations/zellij/runtimeBinary', () => ({
  resolveZellijRuntimeBinary: async () => '/tools/zellij',
}));
vi.mock('@/integrations/herdr/runtimeBinary', () => ({
  resolveHerdrRuntimeBinary: async () => '/tools/herdr',
}));
vi.mock('@/integrations/herdr/adapter', () => ({
  createHerdrTerminalHostAdapter: () => ({ kind: 'herdr' }),
}));
vi.mock('./registry', () => ({
  createTerminalHostRegistry: (adapters: unknown) => adapters,
}));

import { createDefaultTerminalHostRegistry, resolveDefaultTerminalHostStartupTimeoutMs } from './defaultRegistry';

describe('createDefaultTerminalHostRegistry', () => {
  it('gives a host that must start first longer than a routine action', () => {
    expect(resolveDefaultTerminalHostStartupTimeoutMs()).toBe(60_000);
  });

  it('registers a supported Herdr alongside existing terminal hosts', async () => {
    await expect(createDefaultTerminalHostRegistry()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'tmux' }),
      expect.objectContaining({ kind: 'zellij' }),
      expect.objectContaining({ kind: 'herdr' }),
    ]));
  });
});
