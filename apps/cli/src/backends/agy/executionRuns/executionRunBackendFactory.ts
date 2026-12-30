import { getAgentModelConfig } from '@piggercode/agents';
import { hasNonNullReasoningEffortOverride } from '@piggercode/protocol';
import type { AcpBackend } from '@/agent/acp/AcpBackend';
import { createAcpBackend } from '@/agent/acp/createAcpBackend';
import { AgyReasoningEffortOverrideError } from '@/agent/auditDiscussion/auditModelRouting';
import type { SessionId } from '@/agent/core/AgentBackend';
import { reconcileModelOutput } from '@/agent/core/reconcileModelOutput';
import { isNoToolsExecutionRun, permissionModeForExecutionRunPolicy } from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import { DefaultTransport, type StderrContext, type StderrResult } from '@/agent/transport';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';

import { isAgyLimitNotice } from '../nativeTerminal/agyScreen';
import { prepareAgyReadOnlyStart, type AgyReadOnlyStart } from './agyReadOnlyStart';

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

/** A used-up quota is a `usage_limit` error whichever step of a run meets it. */
function withAgyErrors<TArgs extends unknown[], TResult>(
  call: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return async (...args) => {
    try {
      return await call(...args);
    } catch (error) {
      throw normalizeAgyError(error);
    }
  };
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
  if (permissionModeForExecutionRunPolicy(permissionMode) !== 'read-only') {
    throw new Error(
      `Antigravity (agy) execution runs only support read-only permission mode (received "${permissionMode}")`,
    );
  }
  if (isNoToolsExecutionRun(permissionMode)) {
    throw new Error('Antigravity (agy) cannot run without tools. Choose another agent for this task.');
  }
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  assertAgyReadOnlyPermissionMode(opts.permissionMode);

  if (hasNonNullReasoningEffortOverride(opts.sessionConfigOptionOverrides)) {
    throw new AgyReasoningEffortOverrideError();
  }

  const env = opts.isolation?.env;
  const loginHome = env?.HOME;
  const workingDirectory = opts.isolation?.workingDirectory;
  if (!env || !loginHome || !workingDirectory) {
    throw new Error('An Antigravity (agy) execution run needs an environment and a working folder of its own');
  }
  const launch = requireProviderCliLaunchSpec('agy', { processEnv: process.env });

  let start: AgyReadOnlyStart | null = null;
  let leadIn = '';
  const backend: AcpBackend = createAcpBackend({
    agentName: 'agy',
    cwd: workingDirectory,
    command: launch.command,
    env,
    prepareProcessLaunch: async () => {
      start = await prepareAgyReadOnlyStart({
        projectFolder: opts.cwd,
        workingDirectory,
        loginHome,
        sharedFolderReadOnly: opts.sharedFolderReadOnly === true,
        ...(opts.sharedFolderSearch ? { sharedFolderSearch: opts.sharedFolderSearch } : {}),
      });
      leadIn = `${start.leadIn}\n\n`;
      return {
        args: [...launch.args, 'acp', '--stdio', '--sandbox', '--process-per-session', ...start.args],
        env: start.env,
        mcpServers: start.mcpServers,
        cleanup: start.cleanup,
      };
    },
    onSessionOpened: async (sessionId) => {
      await start!.assertUsed();
      // For some accounts agy starts in a mode in which it decides itself what may leave the sandbox.
      await backend.setSessionMode(sessionId, 'default').catch((cause) => {
        throw new Error('Antigravity (agy) did not take the default mode for a read-only run. Update agy and try again.', { cause });
      });
    },
    permissionHandler: opts.permissionHandler,
    transportHandler: new AgyAcpTransport(),
  });
  backend.startSession = withAgyErrors(backend.startSession.bind(backend));
  backend.loadSession = withAgyErrors(backend.loadSession.bind(backend));

  // Over ACP agy ends the turn normally when the quota is used up (1.6.3), with its notice as the whole answer.
  let answer = { turnText: '', segmentText: '' };
  backend.onMessage((message) => {
    if (message.type === 'model-output') reconcileModelOutput(answer, message);
  });
  const sendPrompt = withAgyErrors(backend.sendPrompt.bind(backend));
  backend.sendPrompt = async (sessionId: SessionId, prompt: string): Promise<void> => {
    answer = { turnText: '', segmentText: '' };
    const fullPrompt = leadIn + prompt;
    leadIn = '';
    await sendPrompt(sessionId, fullPrompt);
  };
  const waitForResponseComplete = backend.waitForResponseComplete.bind(backend);
  backend.waitForResponseComplete = withAgyErrors(async (timeoutMs?: number | null): Promise<void> => {
    await waitForResponseComplete(timeoutMs);
    if (isAgyLimitNotice(answer.turnText)) throw new Error(`usage_limit: ${answer.turnText.trim()}`);
  });

  const modelId = typeof opts.modelId === 'string' ? opts.modelId.trim() : '';
  return withExecutionRunBackendModelOptions(
    backend,
    modelId && modelId !== getAgentModelConfig('agy').defaultMode ? { modelId } : {},
  );
};
