import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { normalizePermissionModeForAgent } from '@piggercode/agents';
import {
  AGY_DEFAULT_ACCOUNT_ID,
  readSpawnConfigOptionOverrideValue,
  type AgyAccountSessionRequestV1,
  type AgyAccountSessionResponseV1,
  type AgyAccountUsageReportV1,
  type AgyLaunchAccountRequestV1,
  type AgyLaunchAccountResponseV1,
} from '@piggercode/protocol';

import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import { resolveTerminalSharedFoldersPromptState } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import {
  AGY_FORCE_FILE_TOKEN_STORAGE_ENV_VAR,
  AGY_LOGIN_LINK_ENV_VAR,
  AGY_LOGIN_UID_ENV_VAR,
  prepareAgyLoginMountPoints,
  wrapAgyLaunchInLoginNamespace,
} from '@/backends/agy/accounts/agyAccountNamespace';
import { readAgyLoginEntry } from '@/backends/agy/accounts/agyAccountUsageOwner';
import { isAgyHomeAdopted, resolveAgyAccountsDir } from '@/backends/agy/accounts/agyHomeAdoption';
import { createAgyAccountUsageReporter } from '@/backends/agy/accounts/agyAccountUsageReporter';
import {
  readAgyAccountUsageFromStatus,
  type AgyAccountUsageReading,
} from '@/backends/agy/accounts/readAgyAccountUsageFromStatus';
import { hasAgyEffortSuffix, normalizeAgyReasoningEffort } from '@/backends/agy/models/agyModelEffort';
import type { PermissionMode } from '@/api/types';
import {
  notifyDaemonAgyAccountUsage,
  requestDaemonAgyLaunchAccount,
  sendDaemonAgyAccountSession,
} from '@/daemon/controlClient';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import { createOwnTerminalPane, type OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalControls, NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import type { NativeTerminalCliSpec, NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import { isSharedOrNetworkMount } from '@/terminal/statusline/gitInfo';
import { resolveCliStatuslineShellCommand } from '@/terminal/statusline/resolveStatuslineLaunch';
import { logger } from '@/ui/logger';
import { stripNestedSessionDetectionEnv } from '@/utils/processEnv/stripNestedSessionDetectionEnv';
import { openSqliteDatabaseSync, type SqliteDatabaseSync, type SqliteStatementSync } from '@/utils/sqlite/sqliteSync';

import {
  AGY_SILENT_AUTH_GRACE_MS,
  createAgySessionSwitcher,
  type AgyChildPlan,
} from './agyAccountSwitcher';

export { AGY_SILENT_AUTH_GRACE_MS };

/** The file the title command below keeps agy's state in, one per session. */
export const AGY_STATE_FILE_ENV_VAR = 'PIGGERCODE_AGY_STATE_FILE';

/**
 * agy runs its `title` command with `sh -c` whenever what it shows changes, with its state as JSON on
 * stdin (the status line payload: `conversation_id`, `conversation_title`, `agent_state`,
 * `tool_confirmation_pending`, `task_count`, …; agy 1.5.14), and sets the window title from what the
 * command prints. This one prints nothing, so the title stays, and replaces the session's state file
 * whole. `altScreenMode: 'always'` runs agy in the alternate screen (like Claude Code's `tui: 'fullscreen'`)
 * so resizing across desktop and phone clients redraws cleanly instead of rewrapping inline output or getting
 * stuck in tmux `copy-mode`. `--settings` adds both for this session only, over the user's own settings, and
 * never saves them. `sh`, like the tmux every 「终端」 session runs in, makes this macOS and Linux only.
 */
export const AGY_STATE_TITLE_SETTING = {
  type: 'command',
  // Even when the user's own settings turn their title command off.
  enabled: true,
  command: `cd / && PATH=/usr/bin:/bin && cat > "$${AGY_STATE_FILE_ENV_VAR}.$$.tmp" && mv -f "$${AGY_STATE_FILE_ENV_VAR}.$$.tmp" "$${AGY_STATE_FILE_ENV_VAR}"`,
};
const BASE_AGY_SESSION_SETTINGS = {
  altScreenMode: 'always',
  title: AGY_STATE_TITLE_SETTING,
} as const;
const AGY_SESSION_SETTINGS = JSON.stringify(BASE_AGY_SESSION_SETTINGS);

/** How often the state file is read: how late a notification can be, for one small read a second. */
const STATE_READ_INTERVAL_MS = 1_000;

/**
 * The environment agy starts in, with the file its title command keeps its state in.
 * In a shared/network folder, `PWD` and `OLDPWD` are cleared (`PATH` stays untouched): POSIX `/bin/sh` (`dash` and
 * `bash`) stats `$PWD` and `.` before parsing `-c` whenever `PWD` is set, which blocks past agy's 5s statusline/title
 * runner timeout while an SSHFS mount is reconnecting; with `PWD` unset `/bin/sh` reads kernel dentry RAM (`getcwd`).
 */
export function agyLaunchEnv(
  statePath: string,
  options?: Readonly<{ directory?: string | null; isNetworkMount?: (path: string) => boolean }>,
): NodeJS.ProcessEnv {
  const env = stripNestedSessionDetectionEnv(process.env);
  delete env[PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR];
  if (options?.directory && (options.isNetworkMount ?? isSharedOrNetworkMount)(options.directory)) {
    delete env.PWD;
    delete env.OLDPWD;
  }
  env[AGY_STATE_FILE_ENV_VAR] = statePath;
  return env;
}

export type AgyNativeTerminalDeps = Readonly<{
  /** Asks the daemon which login a new session runs on (a boundary: the daemon's control server). */
  requestLaunchAccount: (request: AgyLaunchAccountRequestV1) => Promise<AgyLaunchAccountResponseV1 | Readonly<{ error: string }>>;
  sendAccountSession: (request: AgyAccountSessionRequestV1) => Promise<AgyAccountSessionResponseV1 | Readonly<{ error: string }>>;
  sendUsage: (report: AgyAccountUsageReportV1) => Promise<Readonly<{ error?: string }> | null | undefined>;
  /** The terminal's own tmux pane (a boundary: tmux); null outside tmux. */
  createPane: () => OwnTerminalPane | null;
  /** agy's real home: where its conversations live and a login's files are bound over. */
  realHomeDir: () => string;
  /** Whether the real home joined the logins, so that no session falls back to its own login (agyHomeAdoption.ts). */
  isHomeAdopted: () => Promise<boolean>;
  /** Directory-entry identity (`loginUid`) of an added login when a child starts, and whether that login is still current. */
  readAccountEntry?: (accountId: string) => Promise<string | null>;
  isAccountGone?: (account: Readonly<{ accountId: string; entry?: string | null }>) => Promise<boolean>;
  verifyAccountLaunch?: (target: Readonly<{ accountId: string; accountHomeDir: string | null; accountEntry: string | null }>) => Promise<void>;
  resolveAccountLinkPath?: (accountId: string) => string;
  /** The agy command to run (the managed or installed one). */
  resolveAgy: () => Readonly<{ command: string; args: readonly string[] }>;
  /** Built-in PiggerCode status panel shell command for agy's statusLine setting. */
  resolveStatusLineCommand?: () => Promise<string | null>;
  /** Syncs ~/.gemini/config/rules/piggercode-shared-folders.md on machines with accepted shared-folder computers. */
  syncSharedFoldersRule?: (realHomeDir: string) => Promise<void>;
  /** Whether the session directory sits on a shared or network filesystem. */
  isNetworkMount?: (path: string) => boolean;
}>;

export async function syncAgySharedFoldersRule(params: Readonly<{
  realHomeDir: string;
  resolvePrompt?: () => Promise<string | null>;
}>): Promise<void> {
  const rulePath = join(params.realHomeDir, '.gemini', 'config', 'rules', 'piggercode-shared-folders.md');
  let prompt: string | null;
  if (params.resolvePrompt) {
    prompt = await params.resolvePrompt();
  } else {
    const state = await resolveTerminalSharedFoldersPromptState(params.realHomeDir);
    if (state.status === 'unreadable') return;
    prompt = state.status === 'present' ? state.prompt : null;
  }
  if (!prompt || !prompt.trim()) {
    await rm(rulePath, { force: true }).catch(() => undefined);
    return;
  }
  const desired = `---\ntrigger: always_on\n---\n\n${prompt.trim()}\n`;
  const existing = await readFile(rulePath, 'utf8').catch(() => null);
  if (existing === desired) return;
  await mkdir(dirname(rulePath), { recursive: true });
  const tmpPath = `${rulePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tmpPath, desired, 'utf8');
    await rename(tmpPath, rulePath);
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

const DEFAULT_DEPS: AgyNativeTerminalDeps = {
  requestLaunchAccount: requestDaemonAgyLaunchAccount,
  sendAccountSession: sendDaemonAgyAccountSession,
  sendUsage: notifyDaemonAgyAccountUsage,
  createPane: () => createOwnTerminalPane(),
  realHomeDir: () => homedir(),
  isHomeAdopted: () => isAgyHomeAdopted(resolveAgyAccountsDir()),
  readAccountEntry: (accountId) => readAgyLoginEntry(resolveAgyAccountsDir(), accountId),
  isAccountGone: async ({ accountId, entry }) => {
    if (accountId === AGY_DEFAULT_ACCOUNT_ID) return await isAgyHomeAdopted(resolveAgyAccountsDir());
    const current = await readAgyLoginEntry(resolveAgyAccountsDir(), accountId);
    return current === null || Boolean(entry && current !== entry);
  },
  verifyAccountLaunch: async ({ accountId, accountHomeDir, accountEntry }) => {
    const accountsDir = resolveAgyAccountsDir();
    const currentHome = await realpath(join(accountsDir, accountId)).catch(() => null);
    const currentEntry = await readAgyLoginEntry(accountsDir, accountId);
    if (!currentHome || currentHome !== accountHomeDir || !currentEntry || (accountEntry && currentEntry !== accountEntry)) {
      throw new Error('The chosen Gemini account was removed or replaced before launch.');
    }
  },
  resolveAccountLinkPath: (accountId) => join(resolveAgyAccountsDir(), accountId),
  resolveAgy: () => requireProviderCliLaunchSpec('agy', { processEnv: process.env }),
  resolveStatusLineCommand: () => resolveCliStatuslineShellCommand('agy'),
  syncSharedFoldersRule: (realHomeDir) => syncAgySharedFoldersRule({ realHomeDir }),
};

/**
 * Google's Antigravity CLI as a 「终端」 session: `agy`, or `agy --conversation <id>`, on the login the daemon
 * picks for the model (the default login unless the daemon says another; a daemon that does not answer means
 * the default login, as before logins were chosen), and moved to another login in place when the daemon asks.
 */
function shellQuoteSingle(value: string): string {
  return `'${value.replace(/'/gu, `'\\''`)}'`;
}

