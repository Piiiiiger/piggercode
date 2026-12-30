import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { TerminalControlCapture } from '@piggercode/agents';
import { resolveSessionSubagentLimit, type TerminalRuntimeAccountSelectionV1 } from '@piggercode/protocol';

import {
  claudeModelsHaveThinkingLevels,
  readClaudeModelNames,
  resolveClaudeLaunchModelId,
} from '@/backends/claude/models/claudeLaunchModel';
import { resolveClaudeReportedEffortLevels } from '@/backends/claude/models/resolveClaudeReportedEffortLevels';
import { resolveClaudeHelpProbeTimeoutMs } from '@/backends/claude/sessionControls/probeClaudeInstalledRuntimeCapabilities';
import { resolveTerminalSharedFoldersPrompt } from '@/agent/prompting/coding/sharedFoldersPromptBlocks';
import { prepareClaudeSubprocessEnv } from '@/backends/claude/spawn/buildClaudeSubprocessEnv';
import { resolveClaudeSessionEnvOverlay } from '@/backends/claude/spawn/resolveClaudeSessionEnvOverlay';
import { parseClaudeScreenState, type ClaudeScreenState } from '@/backends/claude/unifiedTerminal/tuiControls/screenState';
import { findClaudeTranscript } from '@/backends/claude/utils/findClaudeTranscript';
import { getProjectPath } from '@/backends/claude/utils/path';
import { resolveConfiguredClaudeConfigDir } from '@/backends/claude/utils/resolveConfiguredClaudeConfigDir';
import { sendDaemonTerminalAccountSession } from '@/daemon/controlClient';
import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY,
  readConnectedServiceChildSelectionsFromEnv,
  readConnectedServiceMaterializedEnvKeysFromEnv,
  stripInheritedConnectedServiceEnvironment,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { createOwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalProvider } from '@/terminal/nativeTerminal/runNativeTerminal';
import type { NativeTerminalCliSpec } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import {
  createTerminalConnectedAccountSwitcher,
  type TerminalChildPlan,
  type TerminalScreenInspection,
} from '@/terminal/nativeTerminal/terminalConnectedAccountSwitcher';
import { resolveCliStatuslineShellCommand } from '@/terminal/statusline/resolveStatuslineLaunch';
import { logger } from '@/ui/logger';

