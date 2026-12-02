import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getAgentModelConfig } from '@piggercode/agents';
import { hasNonNullReasoningEffortOverride } from '@piggercode/protocol';
import { createAcpBackend } from '@/agent/acp/createAcpBackend';
import { AgyReasoningEffortOverrideError } from '@/agent/auditDiscussion/auditModelRouting';
import type { AgentBackend, SessionId, StartSessionResult } from '@/agent/core/AgentBackend';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import { DefaultTransport, type StderrContext, type StderrResult } from '@/agent/transport';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';

export { resolveIsolation } from './agyExecutionRunIsolation';

function isAgyQuotaExhaustedText(text: string): boolean {
  return /RESOURCE_EXHAUSTED|Individual quota reached|quota exceeded|usage[_\s-]?limit/iu.test(text);
}

function normalizeAgyError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  if (isAgyQuotaExhaustedText(message) && !/usage_limit/iu.test(message)) {
    const wrapped = new Error(`usage_limit: ${message}`);
    wrapped.cause = error;
    return wrapped;
  }
  return error instanceof Error ? error : new Error(message);
}

class AgyAcpTransport extends DefaultTransport {
  constructor() {
    super('agy');
  }

  override handleStderr(text: string, context: StderrContext): StderrResult {
    const trimmed = text.trim();
    if (trimmed && isAgyQuotaExhaustedText(trimmed)) {
      return {
        message: {
          type: 'status',
          status: 'error',
          detail: `usage_limit: ${trimmed.slice(0, 400)}`,
        },
      };
    }
    return super.handleStderr(text, context);
  }
}

function assertAgyReadOnlyPermissionMode(permissionMode: string): void {
  const normalized = String(permissionMode ?? '').trim().toLowerCase();
  if (normalized !== 'read-only' && normalized !== 'read_only' && normalized !== 'plan') {
    throw new Error(
      `Antigravity (agy) execution runs only support read-only permission mode (received "${permissionMode}")`,
    );
  }
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  assertAgyReadOnlyPermissionMode(opts.permissionMode);

  if (hasNonNullReasoningEffortOverride(opts.sessionConfigOptionOverrides)) {
    throw new AgyReasoningEffortOverrideError();
  }

  const lookupEnv = {
    ...process.env,
    ...(opts.isolation?.env ?? {}),
  };
  const launch = requireProviderCliLaunchSpec('agy', { processEnv: lookupEnv });

  let fallbackTempCwd: string | null = null;
  const isolatedCwd =
    opts.isolation?.settingsPath && opts.isolation.settingsPath.trim().length > 0
      ? opts.isolation.settingsPath
      : (() => {
          fallbackTempCwd = mkdtempSync(join(tmpdir(), 'pc-agy-er-cwd-'));
          return fallbackTempCwd;
        })();

  const acpBackend = createAcpBackend({
    agentName: 'agy',
    cwd: isolatedCwd,
    command: launch.command,
    args: [
      ...launch.args,
      'acp',
      '--stdio',
      '--sandbox',
      '--process-per-session',
      `--add-dir=${opts.cwd}`,
    ],
    env: opts.isolation?.env
      ? Object.fromEntries(
          Object.entries(opts.isolation.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
        )
      : undefined,
    permissionHandler: opts.permissionHandler,
    transportHandler: new AgyAcpTransport(),
  });

  // Switch ACP session into read-only `plan` mode immediately after `session/new`
  const rawStartSession = acpBackend.startSession.bind(acpBackend);
  acpBackend.startSession = async (initialPrompt?: string): Promise<StartSessionResult> => {
    try {
      const started = await rawStartSession(initialPrompt);
      const modeState = (acpBackend as unknown as { getSessionModeState?: () => { availableModes?: Array<{ id: string }> } | null })
        .getSessionModeState?.();
      const supportsPlan = !modeState?.availableModes || modeState.availableModes.some((m) => m.id === 'plan');
      if (supportsPlan) {
        await acpBackend.setSessionMode(started.sessionId, 'plan').catch(() => undefined);
      }
      return started;
    } catch (err) {
      throw normalizeAgyError(err);
    }
  };

  const rawSendPrompt = acpBackend.sendPrompt.bind(acpBackend);
  acpBackend.sendPrompt = async (sessionId: SessionId, prompt: string): Promise<void> => {
    try {
      await rawSendPrompt(sessionId, prompt);
    } catch (err) {
      throw normalizeAgyError(err);
    }
  };

  if (typeof acpBackend.waitForResponseComplete === 'function') {
    const rawWait = acpBackend.waitForResponseComplete.bind(acpBackend);
    acpBackend.waitForResponseComplete = async (timeoutMs?: number | null): Promise<void> => {
      try {
        await rawWait(timeoutMs);
      } catch (err) {
        throw normalizeAgyError(err);
      }
    };
  }

  const rawDispose = acpBackend.dispose.bind(acpBackend);
  acpBackend.dispose = async (): Promise<void> => {
    try {
      await rawDispose();
    } finally {
      if (fallbackTempCwd) {
        await rm(fallbackTempCwd, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  };

  const normalizedModelId = typeof opts.modelId === 'string' ? opts.modelId.trim() : '';
  const effectiveModelId =
    normalizedModelId && normalizedModelId !== getAgentModelConfig('agy').defaultMode
      ? normalizedModelId
      : undefined;
  const configured: AgentBackend = withExecutionRunBackendModelOptions(acpBackend, {
    ...(effectiveModelId ? { modelId: effectiveModelId } : {}),
  });

  return configured;
};
