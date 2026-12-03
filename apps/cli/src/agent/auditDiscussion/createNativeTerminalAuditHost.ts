import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY,
  SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY,
  SessionAuditDiscussionModeV1Schema,
  type AuditAgentId,
  type SessionAuditMode,
} from '@piggercode/protocol';
import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { resolveNodeBackedMcpServerCommand } from '@/mcp/runtime/resolveNodeBackedMcpServerCommand';
import { writeSecureMcpRuntimeConfigFile } from '@/mcp/runtime/writeSecureMcpRuntimeConfigFile';
import type { Credentials } from '@/persistence';
import { registerSessionAuditRpcHandlers } from '@/rpc/handlers/auditDiscussion';
import type { NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import { logger } from '@/ui/logger';

import { AuditDiscussionService } from './AuditDiscussionService';
import type { AuditPrimaryModelInfo } from './auditModelRouting';
import { createAuditProductionRoundExecutor } from './createAuditProductionRoundExecutor';
import { materializeAuditPromptHookScript } from './materializeAuditPromptHook';
import { startSessionAuditLocalServer, type SessionAuditLocalServer } from './startSessionAuditLocalServer';

export type NativeTerminalAuditLaunchWiring = Readonly<{
  promptFilePath: string;
  /** What the prompt hooks last delivered into the conversation; one file for every child of the host. */
  promptHookStateFilePath: string;
  claudeHookCommand: string;
  httpAuditUrl: string;
  mcpConfigFilePath: string;
  mcpBridgeCommand: string;
  mcpBridgeArgs: readonly string[];
  mcpBridgeEnv?: Readonly<Record<string, string>>;
  mcpBridgeConfigFilePath: string;
  cliCommand: string;
  cliArgs: readonly string[];
}>;

export type NativeTerminalAuditHost = Readonly<{
  launchWiring: NativeTerminalAuditLaunchWiring;
  bindSession: (params: Readonly<{
    session: NativeTerminalSessionClient & { getMetadataSnapshot?: () => Metadata | null };
    credentials: Credentials | null;
    cwd: string;
    primaryAgentId: AuditAgentId;
    initialMetadata: Metadata;
    getAccountSettings: () => Readonly<Record<string, unknown>> | null;
    primaryModelInfo: AuditPrimaryModelInfo;
  }>) => Promise<void>;
  rotateChildEpoch: () => Promise<NativeTerminalAuditLaunchWiring>;
  noteUserTurn: () => void;
  isBusy: () => boolean;
  dispose: () => Promise<void>;
}>;

function readRecordedAuditMode(meta: Metadata | null | undefined) {
  if (!meta) return null;
  const parsed = SessionAuditDiscussionModeV1Schema.safeParse(
    (meta as Record<string, unknown>)[SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY],
  );
  return parsed.success ? parsed.data : null;
}

/**
 * A conversation reopened from a session that once had an audit mode may still carry an earlier audit prompt, while a
 * new process starts its prompt hooks with no memory of it. Starting them from "on" makes their first run state the
 * current mode (the full prompt, or the OFF notice once) instead of staying silent.
 */
export async function seedPromptHookStateForReopenedConversation(params: Readonly<{
  stateFilePath: string;
  attachedMetadata: Metadata | null | undefined;
  initialMetadata: Metadata | null | undefined;
}>): Promise<void> {
  if (!readRecordedAuditMode(params.attachedMetadata) && !readRecordedAuditMode(params.initialMetadata)) return;
  await writeFile(params.stateFilePath, 'on', { encoding: 'utf8', mode: 0o600 });
}

function resolveInitialAuditModeFromMetadata(
  attachedMetadata: Metadata | null | undefined,
  initialMetadata: Metadata | null | undefined,
): SessionAuditMode {
  const attached = readRecordedAuditMode(attachedMetadata);
  const initial = readRecordedAuditMode(initialMetadata);
  if (initial && attached) {
    return initial.updatedAt >= attached.updatedAt ? initial.mode : attached.mode;
  }
  return (initial ?? attached)?.mode ?? 'off';
}

export async function createNativeTerminalAuditHost(): Promise<NativeTerminalAuditHost> {
  let service: AuditDiscussionService | null = null;
  const hostDir = join(tmpdir(), `piggercode-audit-host-${randomUUID()}`);
  await mkdir(hostDir, { recursive: true, mode: 0o700 });

  const promptFilePath = join(hostDir, 'audit-prompt.txt');
  await writeFile(promptFilePath, '', { encoding: 'utf8', mode: 0o600 });

  const server: SessionAuditLocalServer = await startSessionAuditLocalServer({
    getService: () => service,
  });

  const [mcpBridgeCommandSpec, cliCommandSpec] = await Promise.all([
    resolveNodeBackedMcpServerCommand({
      distEntrypointSegments: ['mcp', 'bridges', 'remoteMcpStdioBridge.mjs'],
      sourceEntrypointSegments: ['mcp', 'bridges', 'remoteMcpStdioBridge.ts'],
    }),
    resolveNodeBackedMcpServerCommand({
      distEntrypointSegments: ['index.mjs'],
      sourceEntrypointSegments: ['index.ts'],
    }),
  ]);

  const promptHookStateFilePath = join(hostDir, 'audit-prompt-hook-state.txt');
  const claudeHookCommand = await materializeAuditPromptHookScript({
    scriptPath: join(hostDir, 'piggercode-claude-audit-hook.mjs'),
    lastStateFilePath: promptHookStateFilePath,
    outputFormat: 'claude_stdout',
    runtimeCommand: cliCommandSpec.command,
  });

  const materializeEpochFiles = async (
    endpoints: ReturnType<SessionAuditLocalServer['getCurrentEndpoints']>,
  ): Promise<NativeTerminalAuditLaunchWiring> => {
    const mcpBridgeConfigFilePath = await writeSecureMcpRuntimeConfigFile({
      prefix: 'piggercode-audit-bridge',
      tmpDir: hostDir,
      payload: {
        transport: 'http',
        url: endpoints.mcpUrl,
        headers: {},
      },
    });

    const mcpConfigFilePath = await writeSecureMcpRuntimeConfigFile({
      prefix: 'piggercode-audit-claude-mcp',
      tmpDir: hostDir,
      payload: {
        mcpServers: {
          piggercode: {
            command: mcpBridgeCommandSpec.command,
            args: mcpBridgeCommandSpec.args,
            env: {
              ...(mcpBridgeCommandSpec.env ?? {}),
              PIGGERCODE_MCP_REMOTE_BRIDGE_CONFIG_FILE: mcpBridgeConfigFilePath,
            },
          },
        },
      },
    });

    return {
      promptFilePath,
      promptHookStateFilePath,
      claudeHookCommand,
      httpAuditUrl: endpoints.httpAuditUrl,
      mcpConfigFilePath,
      mcpBridgeCommand: mcpBridgeCommandSpec.command,
      mcpBridgeArgs: mcpBridgeCommandSpec.args,
      ...(mcpBridgeCommandSpec.env ? { mcpBridgeEnv: mcpBridgeCommandSpec.env } : {}),
      mcpBridgeConfigFilePath,
      cliCommand: cliCommandSpec.command,
      cliArgs: cliCommandSpec.args,
    };
  };

  let currentWiring = await materializeEpochFiles(server.getCurrentEndpoints());

  return {
    launchWiring: currentWiring,

    bindSession: async (params) => {
      const attachedMeta = params.session.getMetadataSnapshot?.() ?? null;
      const initialMode = resolveInitialAuditModeFromMetadata(attachedMeta, params.initialMetadata);
      await seedPromptHookStateForReopenedConversation({
        stateFilePath: promptHookStateFilePath,
        attachedMetadata: attachedMeta,
        initialMetadata: params.initialMetadata,
      });
      const ledgerFilePath = join(
        configuration.activeServerDir,
        'sessions',
        params.session.sessionId,
        'audit-ledger.json',
      );

      const executeRound = createAuditProductionRoundExecutor({
        cwd: params.cwd,
        credentials: params.credentials,
        primaryAgentId: params.primaryAgentId,
        getAccountSettings: params.getAccountSettings,
        getPrimaryModelInfo: () => params.primaryModelInfo,
      });

      service = new AuditDiscussionService({
        sessionId: params.session.sessionId,
        primaryAgentId: params.primaryAgentId,
        workspaceRoot: params.cwd,
        ledgerFilePath,
        promptFilePath,
        initialMode,
        executeRound,
        onSummaryChanged: async (summary, mode) => {
          try {
            await params.session.updateMetadata((meta) => ({
              ...meta,
              [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: {
                v: 1,
                mode,
                updatedAt: summary.updatedAt,
              },
              [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: summary,
            }));
          } catch (err) {
            logger.debug('[audit-host] Could not publish session audit summary metadata', err);
          }
        },
      });

      registerSessionAuditRpcHandlers(params.session.rpcHandlerManager, service);

      // Publish initial summary if non-off or recovered ledger exists
      const initialSummary = service.getSummary();
      if (initialSummary.mode !== 'off' || initialSummary.discussionId !== null) {
        await Promise.resolve(
          params.session.updateMetadata((meta) => ({
            ...meta,
            [SESSION_AUDIT_DISCUSSION_MODE_METADATA_KEY]: {
              v: 1,
              mode: initialSummary.mode,
              updatedAt: initialSummary.updatedAt,
            },
            [SESSION_AUDIT_DISCUSSION_SUMMARY_METADATA_KEY]: initialSummary,
          })),
        ).catch(() => undefined);
      }
    },

    rotateChildEpoch: async () => {
      currentWiring = await materializeEpochFiles(server.rotateChildEpoch());
      return currentWiring;
    },

    noteUserTurn: () => {
      service?.noteUserTurn();
    },

    isBusy: () => service?.isBusy() ?? false,

    dispose: async () => {
      try {
        await service?.dispose();
      } finally {
        try {
          await server.stop();
        } finally {
          await rm(hostDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    },
  };
}
