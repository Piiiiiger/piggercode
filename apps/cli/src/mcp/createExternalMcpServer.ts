import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import { getActionSpec, isActionSpecSurfacedOn } from '@piggercode/protocol';

import { NO_CALLING_SESSION_ID } from '@/agent/runtime/session/currentSessionIdEnv';
import type { Credentials } from '@/persistence';
import { registerHappierMcpResources } from '@/mcp/resources/registerHappierMcpResources';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';
import { createChangeTitleToolHandler } from '@/agent/tools/happierTools/createChangeTitleToolHandler';
import { createStartExecutionRunToolHandler } from '@/agent/tools/happierTools/createStartExecutionRunToolHandler';
import { isActionEnabledByEnv, readActionsSettingsFromEnv } from '@/settings/actionsSettings';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { resolveSessionEncryptionContextFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function readSessionIdFromToolArgs(args: unknown): string | null {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const sessionId = normalizeId((args as any).sessionId);
  return sessionId || null;
}

export function createExternalMcpServer(params: Readonly<{
  credentials: Credentials;
  defaultSessionId?: string | null;
}>): Readonly<{ mcp: McpServer; toolNames: string[] }> {
  const toolSurface = 'mcp' as const;

  const ctx = resolveSessionEncryptionContextFromCredentials(params.credentials);
  const defaultSessionId = normalizeId(params.defaultSessionId) || null;

  const { executor } = createCliActionExecutorHarness({
    token: params.credentials.token,
    credentials: params.credentials,
    sessionId: NO_CALLING_SESSION_ID,
    ctx,
  });

  const mcp = new McpServer({
    name: 'PiggerCode MCP',
    version: '1.0.0',
  });

  registerHappierMcpResources(mcp as any, {
    surface: toolSurface,
    isActionEnabled: (id) => isActionEnabledByEnv(id as any, { surface: toolSurface }),
  });

  const actionsSettings = readActionsSettingsFromEnv();
  const actionToolBridge = createActionToolExecutorBridge({
    executor,
    isActionEnabled: (id) => {
      const spec = getActionSpec(id as any);
      return isActionSpecSurfacedOn(spec, toolSurface) && isActionEnabledByEnv(id as any, { surface: toolSurface });
    },
    surface: toolSurface,
    actionsSettings,
  });

  const { toolNames } = registerHappierMcpBuiltInTools(mcp as any, {
    sessionId: NO_CALLING_SESSION_ID,
    surface: toolSurface,
    actionsSettings,
    resolveSessionId: (toolArgs) => readSessionIdFromToolArgs(toolArgs) ?? defaultSessionId ?? NO_CALLING_SESSION_ID,
    deps: {
      changeTitle: createChangeTitleToolHandler({
        executor,
        surface: toolSurface,
      }),
      startExecutionRun: createStartExecutionRunToolHandler({ executor, surface: toolSurface }),
      executeActionByToolName: actionToolBridge.executeActionByToolName,
      resolveActionOptions: async (resolverArgs) =>
        await actionToolBridge.resolveActionOptions(
          resolverArgs,
          readSessionIdFromToolArgs(resolverArgs) ?? defaultSessionId ?? NO_CALLING_SESSION_ID,
        ),
      isActionEnabled: actionToolBridge.isActionEnabled,
    },
  });

  return { mcp, toolNames };
}