function quoteCrossPlatformHookArg(value: string): string {
  if (process.platform === 'win32') {
    return `"${value.replace(/"/gu, '""')}"`;
  }
  return shellQuoteSingle(value);
}

async function materializeAgySessionAuditCustomizations(params: Readonly<{
  stateDir: string;
  cliCommand: string;
  cliArgs: readonly string[];
}>): Promise<void> {
  const agentsDir = join(params.stateDir, '.agents');
  const skillDir = join(agentsDir, 'skills', 'piggercode-audit');
  await mkdir(skillDir, { recursive: true, mode: 0o700 });

  const lastInjectedPath = join(params.stateDir, 'last-audit-injected.txt');
  const hookScriptPath = join(agentsDir, 'piggercode-audit-pre-invocation.mjs');
  const hookScriptSource = [
    "import { existsSync, readFileSync, writeFileSync } from 'node:fs';",
    'if (process.platform !== "win32") { try { process.chdir("/"); } catch {} }',
    `const lastFile = ${JSON.stringify(lastInjectedPath)};`,
    'const promptFile = process.env.PIGGERCODE_AUDIT_PROMPT_FILE ?? "";',
    'const current = promptFile && existsSync(promptFile) ? readFileSync(promptFile, "utf8").trim() : "";',
    'const hadPrevious = existsSync(lastFile);',
    'const previous = hadPrevious ? readFileSync(lastFile, "utf8").trim() : "";',
    'if (current === previous) {',
    '  process.stdout.write("{}\\n");',
    '  process.exit(0);',
    '}',
    'writeFileSync(lastFile, current, { encoding: "utf8", mode: 0o600 });',
    'const message = current.length > 0',
    '  ? current',
    '  : "[PIGGERCODE_AUDIT_MODE=off]\\nAdversarial Audit Discussion is now DISABLED for this session. Handle requests directly without invoking session audit commands.";',
    'process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: message } }] }) + "\\n");',
    '',
  ].join('\n');
  await writeFile(hookScriptPath, hookScriptSource, { encoding: 'utf8', mode: 0o600 });

  const hookCommand = `${quoteCrossPlatformHookArg(params.cliCommand)} ${quoteCrossPlatformHookArg(hookScriptPath)}`;

  await writeFile(
    join(agentsDir, 'hooks.json'),
    JSON.stringify(
      {
        'piggercode-audit': {
          PreInvocation: [{ type: 'command', command: hookCommand }],
        },
      },
      null,
      2,
    ),
    { encoding: 'utf8', mode: 0o600 },
  );

  const cliPrefix = [params.cliCommand, ...params.cliArgs].map(shellQuoteSingle).join(' ');
  const skillMarkdown = [
    '---',
    'name: piggercode-audit',
    'description: Run PiggerCode multi-model adversarial audit discussion before non-trivial repository edits when session audit mode is enabled.',
    '---',
    '',
    '# PiggerCode Adversarial Audit Discussion',
    '',
    'Invoke the session audit coordinator via shell commands (uses `$PIGGERCODE_AUDIT_ENDPOINT_URL` in your environment):',
    '',
    `- Start (auto-classify tier="standard"|"high"): \`${cliPrefix} session audit start --input-json '<json>' --json\``,
    `- Wait (<=45s per poll): \`${cliPrefix} session audit wait --input-json '<json>' --json\``,
    `- Reply (revise / defend with path+lines / ask_user): \`${cliPrefix} session audit reply --input-json '<json>' --json\``,
    `- Status (read-only): \`${cliPrefix} session audit status --input-json '{}' --json\``,
    `- Acknowledge human directive: \`${cliPrefix} session audit ack --input-json '<json>' --json\``,
  ].join('\n');
  await writeFile(join(skillDir, 'SKILL.md'), skillMarkdown, {
    encoding: 'utf8',
    mode: 0o600,
  });
}

