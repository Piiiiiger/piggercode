import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { TerminalControlCapture } from '@piggercode/agents';
import { readSpawnConfigOptionOverrideValue, type TerminalRuntimeAccountSelectionV1 } from '@piggercode/protocol';

import { AUDIT_SETTLED_DISCUSSION_RULES } from '@/agent/auditDiscussion/auditPrompts';
import { resolveTerminalSharedFoldersPrompt } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import { addCodexSessionMcpServers, CODEX_AUDIT_MCP_SERVER_NAME } from '@/backends/codex/utils/codexSessionMcpServers';
import { resolveCodexCliPermissionArgs } from '@/backends/codex/utils/permissionModePolicy';
import { resolveConfiguredCodexHome } from '@/backends/codex/utils/resolveConfiguredCodexHome';
import { sendDaemonTerminalAccountSession } from '@/daemon/controlClient';
import {
  findConnectedServiceChildSelection,
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY,
  readConnectedServiceChildSelectionsFromEnv,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  stripInheritedConnectedServiceEnvironment,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { createOwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalControls, NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import type { NativeTerminalCliSpec } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from '@/terminal/nativeTerminal/terminalConnectedAccountSwitcher';
import { CODEX_STATUSLINE_MCP_SERVER_NAME } from '@/terminal/statusline/codexMcpServerName';
import {
  buildCodexStatuslineOverrideArgs,
  ensureCodexStatuslineConfigToml,
  resolveCliStatuslineProcessSpec,
  type StatuslineProcessSpec,
} from '@/terminal/statusline/resolveStatuslineLaunch';
import { logger } from '@/ui/logger';
import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';

import { watchCodexFolderTrust } from './codexFolderTrust';
import { readCodexInputBox } from './codexScreen';
import { CODEX_WINDOW_TITLE_OVERRIDE, followCodexTerminal } from './codexTerminalFollower';

const CODEX_SUBSCRIPTION_STRIPPED_ENV_KEYS = [
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_API_BASE',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
] as const;

export function codexNativeTerminalEnv(params: Readonly<{
  baseEnv: NodeJS.ProcessEnv;
  accountLogin: boolean;
}>): NodeJS.ProcessEnv {
  const env = stripNestedSessionDetectionEnv(params.baseEnv);
  delete env[PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR];
  if (params.accountLogin) {
    for (const key of CODEX_SUBSCRIPTION_STRIPPED_ENV_KEYS) {
      delete env[key];
    }
  }
  return env;
}

export function inspectCodexTerminalScreen(capture: TerminalControlCapture): TerminalScreenInspection {
  const composer = readCodexInputBox(capture.styledText || capture.text);
  // That a turn was refused is told by the conversation's own file (`onLimitHit`).
  return { composer, nonLimitOverlayOpen: composer !== 'empty', limitNotices: [] };
}

function captureInitialConnectedEnv(sourceEnv: NodeJS.ProcessEnv): Readonly<{
  ambientBaseEnv: Record<string, string>;
  initialPreparedEnv: Record<string, string>;
  initialSelection: TerminalRuntimeAccountSelectionV1;
}> {
  const selections = readConnectedServiceChildSelectionsFromEnv(sourceEnv);
  const profileSel = selections.find((s): s is Extract<typeof s, { kind: 'profile' }> => s.kind === 'profile');
  const initialSelection: TerminalRuntimeAccountSelectionV1 = profileSel
    ? { kind: 'profile', serviceId: profileSel.serviceId, profileId: profileSel.profileId }
    : { kind: 'native' };

  const ambientBaseEnv = stripInheritedConnectedServiceEnvironment(sourceEnv);
  delete ambientBaseEnv[PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR];

  const initialPreparedEnv: Record<string, string> = {};
  for (const key of [
    ...readConnectedServiceMaterializedEnvKeysFromEnv(sourceEnv),
    PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
    PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
    PIGGERCODE_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY,
  ]) {
    const val = sourceEnv[key];
    if (typeof val === 'string') initialPreparedEnv[key] = val;
  }
  return { ambientBaseEnv, initialPreparedEnv, initialSelection };
}

/** Native Codex as a 「终端」 session: `codex`, or `codex resume <id>`, with the screen's choices. */
export const codexNativeTerminal: NativeTerminalProvider = {
  flavor: 'codex',
  name: 'Codex',
  logPrefix: '[codex-terminal]',
  planLaunch: async ({ directory, resumeId, firstPrompt, controls, terminalAccountAssignment, audit, rotateAuditWiring }) => {
    const { ambientBaseEnv, initialPreparedEnv, initialSelection } = captureInitialConnectedEnv(process.env);
    const codex = requireProviderCliLaunchSpec('codex', { processEnv: ambientBaseEnv });
    const statuslineProvider = await resolveCliStatuslineProcessSpec('codex');
    const sharedFoldersPrompt = await resolveTerminalSharedFoldersPrompt();
    const pane = createOwnTerminalPane();
    let activeChildEnv: NodeJS.ProcessEnv = { ...ambientBaseEnv, ...initialPreparedEnv };

    const buildChild = async (plan: TerminalChildPlan): Promise<NativeTerminalCliSpec> => {
      const childAudit = plan.childEpoch > 1 && rotateAuditWiring ? await rotateAuditWiring() : audit;
      const composedInputEnv: NodeJS.ProcessEnv = { ...ambientBaseEnv, ...plan.preparedEnv };
      const accountLogin =
        (plan.selection.kind === 'profile' && plan.selection.serviceId === 'openai-codex')
        || findConnectedServiceChildSelection(composedInputEnv, 'openai-codex') !== null;
      const env = codexNativeTerminalEnv({ baseEnv: composedInputEnv, accountLogin });
      if (childAudit) {
        env.PIGGERCODE_AUDIT_PROMPT_FILE = childAudit.promptFilePath;
        env.PIGGERCODE_AUDIT_ENDPOINT_URL = childAudit.httpAuditUrl;
      }
      activeChildEnv = env;
      const codexHome = resolveConfiguredCodexHome(env);
      const promptToEnter = plan.conversationId && pane ? plan.firstPrompt : null;
      const launch = planCodexNativeTerminalLaunch({
        resumeThreadId: plan.conversationId,
        firstPrompt: promptToEnter ? null : plan.firstPrompt,
        controls,
        accountLogin,
        statuslineProvider,
        developerInstructions: sharedFoldersPrompt,
        ...(childAudit ? { audit: childAudit } : {}),
      });
      if (launch.threadId) {
        plan.hooks.onConversationId?.(launch.threadId);
      }
      const { commitBeforeSpawn } = plan;
      let paneWasEmptied = true;
      let rememberFolderTrust: () => Promise<void> = async () => undefined;

      return {
        cli: { command: codex.command, args: [...codex.args, ...launch.args] },
        env,
        beforeStart: async () => {
          if (accountLogin) {
            rememberFolderTrust = await watchCodexFolderTrust({ accountCodexHome: codexHome, directory });
          } else if (statuslineProvider) {
            ensureCodexStatuslineConfigToml(codexHome, statuslineProvider);
          }
          await addCodexSessionMcpServers(codexHome, [
            ...(childAudit ? [CODEX_AUDIT_MCP_SERVER_NAME] : []),
            ...(accountLogin && statuslineProvider ? [CODEX_STATUSLINE_MCP_SERVER_NAME] : []),
          ]);
        },
        ...(commitBeforeSpawn
          ? {
              beforeSpawn: async () => {
                await commitBeforeSpawn();
                // The last Codex left its screen and its title, which say nothing about the next one.
                paneWasEmptied = await pane?.clear().catch(() => false) ?? true;
                if (!paneWasEmptied) logger.infoFile('[codex-terminal] Could not empty the terminal for the next Codex: only its own title will tell that it started');
              },
            }
          : {}),
        follow: ({ session, childPid, reportActivity, reportStarted }) => {
          plan.hooks.onChildPid?.(childPid);
          return followCodexTerminal({
            session,
            codexHome,
            initialThreadId: launch.threadId,
            promptToEnter,
            // A Codex after the first one goes on with what the account switcher says.
            isPromptFromUser: plan.childEpoch === 1,
            pane,
            paneWasEmptied,
            isSwitchInProgress: () => plan.isSwitchInProgress?.() ?? false,
            reportActivity: (activity) => {
              reportActivity(activity);
              plan.hooks.onActivity(activity);
            },
            onConversationId: (threadId) => plan.hooks.onConversationId?.(threadId),
            onLimitHit: (atMs) => plan.hooks.onLimitHit?.(atMs),
            onStarted: () => {
              reportStarted();
              plan.hooks.onStarted();
            },
            onMainScreen: () => void rememberFolderTrust(),
          });
        },
      };
    };

    const initialThreadId = resumeId?.trim() || null;
    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'codex',
      cwd: directory,
      initialSelection,
      initialConversationId: initialThreadId,
      initialAssignment: terminalAccountAssignment ?? null,
      pane,
      inspectScreen: inspectCodexTerminalScreen,
      drawsInputBoxFirst: true,
      doesTranscriptExist: (_selection, conversationId) => {
        if (!conversationId) return false;
        const codexHome = resolveConfiguredCodexHome(activeChildEnv);
        return existsSync(join(codexHome, 'sessions')) || existsSync(join(codexHome, 'session_index.jsonl'));
      },
      requireConversationForAutoSwitch: true,
      sendToDaemon: sendDaemonTerminalAccountSession,
      buildChild,
    });

    const first = await buildChild({
      selection: initialSelection,
      preparedEnv: initialPreparedEnv,
      conversationId: initialThreadId,
      firstPrompt,
      childEpoch: 1,
      hooks: firstChildHooks,
    });

    return {
      ...first,
      metadata: {
        ...(initialThreadId ? { codexSessionId: initialThreadId } : {}),
        ...(terminalAccountAssignment ? { terminalAccountAssignmentV1: terminalAccountAssignment } : {}),
      },
      switcher,
    };
  },
};

