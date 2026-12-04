import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { TerminalControlCapture } from '@piggercode/agents';
import type { TerminalRuntimeAccountSelectionV1 } from '@piggercode/protocol';

import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import { resolveClaudeReportedEffortLevels } from '@/backends/claude/models/claudeModelEffortLevelsTracker';
import { resolveClaudeHelpProbeTimeoutMs } from '@/backends/claude/sessionControls/probeClaudeInstalledRuntimeCapabilities';
import { resolveTerminalSharedFoldersPrompt } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv';
import { resolveClaudeSessionEnvOverlay } from '@/backends/claude/spawn/resolveClaudeSessionEnvOverlay';
import { parseClaudeScreenState, type ClaudeScreenState } from '@/backends/claude/unifiedTerminal/tuiControls/screenState';
import { getProjectPath } from '@/backends/claude/utils/path';
import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';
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
import { startFileWatcher } from '@/integrations/watcher/startFileWatcher';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { createOwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import type { NativeTerminalCliSpec, NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from '@/terminal/nativeTerminal/terminalConnectedAccountSwitcher';
import { resolveCliStatuslineShellCommand } from '@/terminal/statusline/resolveStatuslineLaunch';
import { logger } from '@/ui/logger';

import {
  planClaudeNativeTerminalLaunch,
  resolveClaudeNativeTerminalModelId,
  type ClaudeReportedEffortLevels,
} from './claudeNativeTerminalLaunch';
import { claudeSessionStatusPath, followClaudeSessionStatus } from './claudeSessionStatusFollower';
import { readClaudeLastReplyChoices } from './claudeTranscriptReplyChoices';
import { createClaudeTranscriptTitleFollower } from './claudeTranscriptTitleFollower';

const CLAUDE_SUBSCRIPTION_STRIPPED_ENV_KEYS = [
  'ANTHROPIC_BASE_URL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const;

export function hasAnyClaudeNonLimitDialog(state: ClaudeScreenState): boolean {
  return (
    state.switchModelDialogVisible
    || state.resumeChoiceDialogVisible
    || state.safeguardPauseDialogVisible
    || state.effortChangeDialogVisible
    || state.unrecognizedConfirmationDialogVisible
    || state.trustFolderPromptVisible
    || state.permissionPromptVisible
    || state.permissionEditorOpen
  );
}

const CLAUDE_LIMIT_NOTICE_RE = /(?:you(?:'ve| have)\s+hit\s+your\s+limit|claude\s+usage\s+limit\s+reached|rate\s+limit\s+(?:reached|exceeded)|resets\s+\d{1,2}(?::\d{2})?\s*(?:am|pm))/i;

export function inspectClaudeTerminalScreen(capture: TerminalControlCapture): TerminalScreenInspection {
  const raw = capture.styledText || capture.text;
  const state = parseClaudeScreenState(raw, { cursor: capture.cursor });
  const nonLimitDialog = hasAnyClaudeNonLimitDialog(state);
  const hasDraft = state.userDraftPresent
    || (state.composerContent !== null && state.composerContent !== '')
    || state.shellComposerContent !== null;
  const nonLimitOverlayOpen = nonLimitDialog
    || state.slashPickerOpen
    || state.queuedMessageBannerVisible
    || state.selectionListVisible
    || hasDraft;

  let composer: TerminalScreenInspection['composer'] = 'unknown';
  if (hasDraft) {
    composer = 'draft';
  } else if (
    !nonLimitOverlayOpen
    && !state.usageLimitDialogVisible
    && !state.generating
    && (
      (state.inputBoxInteractive && state.composerContent === '')
      || (state.usageLimitWaitVisible && (state.composerContent === '' || state.composerContent === null))
    )
  ) {
    composer = 'empty';
  }

  const limitNotices: string[] = [];
  if (state.usageLimitDialogVisible || state.usageLimitWaitVisible) {
    limitNotices.push('claude_usage_limit_state');
  }
  for (const line of state.text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && CLAUDE_LIMIT_NOTICE_RE.test(trimmed)) {
      limitNotices.push(trimmed);
    }
  }

  return {
    composer,
    limitDialogOpen: state.usageLimitDialogVisible,
    passiveLimitWait: Boolean(
      state.usageLimitWaitVisible
      && !state.generating
      && !nonLimitOverlayOpen
      && !state.usageLimitDialogVisible,
    ),
    nonLimitOverlayOpen,
    limitNotices,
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

/** Native Claude Code as a 「终端」 session: `claude` with the conversation to open and the screen's choices. */
export const claudeNativeTerminal: NativeTerminalProvider = {
  flavor: 'claude',
  name: 'Claude Code',
  logPrefix: '[claude-terminal]',
  planLaunch: async ({ directory, resumeId, firstPrompt, controls, terminalAccountAssignment, audit, rotateAuditWiring, getAccountSettings }) => {
    const { ambientBaseEnv, initialPreparedEnv, initialSelection } = captureInitialConnectedEnv(process.env);
    const claude = requireProviderCliLaunchSpec('claude', { processEnv: ambientBaseEnv });
    const statusLineCommand = await resolveCliStatuslineShellCommand('claude');
    const sharedFoldersPrompt = await resolveTerminalSharedFoldersPrompt();
    const pane = createOwnTerminalPane();
    let activeChildEnv: NodeJS.ProcessEnv = { ...ambientBaseEnv, ...initialPreparedEnv };

    const buildChild = async (plan: TerminalChildPlan): Promise<NativeTerminalCliSpec> => {
      const childAudit = plan.childEpoch > 1 && rotateAuditWiring ? await rotateAuditWiring() : audit;
      const composedInputEnv: NodeJS.ProcessEnv = { ...ambientBaseEnv, ...plan.preparedEnv };
      const env = claudeNativeTerminalEnv({ baseEnv: composedInputEnv, directory });
      if (childAudit) {
        env.PIGGERCODE_AUDIT_PROMPT_FILE = childAudit.promptFilePath;
        env.PIGGERCODE_AUDIT_ENDPOINT_URL = childAudit.httpAuditUrl;
      }
      activeChildEnv = env;
      const claudeConfigDir = resolveConfiguredClaudeConfigDir({ env });
      const projectDir = getProjectPath(directory, claudeConfigDir);
      const transcriptOf = (claudeSessionId: string) => join(projectDir, `${claudeSessionId}.jsonl`);
      const resumeCandidate = plan.conversationId?.trim() || null;
      const resumeTranscript = resumeCandidate ? transcriptOf(resumeCandidate) : null;
      const lastReplyChoices = resumeTranscript && existsSync(resumeTranscript)
        ? await readClaudeLastReplyChoices(resumeTranscript)
        : null;
      const launch = planClaudeNativeTerminalLaunch({
        resumeClaudeSessionId: resumeCandidate,
        firstPrompt: plan.firstPrompt,
        controls,
        transcriptExists: (claudeSessionId) => existsSync(transcriptOf(claudeSessionId)),
        lastReplyChoices,
        reportedEffortLevels: await resolveClaudeNativeTerminalReportedEffortLevels({
          modelId: resolveClaudeNativeTerminalModelId({ controls, lastReplyChoices }),
          env,
          accountSettings: getAccountSettings?.() ?? null,
        }),
        newClaudeSessionId: randomUUID,
        statusLineCommand,
        appendSystemPrompt: sharedFoldersPrompt,
        ...(childAudit ? { audit: childAudit } : {}),
      });
      plan.hooks.onConversationId?.(launch.claudeSessionId);
      const transcriptPath = transcriptOf(launch.claudeSessionId);

      return {
        cli: { command: claude.command, args: [...claude.args, ...launch.args] },
        env,
        beforeStart: async () => {
          await mkdir(projectDir, { recursive: true }).catch((error) => {
            logger.debug('[claude-terminal] Could not create the Claude project folder', error);
          });
        },
        ...(plan.commitBeforeSpawn ? { beforeSpawn: plan.commitBeforeSpawn } : {}),
        follow: ({ session, childPid, reportActivity, reportStarted }) => {
          plan.hooks.onChildPid?.(childPid);
          const stopTitle = followClaudeTitle({ session, transcriptPath, claudeSessionId: launch.claudeSessionId });
          const stopStatus = childPid === null ? null : followClaudeSessionStatus({
            statusPath: claudeSessionStatusPath(claudeConfigDir, childPid),
            reportActivity: (activity) => {
              reportActivity(activity);
              plan.hooks.onActivity(activity);
            },
            reportStarted: () => {
              reportStarted();
              plan.hooks.onStarted();
            },
          });
          return async () => {
            await Promise.all([stopTitle(), stopStatus?.()]);
          };
        },
      };
    };

    const initialClaudeSessionId = resumeId?.trim() || randomUUID();
    const { switcher, firstChildHooks } = createTerminalConnectedAccountSwitcher({
      agentId: 'claude',
      cwd: directory,
      initialSelection,
      initialConversationId: initialClaudeSessionId,
      initialAssignment: terminalAccountAssignment ?? null,
      pane,
      inspectScreen: inspectClaudeTerminalScreen,
      doesTranscriptExist: (_selection, conversationId) => {
        if (!conversationId) return false;
        const claudeConfigDir = resolveConfiguredClaudeConfigDir({ env: activeChildEnv });
        return existsSync(join(getProjectPath(directory, claudeConfigDir), `${conversationId}.jsonl`));
      },
      requireConversationForAutoSwitch: false,
      sendToDaemon: sendDaemonTerminalAccountSession,
      buildChild,
    });

    const first = await buildChild({
      selection: initialSelection,
      preparedEnv: initialPreparedEnv,
      conversationId: initialClaudeSessionId,
      firstPrompt,
      childEpoch: 1,
      hooks: firstChildHooks,
    });

    return {
      ...first,
      metadata: {
        claudeSessionId: initialClaudeSessionId,
        ...(terminalAccountAssignment ? { terminalAccountAssignmentV1: terminalAccountAssignment } : {}),
      },
      switcher,
    };
  },
};

/**
 * The effort tiers the Anthropic Models API reports for the model a terminal runs, looked up as chat
 * sessions do (`resolveClaudeReportedEffortLevels`) but with the environment `claude` itself gets, so
 * the lookup uses its account. A model PiggerCode does not list then starts at its chosen thinking
 * level, with Ultracode when chosen. Its tiers are empty, and it starts without either as before,
 * when the account turned model lookups off (no request is made) or the lookup cannot place it
 * (the catalog logs a failed fetch). Null for a listed model or no model.
 */
export async function resolveClaudeNativeTerminalReportedEffortLevels(params: Readonly<{
  modelId: string | null;
  env: NodeJS.ProcessEnv;
  accountSettings: Readonly<Record<string, unknown>> | null;
}>): Promise<ClaudeReportedEffortLevels | null> {
  const { modelId } = params;
  if (!modelId) return null;
  const levels = await resolveClaudeReportedEffortLevels({
    modelId,
    timeoutMs: resolveClaudeHelpProbeTimeoutMs(),
    accountSettings: params.accountSettings,
    processEnv: params.env,
  });
  return levels ? { modelId, levels } : null;
}

/**
 * Claude Code's environment in a terminal: the user's own, plus what chat sessions get for the folder
 * (`resolveClaudeSessionEnvOverlay`): in a folder another computer shares here, no `git status` before
 * the first answer, which reads the whole repository over the connection and takes minutes.
 */
export function claudeNativeTerminalEnv(params: Readonly<{
  baseEnv: NodeJS.ProcessEnv;
  directory: string;
  inSharedFolder?: (path: string) => boolean;
}>): NodeJS.ProcessEnv {
  const isSubscriptionAccount = findConnectedServiceChildSelection(params.baseEnv, 'claude-subscription') !== null;
  const prepared = prepareClaudeSubprocessEnv({
    baseEnv: params.baseEnv,
    envOverlay: resolveClaudeSessionEnvOverlay({
      cwd: params.directory,
      baseEnv: params.baseEnv,
      ...(params.inSharedFolder ? { inSharedFolder: params.inSharedFolder } : {}),
    }),
  });
  if (isSubscriptionAccount) {
    for (const key of CLAUDE_SUBSCRIPTION_STRIPPED_ENV_KEYS) {
      delete prepared[key];
    }
  }
  return prepared;
}

/** Names the session after the title Claude gives the conversation (a `/rename` wins). */
export function followClaudeTitle(params: Readonly<{
  session: NativeTerminalSessionClient;
  transcriptPath: string;
  claudeSessionId: string;
}>): () => Promise<void> {
  const follower = createClaudeTranscriptTitleFollower(params.transcriptPath);
  let reading = false;
  let readAgain = false;
  // A title the relay did not take (it was away) is written again with Claude's next change.
  let unrecordedTitle: string | null = null;
  const read = async (): Promise<void> => {
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    try {
      do {
        readAgain = false;
        try {
          const title = (await follower.readChanges()) ?? unrecordedTitle;
          if (title) {
            unrecordedTitle = title;
            await params.session.updateMetadata((metadata) => applyProviderSessionInfoUpdate({
              metadata,
              provider: 'claude',
              sessionId: params.claudeSessionId,
              observedAt: Date.now(),
              update: { title },
              titlePolicy: 'follow',
            }));
            unrecordedTitle = null;
          }
        } catch (error) {
          // A change that came in meanwhile is still read below.
          logger.debug('[claude-terminal] Could not read or record the Claude title', error);
        }
      } while (readAgain);
    } finally {
      reading = false;
    }
  };
  return startFileWatcher(params.transcriptPath, () => {
    void read();
  });
}