export function createAgyNativeTerminal(deps: AgyNativeTerminalDeps = DEFAULT_DEPS): NativeTerminalProvider {
  return {
    flavor: 'agy',
    name: 'Antigravity',
    logPrefix: '[agy-terminal]',
    planLaunch: async ({ directory, resumeId, firstPrompt, controls, agyAccountAssignment, audit, rotateAuditWiring }) => {
      const runnerKey = randomUUID();
      const resume = resumeId?.trim() || null;
      const isNetworkMount = deps.isNetworkMount ?? isSharedOrNetworkMount;
      const onNetworkMount = Boolean(directory && isNetworkMount(directory));
      // Once the real home joined the logins, its own login is no fallback: it may be one the person removed.
      const homeAdopted = await deps.isHomeAdopted();
      const fallbackAccount = homeAdopted ? null : { accountId: AGY_DEFAULT_ACCOUNT_ID, homeDir: null };
      let refusal: string | null = null;
      const chooseAccount = async (
        modelId: string | null,
      ): Promise<Readonly<{ accountId: string; homeDir: string | null; entry?: string | null }> | null> => {
        const choice = await deps.requestLaunchAccount({
          runnerKey,
          modelId,
          ...(agyAccountAssignment ? { assignment: agyAccountAssignment } : {}),
        });
        if ('ok' in choice && choice.ok) {
          if (choice.accountId === AGY_DEFAULT_ACCOUNT_ID && (homeAdopted || await deps.isHomeAdopted())) {
            refusal = 'no_usable_login';
            logger.infoFile('[agy-terminal] Refused default agy login after the real home joined the logins');
            return null;
          }
          for (const login of choice.unavailable) {
            logger.infoFile('[agy-terminal] An agy login was left out of the choice', { accountId: login.accountId, reason: login.reason });
          }
          const entry = choice.accountEntry ?? (await deps.readAccountEntry?.(choice.accountId).catch(() => null)) ?? null;
          return { accountId: choice.accountId, homeDir: choice.accountHomeDir, ...(entry ? { entry } : {}) };
        }
        refusal = 'ok' in choice ? choice.errorCode : 'daemon_unreachable';
        logger.infoFile(fallbackAccount
          ? '[agy-terminal] The daemon did not choose an agy login: starting on the default login'
          : '[agy-terminal] No agy login can be chosen', { reason: 'ok' in choice ? choice.errorCode : choice.error });
        return fallbackAccount;
      };
      const account = await chooseAccount(controls.modelId?.trim() || null);
      if (!account) throw new Error(noLoginMessage(refusal));
      const statusLineCommand = (await deps.resolveStatusLineCommand?.()) ?? null;
      const pane = deps.createPane();
      const buildChild = (plan: AgyChildPlan): NativeTerminalCliSpec => {
        const launch = planAgyNativeTerminalLaunch({
          resumeConversationId: plan.conversationId,
          firstPrompt: plan.firstPrompt,
          controls,
          statusLineCommand,
        });
        const agy = deps.resolveAgy();
        // Made right before agy starts, private to the user: the state names the account and the folder.
        const stateDir = join(tmpdir(), `piggercode-agy-${randomUUID()}`);
        const statePath = join(stateDir, 'state.json');
        const extraDirArgs = audit ? [`--add-dir=${stateDir}`] : [];
        const cli = { command: agy.command, args: [...agy.args, ...extraDirArgs, ...launch.args] };
        const env = agyLaunchEnv(statePath, { directory, isNetworkMount });
        if (audit) {
          env.PIGGERCODE_AUDIT_PROMPT_FILE = audit.promptFilePath;
          env.PIGGERCODE_AUDIT_ENDPOINT_URL = audit.httpAuditUrl;
        }
        if (plan.accountHomeDir) {
          env[AGY_FORCE_FILE_TOKEN_STORAGE_ENV_VAR] = '1';
          delete env.DBUS_SESSION_BUS_ADDRESS;
        } else {
          delete env[AGY_FORCE_FILE_TOKEN_STORAGE_ENV_VAR];
        }
        if (plan.accountHomeDir && deps.resolveAccountLinkPath) {
          env[AGY_LOGIN_LINK_ENV_VAR] = deps.resolveAccountLinkPath(plan.accountId);
        } else {
          delete env[AGY_LOGIN_LINK_ENV_VAR];
        }
        if (plan.accountHomeDir && plan.accountEntry) {
          env[AGY_LOGIN_UID_ENV_VAR] = plan.accountEntry;
        } else {
          delete env[AGY_LOGIN_UID_ENV_VAR];
        }
        const checkTargetCurrent = async () => {
          if (plan.accountId === AGY_DEFAULT_ACCOUNT_ID) {
            if (homeAdopted || await deps.isHomeAdopted()) {
              throw new Error(noLoginMessage('no_usable_login'));
            }
            return;
          }
          await deps.verifyAccountLaunch?.({
            accountId: plan.accountId,
            accountHomeDir: plan.accountHomeDir,
            accountEntry: plan.accountEntry ?? null,
          });
        };
        return {
          cli: plan.accountHomeDir
            ? wrapAgyLaunchInLoginNamespace({
                accountHomeDir: plan.accountHomeDir,
                cli,
                ...(onNetworkMount ? { stripPwd: true } : {}),
              })
            : cli,
          env,
          beforeStart: async () => {
            await checkTargetCurrent();
            await mkdir(stateDir, { mode: 0o700 });
            if (audit) {
              const childAudit = plan.childEpoch > 1 && rotateAuditWiring ? await rotateAuditWiring() : audit;
              env.PIGGERCODE_AUDIT_PROMPT_FILE = childAudit.promptFilePath;
              env.PIGGERCODE_AUDIT_ENDPOINT_URL = childAudit.httpAuditUrl;
              await materializeAgySessionAuditCustomizations({
                stateDir,
                cliCommand: childAudit.cliCommand,
                cliArgs: childAudit.cliArgs,
              });
            }
            const realHome = deps.realHomeDir();
            if (plan.accountHomeDir) await prepareAgyLoginMountPoints(realHome);
            await deps.syncSharedFoldersRule?.(realHome).catch((error) => {
              logger.debug('[agy-terminal] Could not sync shared-folders rule', error);
            });
          },
          beforeSpawn: checkTargetCurrent,
          follow: ({ session, reportActivity, reportStarted }) => {
            const stop = followAgyConversation({
              session,
              statePath,
              conversationIndexPath: agyConversationIndexPath(),
              initialConversationId: launch.conversationId,
              reportActivity,
              reportAccountUsage: createAgyAccountUsageReporter({
                send: (report) => deps.sendUsage({
                  ...report,
                  accountId: plan.accountId,
                  ...(plan.accountEntry ? { accountEntry: plan.accountEntry } : {}),
                  runnerKey,
                  childEpoch: plan.childEpoch,
                }),
              }),
              onState: plan.hooks.onState,
              onAuthenticating: plan.hooks.onAuthenticating,
              authenticatingCounts: plan.accountId === AGY_DEFAULT_ACCOUNT_ID,
              onStarted: () => {
                reportStarted();
                plan.hooks.onStarted();
              },
            });
            return async () => {
              await stop();
              // The state file goes with the process: a late write of the old one can never be read as the new one's.
              await rm(stateDir, { recursive: true, force: true });
            };
          },
        };
      };
      const { switcher, firstChildHooks } = createAgySessionSwitcher({
        runnerKey,
        launchModelId: controls.modelId,
        initialAccount: account,
        initialConversationId: resume,
        initialFirstPrompt: firstPrompt,
        initialAssignment: agyAccountAssignment ?? null,
        chooseAccount,
        fallbackAccount,
        ...(deps.isAccountGone ? { isAccountGone: deps.isAccountGone } : {}),
        sendToDaemon: deps.sendAccountSession,
        pane,
        buildChild,
      });
      const first = buildChild({
        accountId: account.accountId,
        accountHomeDir: account.homeDir,
        ...(account.entry ? { accountEntry: account.entry } : {}),
        conversationId: resume,
        firstPrompt,
        childEpoch: 1,
        hooks: firstChildHooks,
      });
      return {
        ...first,
        metadata: {
          ...(resume ? { agySessionId: resume } : {}),
          ...(agyAccountAssignment ? { agyAccountAssignmentV1: agyAccountAssignment } : {}),
        },
        switcher,
      };
    },
  };
}