export type CodexNativeTerminalAuditLaunchConfig = Readonly<{
  mcpBridgeCommand: string;
  mcpBridgeArgs: readonly string[];
  mcpBridgeEnv?: Readonly<Record<string, string>>;
  mcpBridgeConfigFilePath: string;
}>;

const CODEX_AUDIT_DEVELOPER_INSTRUCTIONS = [
  'Before modifying repository files or delivering a non-trivial root-cause bug diagnosis or implementation plan, classify task importance (`"standard"` for routine features, bugfixes, localized root-cause diagnosis, or plans; `"high"` for architectural, protocol/persistence, security, or multi-package changes/incidents; skip audit only for casual chat, simple Q&A, quick status checks, or 1-line copy tweaks) and call `mcp__piggercode__audit_start` with `{ requestId, tier, brief }` (write `brief.goal` and `brief.summary` in the user’s language).',
  'If `audit_start` returns `{"status":"disabled"}`, session audit is off for the current task only — proceed directly with zero further audit calls on this turn, and re-check `mcp__piggercode__audit_start` on the next non-trivial user task in case audit was toggled on mid-session; otherwise poll `mcp__piggercode__audit_wait(timeoutSeconds=45)` and respond via `mcp__piggercode__audit_reply` (applying the Deletion Test rather than blindly conceding; `ask_user` only for a genuine product choice that the user alone can make) until status settles.',
  'If `audit_start` returns `unacked_directive_pending`, the user already decided an earlier discussion: follow its `finalDirective`, confirm it with `mcp__piggercode__audit_ack` (`discussionId`, a unique `ackId`, `directiveRevision`), then call `audit_start` again.',
  AUDIT_SETTLED_DISCUSSION_RULES,
].join('\n');

