import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';

import type { TerminalControlCapture } from '@piggercode/agents';
import { readSpawnConfigOptionOverrideValue, type TerminalRuntimeAccountSelectionV1 } from '@piggercode/protocol';

import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import { AUDIT_SETTLED_DISCUSSION_RULES } from '@/agent/auditDiscussion/auditPrompts';
import { resolveTerminalSharedFoldersPrompt } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import { collectCodexSessionRolloutFiles } from '@/backends/codex/directSessions/collectCodexSessionRolloutFiles';
import { readCodexSessionMetaFromRollout } from '@/backends/codex/localControl/rolloutDiscovery';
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
import { TmuxUtilities } from '@/integrations/tmux';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { createJsonlFileTail } from '@/terminal/nativeTerminal/jsonlFileTail';
import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import { createOwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalControls, NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import type { NativeTerminalCliSpec, NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from '@/terminal/nativeTerminal/terminalConnectedAccountSwitcher';
import {
  buildCodexStatuslineOverrideArgs,
  ensureCodexStatuslineConfigToml,
  resolveCliStatuslineProcessSpec,
  type StatuslineProcessSpec,
} from '@/terminal/statusline/resolveStatuslineLaunch';
import { logger } from '@/ui/logger';
import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';

import { isCodexScreenStarted, readCodexInputBox, readCodexLimitNotices } from './codexScreen';

/** How often the session reads the terminal's window title (one tmux call). */
const FOLLOW_INTERVAL_MS = 3_000;
const STARTUP_POLL_MS = 500;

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
  const raw = capture.styledText || capture.text;
  const composer = readCodexInputBox(raw);
  return {
    composer,
    nonLimitOverlayOpen: composer !== 'empty',
    limitNotices: readCodexLimitNotices(raw),
  };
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
      const launch = planCodexNativeTerminalLaunch({
        resumeThreadId: plan.conversationId,
        firstPrompt: plan.firstPrompt,
        controls,
        accountLogin,
        statuslineProvider,
        developerInstructions: sharedFoldersPrompt,
        ...(childAudit ? { audit: childAudit } : {}),
      });
      if (launch.threadId) {
        plan.hooks.onConversationId?.(launch.threadId);
      }

      return {
        cli: { command: codex.command, args: [...codex.args, ...launch.args] },
        env,
        beforeStart: async () => {
          if (!accountLogin && statuslineProvider) {
            ensureCodexStatuslineConfigToml(codexHome, statuslineProvider);
          }
        },
        ...(plan.commitBeforeSpawn ? { beforeSpawn: plan.commitBeforeSpawn } : {}),
        follow: ({ session, childPid, reportActivity, reportStarted }) => {
          plan.hooks.onChildPid?.(childPid);
          let startedMarked = false;
          let idleSeededFromScreen = false;
          const markStarted = () => {
            if (startedMarked) return;
            startedMarked = true;
            reportStarted();
            plan.hooks.onStarted();
          };

          let startupTimer: NodeJS.Timeout | null = null;
          let startupStopped = false;
          const pollStartupScreen = async () => {
            if (startupStopped || startedMarked || !pane) return;
            const screen = await pane.readScreen().catch(() => null);
            if (startupStopped || startedMarked) return;
            if (screen && isCodexScreenStarted(screen)) {
              markStarted();
              if (!idleSeededFromScreen && readCodexInputBox(screen) !== 'unknown') {
                idleSeededFromScreen = true;
                plan.hooks.onActivity({ kind: 'idle' });
              }
              return;
            }
            startupTimer = setTimeout(() => void pollStartupScreen(), STARTUP_POLL_MS);
            startupTimer.unref?.();
          };
          void pollStartupScreen();

          const stopThread = followCodexThread({
            session,
            codexHome,
            directory,
            initialThreadId: launch.threadId,
            reportActivity: (activity) => {
              reportActivity(activity);
              if (activity.kind !== 'unknown' || !pane) {
                plan.hooks.onActivity(activity);
                return;
              }
              void pane.readScreen()
                .then((screen) => {
                  if (startupStopped) return;
                  if (screen === null) {
                    plan.hooks.onActivity({ kind: 'unknown' });
                    return;
                  }
                  if (/\besc to interrupt\b/i.test(screen)) {
                    plan.hooks.onActivity({ kind: 'working' });
                  } else if (readCodexInputBox(screen) !== 'unknown') {
                    plan.hooks.onActivity({ kind: 'idle' });
                  } else {
                    plan.hooks.onActivity({ kind: 'unknown' });
                  }
                })
                .catch(() => {
                  plan.hooks.onActivity({ kind: 'unknown' });
                });
            },
            onThreadId: (threadId) => {
              plan.hooks.onConversationId?.(threadId);
              markStarted();
            },
            onDefiniteCodexTitle: markStarted,
          });

          return async () => {
            startupStopped = true;
            if (startupTimer) clearTimeout(startupTimer);
            await stopThread();
          };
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
  const args: string[] = [
    '-c',
    `mcp_servers.piggercode.command=${JSON.stringify(audit.mcpBridgeCommand)}`,
    '-c',
    `mcp_servers.piggercode.args=${JSON.stringify([...audit.mcpBridgeArgs])}`,
  ];
  for (const [key, value] of Object.entries(bridgeEnv)) {
    args.push('-c', `mcp_servers.piggercode.env.${key}=${JSON.stringify(value)}`);
  }
  for (const toolName of CODEX_AUTO_APPROVED_AUDIT_TOOLS) {
    args.push('-c', `mcp_servers.piggercode.tools.${toolName}.approval_mode="approve"`);
  }
  return args;
}

export function planCodexNativeTerminalLaunch(params: Readonly<{
  resumeThreadId: string | null;
  /** Typed in the new-session screen; after `--` so text that starts with a dash stays text. */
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
  const resume = params.resumeThreadId?.trim() ?? '';
  if (resume) return { threadId: resume, args: [...choices, 'resume', resume] };
  return { threadId: null, args: [...choices, ...(params.firstPrompt ? ['--', params.firstPrompt] : [])] };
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

export function followCodexThread(params: Readonly<{
  session: NativeTerminalSessionClient;
  codexHome: string;
  /** The session's folder, where Codex runs. */
  directory: string;
  /** The conversation the terminal reopened, already recorded on the session. */
  initialThreadId: string | null;
  /** Told what Codex shows (working, waiting for an approval, idle), from the same window title. */
  reportActivity?: (activity: NativeTerminalActivity) => void;
  onThreadId?: (threadId: string) => void;
  onDefiniteCodexTitle?: () => void;
  readWindowTitle?: () => Promise<string | null>;
  intervalMs?: number;
}>): () => Promise<void> {
  const { session } = params;
  const readWindowTitle = params.readWindowTitle ?? readTmuxPaneTitle;
  const threads = createCodexThreadIndex(params.codexHome);
  const folderName = basename(params.directory);
  let threadId = params.initialThreadId;
  let recordedThreadId = params.initialThreadId;
  let recordedTitle: string | null = null;

  const look = async (): Promise<void> => {
    const shown = readCodexWindowTitle(await readWindowTitle(), folderName);
    params.reportActivity?.(shown.activity ?? { kind: 'unknown' });
    if (
      shown.conversationTitle !== null
      || (shown.activity !== null && shown.activity.kind !== 'idle')
    ) {
      params.onDefiniteCodexTitle?.();
    }
    const title = shown.conversationTitle;
    if (!title) return;
    const shownThreadId = await threads.find({ title, directory: params.directory, current: threadId });
    if (!shownThreadId) return;
    if (shownThreadId !== threadId) recordedTitle = null;
    threadId = shownThreadId;
    params.onThreadId?.(shownThreadId);
    if (shownThreadId !== recordedThreadId) {
      await session.updateMetadata((metadata) => ({ ...metadata, codexSessionId: shownThreadId }));
      recordedThreadId = shownThreadId;
    }
    if (title === recordedTitle) return;
    await session.updateMetadata((metadata) => applyProviderSessionInfoUpdate({
      metadata,
      provider: 'codex',
      sessionId: shownThreadId,
      observedAt: Date.now(),
      update: { title },
      titlePolicy: 'follow',
    }));
    recordedTitle = title;
  };

  let stopped = false;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const schedule = () => {
    timer = setTimeout(() => {
      running = look()
        .catch((error) => {
          logger.debug('[codex-terminal] Could not follow the Codex conversation', error);
        })
        .finally(() => {
          running = null;
          if (!stopped) schedule();
        });
    }, params.intervalMs ?? FOLLOW_INTERVAL_MS);
    timer.unref?.();
  };
  schedule();

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await running;
  };
}

const CODEX_WORKING_PREFIX = /^[\u2800-\u28ff] /;
const CODEX_ACTION_REQUIRED_PREFIX = /^\[ [.!] \] Action Required(?: \| |$)/;

export function readCodexWindowTitle(windowTitle: string | null, folderName: string): Readonly<{
  activity: NativeTerminalActivity | null;
  conversationTitle: string | null;
}> {
  const shown = windowTitle?.trim() ?? '';
  if (!shown || !folderName) return { activity: null, conversationTitle: null };
  let rest = shown;
  let activity: NativeTerminalActivity = { kind: 'idle' };
  if (CODEX_ACTION_REQUIRED_PREFIX.test(rest)) {
    activity = { kind: 'waiting', on: 'permission' };
    rest = rest.replace(CODEX_ACTION_REQUIRED_PREFIX, '');
  } else if (CODEX_WORKING_PREFIX.test(rest)) {
    activity = { kind: 'working' };
    rest = rest.replace(CODEX_WORKING_PREFIX, '');
  }
  const suffix = ` | ${folderName}`;
  if (rest === folderName || rest === '') return { activity, conversationTitle: null };
  if (!rest.endsWith(suffix)) return { activity: null, conversationTitle: null };
  return { activity, conversationTitle: rest.slice(0, -suffix.length).trim() || null };
}

async function readTmuxPaneTitle(): Promise<string | null> {
  const pane = process.env.TMUX_PANE;
  if (!pane || !process.env.TMUX) return null;
  const result = await new TmuxUtilities().executeTmuxCommand(['display-message', '-p', '-t', pane, '#{pane_title}']);
  return result?.returncode === 0 ? result.stdout.replace(/\r?\n$/, '') : null;
}

function createCodexThreadIndex(codexHome: string) {
  const tail = createJsonlFileTail(join(codexHome, 'session_index.jsonl'));
  const names = new Map<string, string>();
  const folders = new Map<string, string>();

  const folderOf = async (threadId: string): Promise<string | null> => {
    const known = folders.get(threadId);
    if (known) return known;
    for (const rollout of await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId: threadId })) {
      const cwd = (await readCodexSessionMetaFromRollout(rollout.filePath))?.cwd;
      if (typeof cwd === 'string' && cwd.trim()) {
        folders.set(threadId, cwd.trim());
        return cwd.trim();
      }
    }
    return null;
  };
  const lastWrittenAt = async (threadId: string): Promise<number> => {
    const rollouts = await collectCodexSessionRolloutFiles({ codexHome, remoteSessionId: threadId });
    return Math.max(0, ...rollouts.map((rollout) => rollout.mtimeMs));
  };

  return {
    find: async (params: Readonly<{ title: string; directory: string; current: string | null }>): Promise<string | null> => {
      await tail.readNew((value) => {
        if (!value || typeof value !== 'object') return;
        const record = value as Record<string, unknown>;
        if (typeof record.id !== 'string' || typeof record.thread_name !== 'string') return;
        names.set(record.id, record.thread_name.trim());
      });
      const inFolder: string[] = [];
      for (const [candidate, name] of names) {
        if (name === params.title && sameFolder(await folderOf(candidate), params.directory)) inFolder.push(candidate);
      }
      if (params.current && inFolder.includes(params.current)) return params.current;
      if (inFolder.length <= 1) return inFolder[0] ?? null;
      const written = await Promise.all(inFolder.map(async (candidate) => ({ candidate, at: await lastWrittenAt(candidate) })));
      return written.sort((a, b) => b.at - a.at)[0]!.candidate;
    },
  };
}

function sameFolder(a: string | null, b: string): boolean {
  if (!a) return false;
  const trim = (path: string) => path.replace(/[\\/]+$/, '') || path;
  return trim(a) === trim(b);
}
