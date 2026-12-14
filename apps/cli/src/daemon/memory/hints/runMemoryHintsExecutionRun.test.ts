import { describe, expect, it, vi } from 'vitest';

import type { AgentBackend, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import type { MemoryHintsExecutionRunBackendFactory } from './runMemoryHintsExecutionRun';

// The daemon is a separate process: it chooses and materializes the PiggerCode account a Codex or Claude run uses.
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlClient')>()),
  ...(await import('@/daemon/connectedServices/runsBridge/fakeDaemonRunAccounts.testkit')).fakeDaemonRunAccounts(),
}));
// No stored PiggerCode credentials: no account default to resolve, the daemon chooses.
vi.mock('@/persistence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/persistence')>()),
  readCredentials: async () => null,
}));

describe('runMemoryHintsExecutionRun', () => {
  it('runs a single-turn ephemeral memory_hints execution on a PiggerCode account, using the backend overlay', async () => {
    const { runMemoryHintsExecutionRun } = await import('./runMemoryHintsExecutionRun');

    const observed: Parameters<MemoryHintsExecutionRunBackendFactory>[0][] = [];
    const handlers = new Set<AgentMessageHandler>();

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(_sessionId: string, _prompt: string): Promise<void> {
        // Emit fullText immediately for determinism.
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: '{"ok":true}' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(): Promise<void> {},
      async dispose(): Promise<void> {},
    };

    const createBackend: MemoryHintsExecutionRunBackendFactory = (opts) => {
      observed.push(opts);
      return backend;
    };

    const raw = await runMemoryHintsExecutionRun({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      modelId: 'default',
      permissionMode: 'no_tools',
      prompt: 'Return JSON',
      createBackend,
    });

    expect(raw).toContain('{"ok":true}');
    expect(observed[0]?.start?.retentionPolicy).toBe('ephemeral');
    expect(observed[0]?.start?.intent).toBe('memory_hints');
    // The account the daemon chose, never the machine's own CLI login.
    expect(observed[0]?.connectedServicesEnv?.CLAUDE_CONFIG_DIR).toContain('fake-daemon-run-account-');
  });

  it('fails without starting a backend when no PiggerCode account can run it', async () => {
    const { runMemoryHintsExecutionRun } = await import('./runMemoryHintsExecutionRun');
    const controlClient = await import('@/daemon/controlClient');
    vi.spyOn(controlClient, 'requestDaemonTerminalAccountLaunch').mockResolvedValueOnce({
      ok: false,
      errorCode: 'no_usable_account',
      errorMessage: 'No PiggerCode subscription account can run this session right now.',
    });
    const createBackend = vi.fn<MemoryHintsExecutionRunBackendFactory>();

    await expect(runMemoryHintsExecutionRun({
      cwd: '/tmp',
      sessionId: 'sess-124',
      backendId: 'codex',
      permissionMode: 'no_tools',
      prompt: 'Return JSON',
      createBackend,
    })).rejects.toThrow('No PiggerCode subscription account can run this session right now.');
    expect(createBackend).not.toHaveBeenCalled();
  });
});