export const agyNativeTerminal: NativeTerminalProvider = createAgyNativeTerminal();

/** Why a session could not start on any login, once the real home joined the logins (nothing to fall back to). */
function noLoginMessage(refusal: string | null): string {
  if (refusal === 'daemon_unreachable') {
    return 'The PiggerCode daemon did not answer, so no Gemini account could be chosen for this session.';
  }
  if (refusal === 'namespace_unavailable') {
    return 'Gemini accounts cannot run on this machine any more: it no longer allows the user namespace they run in.';
  }
  return `No Gemini account can run this session (${refusal ?? 'no_usable_login'}). Add or sign in an account under Accounts & usage.`;
}

export function planAgyNativeTerminalLaunch(params: Readonly<{
  resumeConversationId: string | null;
  /**
   * Typed in the new-session screen, sent as the first prompt of the new or reopened conversation; a flag's
   * `=` value, so text that starts with a dash stays text.
   */
  firstPrompt: string | null;
  controls: NativeTerminalControls;
  statusLineCommand?: string | null;
}>): Readonly<{ conversationId: string | null; args: string[] }> {
  const rawModelId = params.controls.modelId?.trim() ?? '';
  const modelId = rawModelId && rawModelId !== 'default' ? rawModelId : '';
  const reasoningEffort = modelId && !hasAgyEffortSuffix(modelId)
    ? normalizeAgyReasoningEffort(
      readSpawnConfigOptionOverrideValue(params.controls.configOptionOverrides, 'reasoning_effort'),
    )
    : null;
  const resume = params.resumeConversationId?.trim() ?? '';
  const sessionSettings = params.statusLineCommand
    ? JSON.stringify({
        ...BASE_AGY_SESSION_SETTINGS,
        statusLine: {
          type: 'command',
          enabled: true,
          stack_with_default: false,
          command: params.statusLineCommand,
        },
      })
    : AGY_SESSION_SETTINGS;
  // agy 1.5.14 takes `--conversation` and `--prompt-interactive` together; a conversation it cannot find
  // gets a warning and a new conversation with the prompt.
  const args = [
    `--settings=${sessionSettings}`,
    ...(modelId ? [`--model=${modelId}`] : []),
    ...(reasoningEffort ? [`--effort=${reasoningEffort}`] : []),
    ...agyPermissionArgs(params.controls.permissionMode ?? 'default'),
    ...(resume ? [`--conversation=${resume}`] : []),
    ...(params.firstPrompt ? [`--prompt-interactive=${params.firstPrompt}`] : []),
  ];
  return { conversationId: resume || null, args };
}

