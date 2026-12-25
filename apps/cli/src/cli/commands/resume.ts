import chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { homedir, hostname } from 'node:os';

import { fail, neutral, warn } from '@piggercode/cli-common/output';
import { accountSettingsParse, type AccountSettings } from '@piggercode/protocol';

import type { CommandContext } from '@/cli/commandRegistry';
import { attachToStartedSession, handleAttachCommand } from '@/cli/commands/attach';
import { buildContinueSelectionModel } from '@/cli/commands/resumeInteractiveSelection';
import { RESUME_COMMAND_USAGE } from '@/cli/commandSurfaceManifest';
import { buildCliSessionRowModel } from '@/cli/output/session/buildCliSessionRowModel';
import { inspectDaemonRunningStateAndCleanupStaleState, SERVICE_NOT_RUNNING_MESSAGE } from '@/daemon/controlClient';
import { isTmuxAvailable } from '@/integrations/tmux';
import { readCredentials, readSettings, type Credentials } from '@/persistence';
import { resolveMachineControlLocalityProof } from '@/session/machineControlLocality';
import { resolveSessionIdOrPrefix } from '@/session/query/resolveSessionId';
import { requestInactiveSessionResume } from '@/session/services/requestInactiveSessionResume';
import { tryDecryptSessionMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById, fetchSessionsPage, type RawSessionListRow, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { LEAVE_TERMINAL_KEYS } from '@/terminal/attachment/tmuxAttach';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { canUseInkSelector, runSessionActionSelector } from '@/ui/ink/runSessionActionSelector';

type FetchSessionByIdFn = (params: { token: string; sessionId: string }) => Promise<RawSessionRecord | null>;
type FetchSessionsPageFn = (params: { token: string; cursor?: string; limit?: number; activeOnly?: boolean; archivedOnly?: boolean }) => Promise<{
  sessions: RawSessionListRow[];
  nextCursor: string | null;
  hasNext: boolean;
}>;

type ReadAccountSettingsFn = (params: { credentials: Credentials }) => Promise<AccountSettings>;

type ResumableSessionSelection =
  | { type: 'selected'; sessionId: string }
  | { type: 'cancelled' }
  | { type: 'none' };

async function defaultReadAccountSettings(params: { credentials: Credentials }): Promise<AccountSettings> {
  const ctx = await bootstrapAccountSettingsContext({ credentials: params.credentials, mode: 'fast' });
  return ctx.settings;
}

async function selectContinuableSessionId(params: Readonly<{
  credentials: Credentials;
  accountSettings: AccountSettings;
  fetchSessionsPageFn: FetchSessionsPageFn;
}>): Promise<ResumableSessionSelection> {
  const settings = await readSettings();
  const model = await buildContinueSelectionModel({
    credentials: params.credentials,
    accountSettings: params.accountSettings,
    fetchSessionsPageFn: params.fetchSessionsPageFn,
    currentMachineId: typeof settings.machineId === 'string' && settings.machineId.trim() ? settings.machineId.trim() : null,
    currentMachineHost: hostname(),
    readTerminalAttachmentInfoFn: readTerminalAttachmentInfo,
    isTmuxAvailableFn: isTmuxAvailable,
  });

  if (model.rows.length === 0) return { type: 'none' };

  const selection = await runSessionActionSelector({
    title: 'Continue a session',
    actionVerb: 'continue',
    rows: model.rows,
    footerHint: model.footerHint,
    onProbe: model.probeSessionIdFn,
  });
  return selection.type === 'selected' ? selection : { type: 'cancelled' };
}

export async function handleResumeCommand(
  argv: string[],
  deps?: Readonly<{
    readCredentialsFn?: () => Promise<Credentials | null>;
    readAccountSettingsFn?: ReadAccountSettingsFn;
    fetchSessionByIdFn?: FetchSessionByIdFn;
    fetchSessionsPageFn?: FetchSessionsPageFn;
    canUseInkSelectorFn?: () => boolean;
    selectContinuableSessionIdFn?: typeof selectContinuableSessionId;
    attachDeps?: Parameters<typeof handleAttachCommand>[1];
  }>,
): Promise<void> {
  const hasHelpFlag = argv.some((arg) => {
    const trimmed = typeof arg === 'string' ? arg.trim() : '';
    return trimmed === '--help' || trimmed === '-h';
  });
  if (hasHelpFlag) {
    console.log(RESUME_COMMAND_USAGE);
    console.log('');
    console.log('Joins a running session in this terminal, or reopens a stopped one and joins it.');
    console.log(`To leave it running: ${LEAVE_TERMINAL_KEYS}.`);
    return;
  }

  const readCredentialsFn = deps?.readCredentialsFn ?? readCredentials;
  const readAccountSettingsFn = deps?.readAccountSettingsFn ?? defaultReadAccountSettings;
  const fetchSessionByIdFn = deps?.fetchSessionByIdFn ?? fetchSessionById;
  const fetchSessionsPageFn = deps?.fetchSessionsPageFn ?? fetchSessionsPage;
  const canUseInkSelectorFn = deps?.canUseInkSelectorFn ?? canUseInkSelector;
  const selectContinuableSessionIdFn = deps?.selectContinuableSessionIdFn ?? selectContinuableSessionId;

  const credentials = await readCredentialsFn();
  if (!credentials) {
    console.error(warn('Not authenticated with PiggerCode'));
    console.error(chalk.gray('  Please run "piggercode auth login" first'));
    process.exit(1);
  }

  const rawInput = argv[0]?.trim() ?? '';
  const isInteractive = rawInput.length === 0;

  const accountSettings = await readAccountSettingsFn({ credentials }).catch(() => accountSettingsParse({}));

  let sessionIdOrPrefix = rawInput;
  if (isInteractive) {
    if (!canUseInkSelectorFn()) {
      console.error(fail('Interactive session selection is not available (raw TTY mode not supported).'));
      console.log('');
      console.log('Hint: run `piggercode session list` and then `piggercode resume <session-id>`.');
      process.exit(1);
    }

    const selected = await selectContinuableSessionIdFn({
      credentials,
      accountSettings,
      fetchSessionsPageFn,
    });
    if (selected.type === 'cancelled') {
      console.log(neutral('Continue cancelled'));
      return;
    }
    if (selected.type === 'none') {
      console.log('No sessions available to continue from here.');
      return;
    }
    sessionIdOrPrefix = selected.sessionId;
  }

  if (!sessionIdOrPrefix) {
    console.error(fail('Missing session ID.'));
    console.log('');
    console.log('Usage: piggercode resume <sessionId>');
    process.exit(1);
  }

  let rawSession = await fetchSessionByIdFn({ token: credentials.token, sessionId: sessionIdOrPrefix });
  if (!rawSession) {
    const resolved = await resolveSessionIdOrPrefix({ credentials, idOrPrefix: sessionIdOrPrefix });
    if (!resolved.ok) {
      if (resolved.code === 'session_id_ambiguous') {
        throw new Error(`Session id is ambiguous (${resolved.candidates?.join(', ') ?? 'multiple matches'})`);
      }
      if (resolved.code === 'session_lookup_timeout') {
        throw new Error('Session lookup timed out; try again');
      }
      throw new Error('Session not found');
    }
    rawSession = await fetchSessionByIdFn({ token: credentials.token, sessionId: resolved.sessionId });
  }
  if (!rawSession) throw new Error(`Session not found: ${sessionIdOrPrefix}`);

  const rowModel = buildCliSessionRowModel({ credentials, rawSession, accountSettings });
  if (rowModel.archivedAt !== null) {
    throw new Error('Session is archived and cannot be resumed.');
  }
  if (rowModel.active) {
    await handleAttachCommand([rawSession.id], {
      ...deps?.attachDeps,
      readCredentialsFn: async () => credentials,
      fetchSessionByIdFn: async () => rawSession,
    });
    return;
  }

  const metadata = tryDecryptSessionMetadata({ credentials, rawSession });
  if (!metadata) {
    throw new Error('Failed to decrypt session metadata. Reconnect your terminal and try again.');
  }
  if (!rowModel.vendorResume.eligible) {
    throw new Error(`Session is not vendor-resumable (${rowModel.vendorResume.reasonCode}).`);
  }
  const machineId = await requireSessionOfThisMachine({ credentials, rawSession, metadata });
  if (!isInteractiveTerminal()) {
    throw new Error('piggercode resume reopens the session in this terminal, and this is none.');
  }

  // Also sees to it that the service runs: it opens the session.
  await authAndSetupMachineIfNeeded();
  if ((await inspectDaemonRunningStateAndCleanupStaleState()).status === 'not-running') {
    throw new Error(SERVICE_NOT_RUNNING_MESSAGE);
  }
  // Said now: the terminal takes a few seconds to open, and then it covers what this window shows.
  console.log(`Reopening the session. To leave it running: ${LEAVE_TERMINAL_KEYS}.`);
  const reopened = await requestInactiveSessionResume({
    credentials,
    machineId,
    sessionId: rawSession.id,
    localId: `cli.resume:${randomUUID()}`,
    rawSession,
    metadata,
  });
  if (!reopened.ok) throw new Error(reopened.message);
  await attachToStartedSession(rawSession.id, deps?.attachDeps);
}

/** This window joins the session where it is reopened, so that has to be here. */
async function requireSessionOfThisMachine(params: Readonly<{
  credentials: Credentials;
  rawSession: RawSessionRecord;
  metadata: Record<string, unknown>;
}>): Promise<string> {
  const { metadata } = params;
  const machineId = (await readSettings()).machineId?.trim();
  const isHere = machineId && await resolveMachineControlLocalityProof({
    sessionMachineId: params.rawSession.machineId ?? metadata.machineId,
    sessionHost: metadata.host,
    sessionHomeDir: metadata.homeDir,
    currentMachineId: machineId,
    currentMachineHost: hostname(),
    currentMachineHomeDir: homedir(),
    credentials: params.credentials,
  });
  if (isHere) return machineId;
  const host = typeof metadata.host === 'string' && metadata.host.trim() ? ` ("${metadata.host.trim()}")` : '';
  throw new Error(`This session is on another machine${host}. Reopen it there, or in the app.`);
}

export async function handleResumeCliCommand(context: CommandContext): Promise<void> {
  try {
    await handleResumeCommand(context.args.slice(1));
  } catch (error) {
    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exit(1);
  }
}
