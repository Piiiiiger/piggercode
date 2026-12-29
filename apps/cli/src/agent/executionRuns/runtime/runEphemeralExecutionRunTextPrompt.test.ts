import { afterEach, describe, expect, it, vi } from 'vitest';

import { buildAcpConfigOptionOverridesV1 } from '@piggercode/protocol';

import type { AgentBackend, AgentMessageHandler, SessionId } from '@/agent/core/AgentBackend';
import type { EphemeralExecutionRunTextPromptBackendFactory } from './runEphemeralExecutionRunTextPrompt';

const mockedConfiguration = vi.hoisted(() => ({
  executionRunsBoundedTimeoutMs: null as number | null,
}));

vi.mock('@/configuration', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/configuration')>();
  const configuration = new Proxy(original.configuration, {
    get(target, property, receiver) {
      if (property === 'executionRunsBoundedTimeoutMs') {
        return mockedConfiguration.executionRunsBoundedTimeoutMs;
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return {
    ...original,
    configuration,
  };
});

describe('runEphemeralExecutionRunTextPrompt', () => {
  afterEach(() => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = null;
    vi.resetModules();
  });

  it('runs a single-turn ephemeral execution run and returns collected model output', async () => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = 9_999;
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    let observedIntent: string | null = null;
    let observedRetention: string | null = null;
    let observedBackendTarget: unknown = null;
    const waitTimeouts: Array<number | null | undefined> = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(_sessionId: string, _prompt: string): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(timeoutMs?: number | null): Promise<void> {
        waitTimeouts.push(timeoutMs);
      },
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      modelId: 'default',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Return OK',
      createBackend: ((opts) => {
        observedIntent = opts.start.intent;
        observedRetention = opts.start.retentionPolicy;
        observedBackendTarget = opts.backendTarget ?? null;
        return backend;
      }) satisfies EphemeralExecutionRunTextPromptBackendFactory,
      timeoutMs: 1234,
    });

    expect(out).toBe('OK');
    expect(observedIntent).toBe('replay_summary');
    expect(observedRetention).toBe('ephemeral');
    expect(observedBackendTarget).toEqual({ kind: 'builtInAgent', agentId: 'claude' });
    expect(waitTimeouts).toEqual([1234]);
  });

  it('applies session configuration before sending the prompt', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    const events: string[] = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        events.push('start');
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(_sessionId: string, _prompt: string): Promise<void> {
        events.push('send');
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(): Promise<void> {},
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'codex',
      permissionMode: 'no_tools',
      intent: 'replay_summary',
      prompt: 'Return OK',
      createBackend: (() => backend) satisfies EphemeralExecutionRunTextPromptBackendFactory,
      configureSession: async (sessionId) => {
        events.push(`configure:${sessionId}`);
      },
    });

    expect(out).toBe('OK');
    expect(events).toEqual(['start', 'configure:vendor-sess-1', 'send']);
  });

  it('falls back to the configured execution-run timeout when timeoutMs is omitted', async () => {
    mockedConfiguration.executionRunsBoundedTimeoutMs = 4_321;
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    const waitTimeouts: Array<number | null | undefined> = [];

    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void {
        handlers.add(handler);
      },
      async waitForResponseComplete(timeoutMs?: number | null): Promise<void> {
        waitTimeouts.push(timeoutMs);
      },
      async dispose(): Promise<void> {},
    };

    const out = await runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      permissionMode: 'no_tools',
      intent: 'memory_hints',
      prompt: 'Return OK',
      createBackend: (() => backend) satisfies EphemeralExecutionRunTextPromptBackendFactory,
    });

    expect(out).toBe('OK');
    expect(waitTimeouts).toEqual([4_321]);
  });

  it('sends nothing to an AI that was stopped while it was starting', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const events: string[] = [];
    let finishStart!: () => void;
    const starting = new Promise<void>((resolve) => { finishStart = resolve; });
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> {
        await starting;
        events.push('started');
        return { sessionId: 'vendor-sess-1' };
      },
      async sendPrompt(): Promise<void> { events.push('prompt'); },
      async cancel(): Promise<void> {},
      onMessage(): void {},
      async dispose(): Promise<void> { events.push('closed'); },
    };
    const stop = new AbortController();
    const run = runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'codex',
      permissionMode: 'read-only',
      intent: 'project_map',
      prompt: 'Return OK',
      createBackend: () => backend,
      signal: stop.signal,
    });
    stop.abort();
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });

    finishStart();
    await vi.waitFor(() => expect(events).toContain('started'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(events).toEqual(['closed', 'started']);
  });

  it('hands on the configuration and the account of the run, and ends the turn, the AI and the account when it is stopped', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');
    let capturedOverrides: unknown = null;
    let capturedCsEnv: unknown = null;
    let cancelCalledWith: string | null = null;
    let disposedCount = 0;
    let csCleanupCount = 0;

    const abortController = new AbortController();
    const overrides = buildAcpConfigOptionOverridesV1({
      updatedAt: 10,
      overrides: { reasoning_effort: { updatedAt: 10, value: 'high' } },
    });

    const promise = runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp/project',
      sessionId: 'sess-stopped',
      backendId: 'codex',
      modelId: 'gpt-6.2-sol',
      sessionConfigOptionOverrides: overrides,
      connectedServicesEnv: { CODEX_HOME: '/tmp/cs-codex-home' },
      connectedServicesCleanup: async () => {
        csCleanupCount += 1;
      },
      permissionMode: 'read-only',
      intent: 'audit',
      prompt: 'Inspect target.ts',
      signal: abortController.signal,
      createBackend: (opts): AgentBackend => {
        capturedOverrides = opts.sessionConfigOptionOverrides;
        capturedCsEnv = opts.connectedServicesEnv;
        return {
          onMessage: (_handler: AgentMessageHandler) => undefined,
          startSession: async () => ({ sessionId: 'vendor-sess-stopped' }),
          sendPrompt: async () => {
            setTimeout(() => abortController.abort(), 15);
          },
          waitForResponseComplete: async () =>
            new Promise<void>(() => {
              // hangs until aborted
            }),
          cancel: async (sessionId: string) => {
            cancelCalledWith = sessionId;
          },
          dispose: async () => {
            disposedCount += 1;
            await opts.connectedServicesCleanup?.();
          },
        };
      },
    });

    await expect(promise).rejects.toThrow(/abort/i);
    expect(capturedOverrides).toEqual(overrides);
    expect(capturedCsEnv).toEqual({ CODEX_HOME: '/tmp/cs-codex-home' });
    expect(cancelCalledWith).toBe('vendor-sess-stopped');
    expect(disposedCount).toBe(1);
    expect(csCleanupCount).toBe(1);
  });

  it('lets the caller follow what the AI does', async () => {
    const { runEphemeralExecutionRunTextPrompt } = await import('./runEphemeralExecutionRunTextPrompt');

    const handlers = new Set<AgentMessageHandler>();
    const backend: AgentBackend = {
      async startSession(): Promise<{ sessionId: SessionId }> { return { sessionId: 'vendor-sess-1' }; },
      async sendPrompt(): Promise<void> {
        for (const handler of handlers) {
          handler({ type: 'tool-call', toolName: 'Read', args: { file_path: '/tmp/a.ts' }, callId: 'call-1' });
          handler({ type: 'model-output', fullText: 'OK' });
        }
      },
      async cancel(): Promise<void> {},
      onMessage(handler: AgentMessageHandler): void { handlers.add(handler); },
      async dispose(): Promise<void> {},
    };
    const seen: string[] = [];
    await expect(runEphemeralExecutionRunTextPrompt({
      cwd: '/tmp',
      sessionId: 'sess-123',
      backendId: 'claude',
      permissionMode: 'read-only',
      intent: 'project_map',
      prompt: 'Return OK',
      createBackend: () => backend,
      onMessage: (message) => { seen.push(message.type); },
    })).resolves.toBe('OK');
    expect(seen).toEqual(['tool-call', 'model-output']);
  });
});