/**
 * The new-session screen's permission choice as agy's execution mode (agy 1.5.14): `default` leaves the
 * user's own agy setting in charge; read-only plans first (`plan`); safe-yolo approves workspace edits
 * and safe commands (`auto`, which agy turns into its default mode where it is not available); yolo
 * approves every tool.
 */
function agyPermissionArgs(mode: PermissionMode): string[] {
  switch (normalizePermissionModeForAgent({ agentId: 'agy', mode })) {
    case 'read-only':
    case 'plan':
      return ['--mode=plan'];
    case 'safe-yolo':
      return ['--mode=auto'];
    case 'yolo':
      return ['--dangerously-skip-permissions'];
    default:
      return [];
  }
}

const AGY_WORKING_STATES = new Set(['working', 'tool_use']);

/**
 * What agy's state says it shows; null for a state this cannot read or does not know (starting up,
 * signing in, an error, and `reviewing`, whose meaning agy does not document).
 */
export function readAgyActivity(state: unknown): NativeTerminalActivity | null {
  if (!state || typeof state !== 'object') return null;
  const { agent_state: agentState, tool_confirmation_pending: confirmationPending, task_count: taskCount } =
    state as { agent_state?: unknown; tool_confirmation_pending?: unknown; task_count?: unknown };
  if (confirmationPending === true) return { kind: 'waiting', on: 'permission' };
  if (typeof agentState === 'string' && AGY_WORKING_STATES.has(agentState)) return { kind: 'working' };
  if (agentState !== 'idle') return null;
  return typeof taskCount === 'number' && taskCount > 0 ? { kind: 'idle', background: true } : { kind: 'idle' };
}