const CODEX_AUTO_APPROVED_AUDIT_TOOLS = [
  'audit_start',
  'audit_wait',
  'audit_reply',
  'audit_status',
  'audit_ack',
] as const;

function buildCodexAuditOverrideArgs(audit: CodexNativeTerminalAuditLaunchConfig): string[] {
  const bridgeEnv: Record<string, string> = {
    ...(audit.mcpBridgeEnv ?? {}),
    PIGGERCODE_MCP_REMOTE_BRIDGE_CONFIG_FILE: audit.mcpBridgeConfigFilePath,
  };
  const server = `mcp_servers.${CODEX_AUDIT_MCP_SERVER_NAME}`;
  const args: string[] = [
    '-c',
    `${server}.enabled=true`,
    '-c',
    `${server}.command=${JSON.stringify(audit.mcpBridgeCommand)}`,
    '-c',
    `${server}.args=${JSON.stringify([...audit.mcpBridgeArgs])}`,
  ];
  for (const [key, value] of Object.entries(bridgeEnv)) {
    args.push('-c', `${server}.env.${key}=${JSON.stringify(value)}`);
  }
  for (const toolName of CODEX_AUTO_APPROVED_AUDIT_TOOLS) {
    args.push('-c', `${server}.tools.${toolName}.approval_mode="approve"`);
  }
  return args;
}

