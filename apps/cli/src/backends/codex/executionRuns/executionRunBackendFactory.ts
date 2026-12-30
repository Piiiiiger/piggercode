import { readSpawnConfigOptionOverrideValue } from '@piggercode/protocol';

import { readNonBlankSessionControlIdentifier } from '@/agent/runtime/sessionControlIdentifiers';
import { createCodexAcpBackend } from '@/backends/codex/acp/backend';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';
import { resolveCodexAcpSpawn } from '@/backends/codex/acp/resolveCommand';
import { validateCodexAcpSpawnAvailability } from '@/backends/codex/acp/spawnAvailability';
import {
  isNoToolsExecutionRun,
  permissionModeForExecutionRunPolicy,
} from '@/agent/executionRuns/policy/permissionModeForExecutionRunPolicy';
import type { ExecutionRunBackendFactory } from '@/agent/executionRuns/registry/executionRunBackendTypes';
import { resolveProviderSpawnExtrasForRuntime } from '@/settings/providerSettings';
import { loopbackPastProxy } from '@/utils/proxy/loopbackPastProxy';
import { createCodexAppServerExecutionRunBackend } from './createCodexAppServerExecutionRunBackend';
import { createCodexMcpExecutionRunBackend } from './createCodexMcpExecutionRunBackend';
import { probeCodexAppServerExecutionRunAvailability } from './probeCodexAppServerExecutionRunAvailability';
import { selectCodexExecutionRunTransport } from './selectCodexExecutionRunTransport';

/** A run begins a conversation of its own, also where this process belongs to one of Codex. */
function withoutCodexThread(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own = { ...env };
  for (const key of ['CODEX_THREAD_ID', 'CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'CODEX_SHELL']) delete own[key];
  return own;
}

export const executionRunBackendFactory: ExecutionRunBackendFactory = (opts) => {
  // Reasoning effort uses the SAME canonical config-option vocabulary as session spawn
  // (`reasoning_effort`), read with the shared protocol reader — no second vocabulary.
  const reasoningEffortValue = readSpawnConfigOptionOverrideValue(
    opts.sessionConfigOptionOverrides,
    'reasoning_effort',
  );
  const reasoningEffort = readNonBlankSessionControlIdentifier(reasoningEffortValue) ?? undefined;
  const givenEnv = withoutCodexThread(opts.isolation?.env ?? process.env);
  const env = opts.sharedFolderSearch ? { ...givenEnv, ...loopbackPastProxy(givenEnv) } : givenEnv;
  const permissionMode = permissionModeForExecutionRunPolicy(opts.permissionMode);
  const createAppServerBackend = () => withExecutionRunBackendModelOptions(
    createCodexAppServerExecutionRunBackend({
      cwd: opts.cwd,
      env,
      permissionHandler: opts.permissionHandler,
      permissionMode,
      withoutTools: isNoToolsExecutionRun(opts.permissionMode),
      ...(opts.sharedFolderSearch ? { sharedFolderSearch: opts.sharedFolderSearch } : {}),
      start: opts.start ?? null,
    }),
    {
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(opts.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides }
        : {}),
    },
  );
  // Only the app-server says whether it applies the permissions of such a run, so no other way may stand in for it.
  if (permissionMode === 'read-only') return createAppServerBackend();

  const runtimeExtras = opts.accountSettings
    ? resolveProviderSpawnExtrasForRuntime({
        agentId: 'codex',
        settings: opts.accountSettings,
        processEnv: env,
      })
    : {};
  const preferredTransport = typeof env.PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT === 'string'
    ? env.PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT
    : typeof runtimeExtras.codexBackendMode === 'string'
      ? runtimeExtras.codexBackendMode
      : undefined;
  const transport = selectCodexExecutionRunTransport({
    hasInteractiveTty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    preferredTransport,
    start: opts.start ?? null,
  });

  if (transport === 'appServer' && probeCodexAppServerExecutionRunAvailability({ env })) {
    return createAppServerBackend();
  }

  const shouldUseMcp = transport === 'mcp' || (() => {
    try {
      const spawnSpec = resolveCodexAcpSpawn({ permissionMode, env });
      return !validateCodexAcpSpawnAvailability(spawnSpec, { env }).ok;
    } catch {
      return true;
    }
  })();

  if (shouldUseMcp) {
    return createCodexMcpExecutionRunBackend({
      cwd: opts.cwd,
      env,
      modelId: opts.modelId,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      permissionMode,
    });
  }

  return withExecutionRunBackendModelOptions(
    createCodexAcpBackend({
      cwd: opts.cwd,
      env,
      permissionHandler: opts.permissionHandler,
      permissionMode,
    }).backend,
    {
      ...(opts.modelId ? { modelId: opts.modelId } : {}),
      ...(opts.sessionConfigOptionOverrides
        ? { sessionConfigOptionOverrides: opts.sessionConfigOptionOverrides }
        : {}),
    },
  );
};
