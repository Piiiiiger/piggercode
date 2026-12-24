import { randomUUID } from 'node:crypto';

import type { AcpConfigOptionOverridesV1, BackendTargetRefV1 } from '@piggercode/protocol';
import type { AgentBackend, AgentMessageHandler } from '@/agent/core/AgentBackend';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import { configuration } from '@/configuration';

export type EphemeralExecutionRunTextPromptBackendFactory = (opts: Readonly<{
  cwd: string;
  runId: string;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  modelId?: string;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  connectedServicesEnv?: Readonly<Record<string, string>> | null;
  connectedServicesCleanup?: (() => Promise<void>) | null;
  permissionMode: string;
  start: Readonly<{ sessionId: string; intent: string; retentionPolicy: 'ephemeral' }>;
}>) => AgentBackend;

function createAbortError(): Error {
  const err = new Error('Execution run aborted');
  err.name = 'AbortError';
  return err;
}

function createDefaultBackendFactory(): EphemeralExecutionRunTextPromptBackendFactory {
  return (opts) =>
    createExecutionRunBackend({
      cwd: opts.cwd,
      runId: opts.runId,
      backendId: opts.backendId,
      ...(opts.backendTarget ? { backendTarget: opts.backendTarget } : {}),
      modelId: opts.modelId,
      ...(opts.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides }
        : {}),
      ...(opts.accountSettings !== undefined ? { accountSettings: opts.accountSettings } : {}),
      ...(opts.connectedServicesEnv ? { connectedServicesEnv: opts.connectedServicesEnv } : {}),
      ...(opts.connectedServicesCleanup
        ? { connectedServicesCleanup: opts.connectedServicesCleanup }
        : {}),
      permissionMode: opts.permissionMode,
      start: opts.start,
    });
}

export async function runEphemeralExecutionRunTextPrompt(params: Readonly<{
  cwd: string;
  sessionId: string;
  backendId: string;
  backendTarget?: BackendTargetRefV1;
  modelId?: string;
  sessionConfigOptionOverrides?: AcpConfigOptionOverridesV1;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  connectedServicesEnv?: Readonly<Record<string, string>> | null;
  connectedServicesCleanup?: (() => Promise<void>) | null;
  permissionMode: string;
  intent: string;
  prompt: string;
  createBackend?: EphemeralExecutionRunTextPromptBackendFactory;
  configureSession?: (sessionId: string) => Promise<void>;
  timeoutMs?: number | null;
  signal?: AbortSignal;
  /** Everything the AI reports while it works. */
  onMessage?: AgentMessageHandler;
}>): Promise<string> {
  const intent = String(params.intent ?? '').trim() || 'execution_run';
  const runId = `${intent}_${randomUUID()}`;
  const createBackend = params.createBackend ?? createDefaultBackendFactory();

  const backend = createBackend({
    cwd: params.cwd,
    runId,
    backendId: params.backendId,
    ...(params.backendTarget ? { backendTarget: params.backendTarget } : {}),
    modelId: params.modelId,
    ...(params.sessionConfigOptionOverrides
      ? { sessionConfigOptionOverrides: params.sessionConfigOptionOverrides }
      : {}),
    ...(params.accountSettings !== undefined ? { accountSettings: params.accountSettings } : {}),
    ...(params.connectedServicesEnv ? { connectedServicesEnv: params.connectedServicesEnv } : {}),
    ...(params.connectedServicesCleanup
      ? { connectedServicesCleanup: params.connectedServicesCleanup }
      : {}),
    permissionMode: params.permissionMode,
    start: {
      sessionId: params.sessionId,
      intent,
      retentionPolicy: 'ephemeral',
    },
  });

  let buffer = '';
  let sawFullText = false;
  let activeBackendSessionId: string | null = null;

  const handler: AgentMessageHandler = (msg) => {
    if (msg.type !== 'model-output') return;
    if (typeof msg.fullText === 'string') {
      buffer = msg.fullText;
      sawFullText = true;
      return;
    }
    if (typeof msg.textDelta === 'string' && !sawFullText) {
      buffer += msg.textDelta;
    }
  };

  backend.onMessage(handler);
  if (params.onMessage) backend.onMessage(params.onMessage);

  const abortCleanupRef: { current: (() => void) | null } = { current: null };

  try {
    if (params.signal?.aborted) {
      throw createAbortError();
    }

    const abortPromise = params.signal
      ? new Promise<never>((_resolve, reject) => {
          const onAbort = () => {
            if (activeBackendSessionId && backend.cancel) {
              void Promise.resolve(backend.cancel(activeBackendSessionId)).catch(() => undefined);
            }
            reject(createAbortError());
          };
          if (params.signal!.aborted) {
            onAbort();
            return;
          }
          params.signal!.addEventListener('abort', onAbort, { once: true });
          abortCleanupRef.current = () => params.signal?.removeEventListener('abort', onAbort);
        })
      : null;

    // A run that was stopped while the AI was starting is over: nothing more is asked of it.
    const throwIfStopped = (): void => {
      if (params.signal?.aborted) throw createAbortError();
    };

    const executeWork = async (): Promise<string> => {
      const started = await backend.startSession();
      throwIfStopped();
      activeBackendSessionId = started.sessionId;
      if (params.configureSession) {
        await params.configureSession(started.sessionId);
        throwIfStopped();
      }
      await backend.sendPrompt(started.sessionId, params.prompt);

      const timeoutMs =
        typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs >= 1
          ? Math.floor(params.timeoutMs)
          : typeof configuration.executionRunsBoundedTimeoutMs === 'number'
            && Number.isFinite(configuration.executionRunsBoundedTimeoutMs)
            && configuration.executionRunsBoundedTimeoutMs >= 1
            ? Math.floor(configuration.executionRunsBoundedTimeoutMs)
            : null;

      if (backend.waitForResponseComplete) {
        if (typeof timeoutMs === 'number') {
          await backend.waitForResponseComplete(timeoutMs);
        } else {
          await backend.waitForResponseComplete();
        }
      }

      return buffer.trim();
    };

    return abortPromise ? await Promise.race([executeWork(), abortPromise]) : await executeWork();
  } finally {
    abortCleanupRef.current?.();
    try {
      await backend.dispose();
    } catch {
      // best-effort
    }
  }
}