/** What agy's state says besides its activity (agy 1.5.18's status payload). */
export type AgyStateFields = Readonly<{
  conversationId: string | null;
  /**
   * The model agy shows, when its payload names one (`model`, as an id or an object with one). The payload agy
   * 1.5.18 was seen to write has no model field; then the model of the launch stands.
   */
  modelId: string | null;
  activity: NativeTerminalActivity | null;
  /** agy's `agent_state` (`initializing`, `authenticating`, `idle`, `working`, …). */
  agentState: string | null;
}>;

export function readAgyStateFields(state: unknown): AgyStateFields {
  const fields = state && typeof state === 'object' ? state as Record<string, unknown> : {};
  const conversationId = typeof fields.conversation_id === 'string' ? fields.conversation_id.trim() : '';
  const model = fields.model;
  const modelId = typeof model === 'string'
    ? model.trim()
    : model && typeof model === 'object' && typeof (model as { id?: unknown }).id === 'string'
      ? (model as { id: string }).id.trim()
      : '';
  const agentState = typeof fields.agent_state === 'string' ? fields.agent_state : null;
  return { conversationId: conversationId || null, modelId: modelId || null, activity: readAgyActivity(state), agentState };
}

/**
 * agy's own index of its conversations. The title agy gives a conversation lives only here: its state's
 * `conversation_title` carries a title the user set (`/rename`, which also lands here) and nothing else
 * (agy 1.5.14).
 */
