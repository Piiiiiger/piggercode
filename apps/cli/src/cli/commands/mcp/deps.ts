import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { readCredentials, type Credentials } from '@/persistence';
import { ensureMachineIdForCredentials } from '@/ui/auth';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export type McpCommandDeps = Readonly<{
  readCredentials: () => Promise<Credentials | null>;
  bootstrapAccountSettingsContext: typeof bootstrapAccountSettingsContext;
  ensureMachineIdForCredentials: typeof ensureMachineIdForCredentials;
  createExternalMcpServer: typeof createExternalMcpServer;
  connectMcpStdio: (server: Pick<McpServer, 'connect'>) => Promise<void>;
}>;

export function resolveMcpCommandDeps(overrides?: Partial<McpCommandDeps>): McpCommandDeps {
  return {
    readCredentials: overrides?.readCredentials ?? readCredentials,
    bootstrapAccountSettingsContext: overrides?.bootstrapAccountSettingsContext ?? bootstrapAccountSettingsContext,
    ensureMachineIdForCredentials: overrides?.ensureMachineIdForCredentials ?? ensureMachineIdForCredentials,
    createExternalMcpServer: overrides?.createExternalMcpServer ?? createExternalMcpServer,
    connectMcpStdio: overrides?.connectMcpStdio ?? (async (server) => {
      const transport = new StdioServerTransport();
      await server.connect(transport);
    }),
  };
}
