import { beforeEach, describe, expect, it, vi } from 'vitest';

import { accountSettingsParse, projectSessionMetadataForWire } from '@piggercode/protocol';

import type { Credentials, Settings } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

import { handleResumeCommand } from './resume';

describe('piggercode resume', () => {
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code ?? 0})`);
  }) as any);

  beforeEach(() => {
    exitSpy.mockClear();
  });

  it('prints usage for --help without requiring authentication', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const readCredentialsFn = vi.fn(async () => null);

    try {
      await handleResumeCommand(['--help'], {
        readCredentialsFn,
        fetchSessionByIdFn: async () => null,
      });

      expect(readCredentialsFn).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();

      const output = logSpy.mock.calls.flat().join('\n');
      expect(output).toContain('piggercode resume');
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('joins a session that is running', async () => {
    const credentials: Credentials = {
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const terminal = {
      mode: 'herdr' as const,
      requested: 'herdr' as const,
      herdr: { sessionName: 'main', socketPath: '/tmp/herdr.sock', terminalId: 'term-1' },
    };
    const rawSession = createSessionRecordFixture({
      id: 'sid_active_1',
      active: true,
      encryptionMode: 'plain',
      metadata: JSON.stringify(projectSessionMetadataForWire({
        flavor: 'claude',
        machineId: 'machine-local',
        path: '/tmp/project',
        terminal,
      })),
    });
    const runHerdrAttachFn = vi.fn(async () => 0);

    await handleResumeCommand(['sid_active_1'], {
      readCredentialsFn: async () => credentials,
      fetchSessionByIdFn: async () => rawSession,
      readAccountSettingsFn: async () => accountSettingsParse({}),
      attachDeps: {
        readSettingsFn: async (): Promise<Settings> => ({ machineId: 'machine-local' } as Settings),
        // With no local descriptor, this actual attach path must normalize the
        // additive wire selectors rather than obtain the host from local state.
        readTerminalAttachmentInfoFn: async () => null,
        runHerdrAttachFn,
      },
    });

    expect(runHerdrAttachFn).toHaveBeenCalledWith({ terminal });
  });

  it('reports a running session that cannot be joined, and does not open it a second time', async () => {
    const credentials: Credentials = {
      token: 'token-1',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const terminal = {
      mode: 'herdr' as const,
      requested: 'herdr' as const,
      herdr: { sessionName: 'main', socketPath: '/tmp/herdr.sock', terminalId: 'stale-term' },
    };
    const rawSession = createSessionRecordFixture({
      id: 'sid_active_stale',
      active: true,
      encryptionMode: 'plain',
      metadata: JSON.stringify({
        flavor: 'claude',
        claudeSessionId: 'vendor-resumable-id',
        machineId: 'machine-local',
        path: '/tmp/project',
        terminal,
      }),
    });

    await expect(handleResumeCommand(['sid_active_stale'], {
      readCredentialsFn: async () => credentials,
      fetchSessionByIdFn: async () => rawSession,
      readAccountSettingsFn: async () => accountSettingsParse({}),
      attachDeps: {
        readSettingsFn: async (): Promise<Settings> => ({ machineId: 'machine-local' } as Settings),
        readTerminalAttachmentInfoFn: async () => ({
          version: 1,
          sessionId: 'sid_active_stale',
          terminal,
          updatedAt: Date.now(),
        }),
        runHerdrAttachFn: async () => { throw new Error('Herdr terminal is no longer available'); },
      },
    })).rejects.toThrow('Herdr terminal is no longer available');
  });

  it('treats interactive cancellation as a cancel (not as "no resumable sessions")', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const credentials: Credentials = {
        token: 'token-1',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(11) },
      };

      const fetchSessionByIdFn = vi.fn(async () => {
        throw new Error('fetchSessionByIdFn should not be called');
      });

      await handleResumeCommand([], {
        readCredentialsFn: async () => credentials,
        readAccountSettingsFn: async () => accountSettingsParse({ schemaVersion: 6, codexBackendMode: 'acp' }),
        fetchSessionByIdFn,
        canUseInkSelectorFn: () => true,
        selectContinuableSessionIdFn: async () => ({ type: 'cancelled' }),
      });

      expect(fetchSessionByIdFn).not.toHaveBeenCalled();

      const output = logSpy.mock.calls.flat().join('\n');
      expect(output).toContain('cancel');
      expect(output).not.toContain('No sessions available to continue from here.');
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('prints a no-sessions message when there are none in interactive mode', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const credentials: Credentials = {
        token: 'token-1',
        encryption: { type: 'legacy', secret: new Uint8Array(32).fill(11) },
      };

      const fetchSessionByIdFn = vi.fn(async () => {
        throw new Error('fetchSessionByIdFn should not be called');
      });

      await handleResumeCommand([], {
        readCredentialsFn: async () => credentials,
        readAccountSettingsFn: async () => accountSettingsParse({ schemaVersion: 6, codexBackendMode: 'acp' }),
        fetchSessionByIdFn,
        canUseInkSelectorFn: () => true,
        selectContinuableSessionIdFn: async () => ({ type: 'none' }),
      });

      expect(fetchSessionByIdFn).not.toHaveBeenCalled();

      const output = logSpy.mock.calls.flat().join('\n');
      expect(output).toContain('No sessions available to continue from here.');
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