export function agyConversationIndexPath(homeDir: string = homedir()): string {
  return join(homeDir, '.gemini', 'antigravity-cli', 'conversation_summaries.db');
}

/**
 * Reads conversation titles from agy's index, read-only (agy writes it in WAL mode, so reading never holds
 * agy up). Null while a conversation has no title, and while the index cannot be read (not there yet, or an
 * agy that keeps it differently), which is logged once per distinct error.
 */
function createAgyConversationTitleReader(indexPath: string): Readonly<{
  read: (conversationId: string) => string | null;
  close: () => void;
}> {
  let database: SqliteDatabaseSync | null = null;
  let statement: SqliteStatementSync | null = null;
  let lastError: string | null = null;
  const close = (): void => {
    try {
      database?.close();
    } catch {
      // Closing a handle that failed is nothing to report.
    }
    database = null;
    statement = null;
  };
  return {
    read: (conversationId) => {
      try {
        database ??= openSqliteDatabaseSync(indexPath, { readOnly: true });
        statement ??= database.prepare('SELECT title FROM conversation_summaries WHERE conversation_id = ?');
        const row = statement.get(conversationId);
        lastError = null;
        const title = row && typeof row === 'object' ? (row as { title?: unknown }).title : null;
        return typeof title === 'string' && title.trim() ? title.trim() : null;
      } catch (error) {
        close();
        const message = error instanceof Error ? error.message : String(error);
        if (message !== lastError) {
          lastError = message;
          logger.infoFile('[agy-terminal] Could not read conversation titles from the agy index', { indexPath, message });
        }
        return null;
      }
    },
    close,
  };
}

/**
 * Records which conversation the terminal's agy shows (`agySessionId`, so reopening resumes it), names
 * the session after it, and reports what agy shows, all from the state its title command keeps (one
 * file per session, so two terminals in one folder never take each other's conversation). Conversation
 * switches inside the terminal (`/clear`, `/resume`) and renames come through the same state. Returns how
 * to stop; stopping reads the state once more, so a switch in agy's last second is still recorded.
 */