import { followClaudeConversation } from './claudeConversationFollower';
import {
  planClaudeNativeTerminalLaunch,
  type ClaudeReportedEffortLevels,
} from './claudeNativeTerminalLaunch';
import { claudeSessionStatusPath, followClaudeSessionStatus } from './claudeSessionStatusFollower';
import { readClaudeLastReplyChoices } from './claudeTranscriptReplyChoices';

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
    const statusLineCommand = await resolveCliStatuslineShellCommand('claude');
    const sharedFoldersPrompt = await resolveTerminalSharedFoldersPrompt();
    const pane = createOwnTerminalPane();
    const startModelNames = readClaudeModelNames({ ...ambientBaseEnv, ...initialPreparedEnv });
    // The file of the conversation the running claude shows.
    let shownTranscriptPath: string | null = null;

    const buildChild = async (plan: TerminalChildPlan): Promise<NativeTerminalCliSpec> => {
      const childAudit = plan.childEpoch > 1 && rotateAuditWiring ? await rotateAuditWiring() : audit;
      const composedInputEnv: NodeJS.ProcessEnv = { ...ambientBaseEnv, ...plan.preparedEnv };
      // An account can name the program it was checked with.
      const claude = requireProviderCliLaunchSpec('claude', { processEnv: composedInputEnv });
      const env = claudeNativeTerminalEnv({ baseEnv: composedInputEnv, directory });
      if (childAudit) {
        env.PIGGERCODE_AUDIT_PROMPT_FILE = childAudit.promptFilePath;
        env.PIGGERCODE_AUDIT_ENDPOINT_URL = childAudit.httpAuditUrl;
      }
      const claudeConfigDir = resolveConfiguredClaudeConfigDir({ env });
      const projectDir = getProjectPath(directory, claudeConfigDir);
      const resumeCandidate = plan.conversationId?.trim() || null;
      const lookup = resumeCandidate
        ? await findClaudeTranscript({ claudeConfigDir, claudeSessionId: resumeCandidate, workingDirectory: directory })
        : null;
      const resumeTranscript = lookup?.kind === 'found' ? lookup.path : null;
      const lastReplyChoices = resumeTranscript ? await readClaudeLastReplyChoices(resumeTranscript) : null;
      const modelNames = readClaudeModelNames(composedInputEnv);
      const launch = planClaudeNativeTerminalLaunch({
        resumeClaudeSessionId: resumeCandidate,
        firstPrompt: plan.firstPrompt,
        controls,
        transcriptExists: () => resumeTranscript !== null,
        lastReplyChoices,
        modelNames,
        startModelNames,
        reportedEffortLevels: claudeModelsHaveThinkingLevels(modelNames)
          ? await resolveClaudeNativeTerminalReportedEffortLevels({
            modelId: resolveClaudeLaunchModelId({
              names: modelNames,
              chosen: controls.modelId,
              chosenFor: startModelNames,
              lastReply: lastReplyChoices?.modelId ?? null,
            }),
            env,
            accountSettings: getAccountSettings?.() ?? null,
          })
          : null,
        newClaudeSessionId: randomUUID,
        subagentLimit: resolveSessionSubagentLimit(getAccountSettings?.()),
        statusLineCommand,
        appendSystemPrompt: sharedFoldersPrompt,
        ...(childAudit ? { audit: childAudit } : {}),
      });
      plan.hooks.onConversationId?.(launch.claudeSessionId);
      const transcriptPath = resumeTranscript ?? join(projectDir, `${launch.claudeSessionId}.jsonl`);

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
          shownTranscriptPath = transcriptPath;
          const conversation = followClaudeConversation({
            session,
            claudeConfigDir,
            directory,
            started: { claudeSessionId: launch.claudeSessionId, transcriptPath },
            onShown: (file) => {
              shownTranscriptPath = file.transcriptPath;
              plan.hooks.onConversationId?.(file.claudeSessionId);
            },
          });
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
            reportConversation: conversation.show,
          });
          return async () => {
            await stopStatus?.();
            await conversation.stop();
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
      doesTranscriptExist: (_selection, conversationId) => (
        conversationId !== null && shownTranscriptPath !== null && existsSync(shownTranscriptPath)
      ),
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
 * The effort tiers the Anthropic Models API reports for the model a terminal runs, looked up with the
 * environment `claude` itself gets, so the lookup uses its account. A model PiggerCode does not list
 * then starts at its chosen thinking level, with Ultracode when chosen. Its tiers are empty, and it
 * starts without either, when the account turned model lookups off (no request is made) or the lookup
 * cannot place it (the catalog logs a failed fetch). Null for a listed model, or when Claude picks the model.
 */
export async function resolveClaudeNativeTerminalReportedEffortLevels(params: Readonly<{
  modelId: string | null;
  env: NodeJS.ProcessEnv;
  accountSettings: Readonly<Record<string, unknown>> | null;
}>): Promise<ClaudeReportedEffortLevels | null> {
  const { modelId } = params;
  if (!modelId || modelId === 'default') return null;
  const levels = await resolveClaudeReportedEffortLevels({
    modelId,
    timeoutMs: resolveClaudeHelpProbeTimeoutMs(),
    accountSettings: params.accountSettings,
    processEnv: params.env,
  });
  return levels ? { modelId, levels } : null;
}

/**
 * Claude Code's environment in a terminal: the user's own, plus what the folder needs
 * (`resolveClaudeSessionEnvOverlay`): in a folder another computer shares here, no `git status` before
 * the first answer, which reads the whole repository over the connection and takes minutes.
 */
export function claudeNativeTerminalEnv(params: Readonly<{
  baseEnv: NodeJS.ProcessEnv;
  directory: string;
  inSharedFolder?: (path: string) => boolean;
}>): NodeJS.ProcessEnv {
  return prepareClaudeSubprocessEnv({
    baseEnv: params.baseEnv,
    envOverlay: resolveClaudeSessionEnvOverlay({
      cwd: params.directory,
      baseEnv: params.baseEnv,
      ...(params.inSharedFolder ? { inSharedFolder: params.inSharedFolder } : {}),
    }),
  });
}