export function planCodexNativeTerminalLaunch(params: Readonly<{
  resumeThreadId: string | null;
  /** Typed in the new-session screen, or what a reopened conversation goes on with; after `--` so text that starts with a dash stays text. */
  firstPrompt: string | null;
  controls: NativeTerminalControls;
  /** The session runs with a connected account's own Codex home (not the machine's native login). */
  accountLogin: boolean;
  statuslineProvider?: StatuslineProcessSpec | null;
  developerInstructions?: string | null;
  audit?: CodexNativeTerminalAuditLaunchConfig | null;
}>): Readonly<{ threadId: string | null; args: string[] }> {
  const combinedDeveloperInstructions = [
    params.developerInstructions?.trim() || '',
    params.audit ? CODEX_AUDIT_DEVELOPER_INSTRUCTIONS : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const choices = [
    '--no-alt-screen',
    '-c', CODEX_WINDOW_TITLE_OVERRIDE,
    ...codexControlArgs(params.controls),
    ...(params.audit ? buildCodexAuditOverrideArgs(params.audit) : []),
    ...(combinedDeveloperInstructions
      ? ['-c', `developer_instructions=${JSON.stringify(combinedDeveloperInstructions)}`]
      : []),
    ...(params.accountLogin
      ? [
          '-c',
          'cli_auth_credentials_store="file"',
          ...(params.statuslineProvider ? buildCodexStatuslineOverrideArgs(params.statuslineProvider) : []),
        ]
      : []),
  ];
  const resume = params.resumeThreadId?.trim() || null;
  return {
    threadId: resume,
    args: [...choices, ...(resume ? ['resume', resume] : []), ...(params.firstPrompt ? ['--', params.firstPrompt] : [])],
  };
}

function codexControlArgs(controls: NativeTerminalControls): string[] {
  const args = controls.modelId ? ['--model', controls.modelId] : [];
  args.push(...resolveCodexCliPermissionArgs(controls.permissionMode ?? 'default'));
  const reasoningEffort = readSpawnConfigOptionOverrideValue(controls.configOptionOverrides, 'reasoning_effort');
  if (typeof reasoningEffort === 'string' && reasoningEffort.trim()) {
    args.push('-c', `model_reasoning_effort=${JSON.stringify(reasoningEffort.trim())}`);
  }
  if (readSpawnConfigOptionOverrideValue(controls.configOptionOverrides, 'service_tier') === 'fast') {
    args.push('-c', 'service_tier="fast"');
  }
  return args;
}