export function followAgyConversation(params: Readonly<{
  session: NativeTerminalSessionClient;
  statePath: string;
  /** agy's conversation index, where the titles it gives conversations live (`agyConversationIndexPath`). */
  conversationIndexPath: string;
  /** The conversation the terminal reopened, already recorded on the session. */
  initialConversationId: string | null;
  reportActivity?: (activity: NativeTerminalActivity) => void;
  /** Gets the account's limits each time agy writes them. */
  reportAccountUsage?: (reading: AgyAccountUsageReading) => void;
  /** Gets what agy's state says each time agy writes it. */
  onState?: (fields: AgyStateFields) => void;
  /**
   * Called once, when agy first writes a state past `initializing` (and past `authenticating`, unless
   * `authenticatingCounts`): it started. A login that has to be signed in shows `authenticating` and never starts.
   */
  onStarted?: () => void;
  /** Called once when agy shows its sign-in screen (`authenticating`) and that does not count as started. */
  onAuthenticating?: () => void;
  /** The default login is the owner's own: its sign-in screen is theirs to use, and counts as started. */
  authenticatingCounts?: boolean;
  /** How long silent startup authentication may stay in `authenticating` before counting as signed out. */
  authenticatingGraceMs?: number;
  now?: () => number;
  /** Reads the state file (the file system; replaced in tests). */
  readState?: (path: string) => Promise<string>;
  intervalMs?: number;
}>): () => Promise<void> {
  const { session } = params;
  const nowFn = params.now ?? Date.now;
  const authenticatingGraceMs = params.authenticatingGraceMs ?? AGY_SILENT_AUTH_GRACE_MS;
  const readState = params.readState ?? ((path: string) => readFile(path, 'utf8'));
  const titles = createAgyConversationTitleReader(params.conversationIndexPath);
  // From agy's newest whole state: its conversation and a title the user set there.
  let stateConversationId: string | null = null;
  let stateTitle: string | null = null;
  // What agy shows, and what the session has recorded. Writes run beside the reads, one at a time, so a
  // slow relay never holds up what agy shows; a write the relay rejected is tried again after the next read.
  let shown: Readonly<{ conversationId: string; title: string | null }> | null = null;
  let recordedConversationId = params.initialConversationId;
  let recordedTitle: string | null = null;
  let writing: Promise<void> | null = null;
  let lastRaw: string | null = null;
  let unknownReported = false;
  let startedReported = false;
  let authenticatingReported = false;
  let currentAgentState: string | null = null;
  let authenticatingSinceMs: number | null = null;
  let stopped = false;

  const checkAuthenticating = (report: boolean): void => {
    if (
      !report
      || startedReported
      || authenticatingReported
      || currentAgentState !== 'authenticating'
      || params.authenticatingCounts
      || authenticatingSinceMs === null
    ) {
      return;
    }
    if (nowFn() - authenticatingSinceMs >= authenticatingGraceMs) {
      authenticatingReported = true;
      params.onAuthenticating?.();
    }
  };
  const reportUnknown = (): void => {
    if (unknownReported) return;
    unknownReported = true;
    params.reportActivity?.({ kind: 'unknown' });
  };

  const write = async (target: NonNullable<typeof shown>): Promise<void> => {
    if (target.conversationId !== recordedConversationId) {
      await session.updateMetadata((metadata) => ({ ...metadata, agySessionId: target.conversationId }));
      recordedConversationId = target.conversationId;
      recordedTitle = null;
    }
    const title = target.title;
    if (title && title !== recordedTitle) {
      await session.updateMetadata((metadata) => applyProviderSessionInfoUpdate({
        metadata,
        provider: 'agy',
        sessionId: target.conversationId,
        observedAt: Date.now(),
        update: { title },
        titlePolicy: 'follow',
      }));
      recordedTitle = title;
    }
  };
  const unrecorded = (): NonNullable<typeof shown> | null => {
    const target = shown;
    if (!target) return null;
    if (target.conversationId === recordedConversationId && (!target.title || target.title === recordedTitle)) return null;
    return target;
  };
  const recordShown = (): void => {
    const target = unrecorded();
    if (writing || !target) return;
    writing = write(target)
      .catch((error) => {
        logger.debug('[agy-terminal] Could not record the agy conversation', error);
      })
      .finally(() => {
        writing = null;
      });
  };

  /** `report`: tell what agy shows; `record`: start writing what changed. */
  const read = async ({ report, record }: Readonly<{ report: boolean; record: boolean }>): Promise<void> => {
    let raw: string;
    try {
      raw = await readState(params.statePath);
    } catch (error) {
      // agy writes it once it shows its first screen.
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.infoFile('[agy-terminal] Could not read the agy state', serializeAxiosErrorForLog(error));
      }
      lastRaw = null;
      if (report) reportUnknown();
      return;
    }
    if (raw !== lastRaw) {
      let state: unknown;
      try {
        state = JSON.parse(raw);
      } catch {
        // Not a whole state (agy replaces the file, so this is another program's or a broken write).
        lastRaw = null;
        if (report) reportUnknown();
        return;
      }
      lastRaw = raw;
      const stateFields = readAgyStateFields(state);
      currentAgentState = stateFields.agentState;
      if (!startedReported) {
        if (stateFields.agentState === 'authenticating' && !params.authenticatingCounts) {
          authenticatingSinceMs ??= nowFn();
        } else if (stateFields.agentState !== 'initializing') {
          authenticatingSinceMs = null;
          startedReported = true;
          params.onStarted?.();
        }
      }
      checkAuthenticating(report);
      params.onState?.(stateFields);
      const accountUsage = readAgyAccountUsageFromStatus(state);
      if (accountUsage) params.reportAccountUsage?.(accountUsage);
      const activity = readAgyActivity(state);
      if (report && activity) {
        unknownReported = false;
        params.reportActivity?.(activity);
      } else if (report) {
        reportUnknown();
      }
      const fields = state && typeof state === 'object' ? state as Record<string, unknown> : {};
      // Empty only while agy signs in: it opens a conversation as it starts, before any prompt.
      const conversationId = typeof fields.conversation_id === 'string' ? fields.conversation_id.trim() : '';
      if (conversationId) {
        stateConversationId = conversationId;
        const title = typeof fields.conversation_title === 'string' ? fields.conversation_title.trim() : '';
        stateTitle = title || null;
      }
    } else {
      checkAuthenticating(report);
    }
    if (stateConversationId) {
      // agy names a conversation some seconds after its first turn, with no state change to tell: ask its
      // index at every read.
      shown = { conversationId: stateConversationId, title: titles.read(stateConversationId) ?? stateTitle };
    }
    if (record) recordShown();
  };

  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const schedule = (delayMs: number) => {
    timer = setTimeout(() => {
      running = read({ report: true, record: true })
        .catch((error) => {
          logger.debug('[agy-terminal] Could not follow the agy conversation', error);
        })
        .finally(() => {
          running = null;
          if (!stopped) schedule(params.intervalMs ?? STATE_READ_INTERVAL_MS);
        });
    }, delayMs);
    timer.unref?.();
  };
  schedule(0);

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await running;
    // agy has quit (or is being stopped): what it showed last is recorded, after any older write ends, with
    // one more try if the relay rejects it; what it shows is no longer reported.
    await read({ report: false, record: false }).catch((error) => {
      logger.debug('[agy-terminal] Could not read the last agy state', error);
    });
    await writing;
    for (let tries = 0; tries < 2 && unrecorded(); tries += 1) {
      recordShown();
      await writing;
    }
    titles.close();
  };
}
