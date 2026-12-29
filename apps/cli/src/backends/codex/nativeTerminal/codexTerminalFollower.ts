import { join } from 'node:path';

import { PROVIDER_SESSION_INFO_TITLE_MAX } from '@piggercode/protocol';

import { applyProviderSessionInfoUpdate } from '@/agent/acp/runtime/providerSessionInfoState';
import { findCodexThreadByIdPrefix } from '@/backends/codex/directSessions/collectCodexSessionRolloutFiles';
import { isSubagentRollout, readCodexSessionMetaFromRollout } from '@/backends/codex/localControl/rolloutDiscovery';
import { TmuxUtilities } from '@/integrations/tmux';
import { createJsonlFileTail } from '@/terminal/nativeTerminal/jsonlFileTail';
import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import type { OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalSessionClient } from '@/terminal/nativeTerminal/runNativeTerminalSession';
import { logger } from '@/ui/logger';

import { isCodexTurnShown, readCodexConversationHolder, readCodexInputBox, readCodexStartupPrompt } from './codexScreen';
import { createCodexRefusalReader } from './codexTurnRefusals';

/** How often the session reads the terminal's window title (one tmux call): how late it notices a used-up limit. */
const FOLLOW_INTERVAL_MS = 3_000;
/** The same until Codex shows its main screen and has its prompt, when it looks at the screen too. */
const STARTUP_INTERVAL_MS = 500;

/**
 * What a 「终端」 session has Codex put into its window title: what it is doing, then the conversation's id, name and
 * folder. The follower knows the conversation by the id; the name and the folder are cut short and need not be unique.
 */
export const CODEX_WINDOW_TITLE_OVERRIDE = 'tui.terminal_title=["activity","thread-id","thread-title","project-name"]';

const WORKING_PREFIX = /^[\u2800-\u28ff] /;
const ACTION_REQUIRED_PREFIX = /^\[ [.!] \] Action Required \| /;
/** Codex cuts each part of the title to a length and ends a cut one with "...", the id after 29 of its 36 characters. */
const THREAD_ID_PART = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{5,12})(?:\.\.\.)?(?: \| |$)/i;

/** Reads a window title set by a Codex that was started with `CODEX_WINDOW_TITLE_OVERRIDE`. */
export function readCodexWindowTitle(windowTitle: string): Readonly<{
  activity: NativeTerminalActivity;
  /** The start of the shown conversation's id; null while it shows none, such as before it has started one. */
  threadIdPrefix: string | null;
}> {
  let rest = windowTitle.trim();
  let activity: NativeTerminalActivity = { kind: 'idle' };
  if (ACTION_REQUIRED_PREFIX.test(rest)) {
    activity = { kind: 'waiting', on: 'permission' };
    rest = rest.replace(ACTION_REQUIRED_PREFIX, '');
  } else if (WORKING_PREFIX.test(rest)) {
    activity = { kind: 'working' };
    rest = rest.replace(WORKING_PREFIX, '');
  }
  return { activity, threadIdPrefix: THREAD_ID_PART.exec(rest)?.[1]?.toLowerCase() ?? null };
}

/**
 * Follows a Codex running in this terminal: how it starts, what it is doing, which conversation it shows (recorded on
 * the session with its name) and what it asks before its main screen. Returns how to stop following.
 */
export function followCodexTerminal(params: Readonly<{
  session: NativeTerminalSessionClient;
  codexHome: string;
  /** The conversation the terminal reopened, already recorded on the session. */
  initialThreadId: string | null;
  /**
   * What a reopened conversation goes on with, entered once Codex shows its main screen. On its command line codex
   * 0.180.0 now and then does not send it: when it hears about its login while it reads the account's usage, as it does
   * first in a conversation that once hit the limit. It then sends it at some later time.
   */
  promptToEnter: string | null;
  /** True for what the user asked for with the session: that waits for the input box, and the rest gives way to a user who is quicker. */
  isPromptFromUser: boolean;
  /** The pane Codex runs in; null outside tmux, where nothing of it can be read. */
  pane: Pick<OwnTerminalPane, 'readScreen' | 'typeLine'> | null;
  /**
   * False when the pane still holds the title of the Codex this one replaced: then a conversation in it is no proof
   * that this one runs, until the title changes.
   */
  paneWasEmptied: boolean;
  /** True while the account switcher takes care of a Codex that does not start: it goes back by itself. */
  isSwitchInProgress: () => boolean;
  /**
   * Told what Codex shows: working, idle (also with what the user asked for not entered), waiting for an approval, or
   * asking something before its main screen.
   */
  reportActivity: (activity: NativeTerminalActivity) => void;
  /** The conversation the terminal shows; null while it shows one that Codex has not written yet. */
  onConversationId: (threadId: string | null) => void;
  /** When that conversation had a turn refused because the account has nothing left; not for what it shows from before. */
  onLimitHit: (atMs: number) => void;
  /** Once, when Codex runs with its login (it may still ask something, such as whether to trust the folder). */
  onStarted: () => void;
  /** Once, when Codex shows its main screen: whatever it asked before is answered. */
  onMainScreen: () => void;
  readWindowTitle?: () => Promise<string | null>;
  intervalMs?: number;
  startupIntervalMs?: number;
}>): () => Promise<void> {
  const { session, pane } = params;
  const readWindowTitle = params.readWindowTitle ?? readTmuxPaneTitle;
  const names = createCodexThreadNames(params.codexHome);
  let stopped = false;
  let started = false;
  let mainScreenShown = false;

  const markStarted = (): void => {
    if (started) return;
    started = true;
    params.onStarted();
  };

  // Codex sets its title with its main screen. Before that it draws its input box while it reads its login, and asks
  // what it has to ask; the terminal still has the title from before.
  let titleBefore: string | null = null;
  const readOwnTitle = async (): Promise<string | null> => {
    const title = await readWindowTitle();
    if (mainScreenShown || title === null) return title;
    titleBefore ??= title;
    const showsConversation = params.paneWasEmptied && readCodexWindowTitle(title).threadIdPrefix !== null;
    return title !== titleBefore || showsConversation ? title : null;
  };

  /** Before its main screen: only the screen says that Codex asks something. */
  const readStartupActivity = async (): Promise<NativeTerminalActivity> => {
    const screen = await pane?.readScreen() ?? null;
    const asked = screen === null ? null : readCodexStartupPrompt(screen);
    // Asking anything but to sign in, it runs with its login.
    if (asked === 'question' && !stopped) markStarted();
    if (asked === null || (asked === 'sign_in' && params.isSwitchInProgress())) return { kind: 'unknown' };
    return { kind: 'waiting', on: 'question', atStartup: true };
  };

  // Codex's title also spins while it starts its tools, with nothing asked of it: a turn is one its screen shows.
  let isInTurn = false;
  const readTurnActivity = async (shown: NativeTerminalActivity): Promise<NativeTerminalActivity> => {
    if (shown.kind === 'working' && !isInTurn) {
      const screen = await pane?.readScreen() ?? null;
      if (screen !== null && !isCodexTurnShown(screen)) return { kind: 'idle' };
    }
    isInTurn = shown.kind !== 'idle';
    return shown;
  };

  let promptToEnter = params.promptToEnter;
  let enterFailure: string | null = null;
  /** What the user asked for was given up on: they are told at the input box, until Codex works again. */
  let notEntered: 'to_tell' | 'told' | null = null;
  const giveUpPrompt = (): void => {
    promptToEnter = null;
    if (params.isPromptFromUser) notEntered = 'to_tell';
  };
  const withNotEntered = (activity: NativeTerminalActivity): NativeTerminalActivity => {
    if (activity.kind === 'idle' && notEntered !== null) {
      notEntered = 'told';
      return { ...activity, promptNotEntered: true };
    }
    if (activity.kind !== 'unknown' && notEntered === 'told') notEntered = null;
    return activity;
  };
  const enterPrompt = async (activity: NativeTerminalActivity, threadIdPrefix: string | null): Promise<void> => {
    if (!pane || promptToEnter === null || threadIdPrefix === null) return;
    const screen = await pane.readScreen();
    const inputBox = screen === null ? 'unknown' : readCodexInputBox(screen);
    const isReopenedOne = params.initialThreadId?.toLowerCase().startsWith(threadIdPrefix) === true;
    const isUserAtIt = activity.kind === 'working' || inputBox === 'draft';
    const isLeftOut = !isReopenedOne || (isUserAtIt && !params.isPromptFromUser);
    // The title is from before this screen: a turn may have begun in between.
    const isFree = thread?.writer !== 'maybe_other' && activity.kind === 'idle' && inputBox === 'empty'
      && screen !== null && !isCodexTurnShown(screen);
    if (stopped || (!isLeftOut && !isFree)) return;
    if (isLeftOut) {
      giveUpPrompt();
      logger.infoFile('[codex-terminal] Left out what the conversation was to go on with: the user is at the terminal');
      return;
    }
    const entered = await pane.typeLine(promptToEnter);
    const failure = entered.success ? null : entered.reason;
    if (failure !== null && failure !== enterFailure) logger.infoFile('[codex-terminal] Could not enter what the conversation goes on with', failure);
    enterFailure = failure;
    if (entered.success) promptToEnter = null;
    // The next look tries again only when nothing of it can be in the terminal.
    else if (entered.duplicateRisk !== 'none') giveUpPrompt();
  };

  const showing = (threadId: string, sinceMs: number) => ({
    id: threadId,
    /** What was refused until then is its history, another Codex's, or dealt with. */
    dealtWithUntilMs: sinceMs,
    /** Which Codex writes to it: one at a time does. Null before the first look at it. */
    writer: null as 'this' | 'likely_this' | 'maybe_other' | null,
    readLastRefusal: createCodexRefusalReader({ codexHome: params.codexHome, threadId }),
  });
  let lookedAtMs = Date.now();
  let thread = params.initialThreadId ? showing(params.initialThreadId, lookedAtMs) : null;
  let shownAtLastLook: string | null = null;
  let recordedThreadId = params.initialThreadId;
  let recordedName: string | null = null;
  let subagentIdPrefix: string | null = null;

  const findShownThread = async (idPrefix: string): Promise<string | null> => {
    // Looking at a subagent, the terminal is still in the conversation that started it.
    if (thread?.id.toLowerCase().startsWith(idPrefix) || idPrefix === subagentIdPrefix) return thread?.id ?? null;
    // Another conversation (`/new`, `/resume`, a fork): until it is found, nothing may go on with the last one.
    params.onConversationId(null);
    const found = await findCodexThreadByIdPrefix({ codexHome: params.codexHome, idPrefix });
    const meta = found ? await readCodexSessionMetaFromRollout(found.filePath) : null;
    if (!found || !meta) return null;
    if (!isSubagentRollout(meta)) return found.threadId;
    subagentIdPrefix = idPrefix;
    return thread?.id ?? null;
  };

  /**
   * A Codex that has a conversation open keeps it to itself for as long as it shows it. Starting, it draws its input box a
   * moment before it says that another one has the conversation: what the first look sees has to be there at a later one.
   */
  const findOutWriter = async (of: ReturnType<typeof showing>): Promise<void> => {
    const holder = readCodexConversationHolder(await pane?.readScreen() ?? '');
    if (holder === 'here') {
      // What was refused before is the other one's.
      if (of.writer === 'maybe_other') of.dealtWithUntilMs = Date.now();
      of.writer = of.writer === null ? 'likely_this' : 'this';
    } else if (of.writer === null || (of.writer === 'likely_this' && holder === 'elsewhere')) {
      of.writer = 'maybe_other';
      logger.infoFile('[codex-terminal] Until the conversation has an input box, what is refused in it is taken for another Codex\'s');
    }
  };

  /** Tells of a turn that was refused here. */
  const readRefusal = async (of: ReturnType<typeof showing>, activity: NativeTerminalActivity): Promise<void> => {
    if (of.writer !== 'this') await findOutWriter(of);
    // While a turn runs its file only grows, and how it ends is not known.
    const refusedAtMs = of.writer === 'this' && activity.kind !== 'working' ? await of.readLastRefusal() : null;
    if (refusedAtMs === null || refusedAtMs <= of.dealtWithUntilMs) return;
    of.dealtWithUntilMs = refusedAtMs;
    params.onLimitHit(refusedAtMs);
  };

  const look = async (): Promise<void> => {
    const startedAtMs = Date.now();
    const title = await readOwnTitle();
    if (title === null) {
      params.reportActivity(mainScreenShown ? { kind: 'unknown' } : await readStartupActivity());
      return;
    }
    const shown = readCodexWindowTitle(title);
    const activity = await readTurnActivity(shown.activity);
    params.reportActivity(withNotEntered(activity));
    if (stopped) return;
    if (!mainScreenShown) {
      mainScreenShown = true;
      markStarted();
      params.onMainScreen();
    }
    const shownThreadId = shown.threadIdPrefix === null ? null : await findShownThread(shown.threadIdPrefix);
    if (shownThreadId !== null && shownThreadId !== shownAtLastLook) {
      // What it has from before the last look, which did not show it, is its history.
      thread = showing(shownThreadId, lookedAtMs);
      recordedName = null;
      subagentIdPrefix = null;
    }
    shownAtLastLook = shownThreadId;
    lookedAtMs = startedAtMs;
    if (thread !== null && shownThreadId !== null) {
      params.onConversationId(shownThreadId);
      await readRefusal(thread, activity);
    }
    // Not while another Codex may write to the conversation: what is refused of this then counts as this terminal's.
    await enterPrompt(activity, shown.threadIdPrefix);
    if (shownThreadId === null) return;
    if (shownThreadId !== recordedThreadId) {
      await session.updateMetadata((metadata) => ({ ...metadata, codexSessionId: shownThreadId }));
      recordedThreadId = shownThreadId;
    }
    const name = await names.of(shownThreadId);
    if (!name || name === recordedName) return;
    await session.updateMetadata((metadata) => applyProviderSessionInfoUpdate({
      metadata,
      provider: 'codex',
      sessionId: shownThreadId,
      observedAt: Date.now(),
      update: { title: name },
      titlePolicy: 'follow',
    }));
    recordedName = name;
  };

  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const run = (): void => {
    running = look()
      .catch((error) => {
        logger.debug('[codex-terminal] Could not follow the Codex terminal', error);
      })
      .finally(() => {
        running = null;
        if (stopped) return;
        const waitMs = pane && (!mainScreenShown || promptToEnter !== null)
          ? params.startupIntervalMs ?? STARTUP_INTERVAL_MS
          : params.intervalMs ?? FOLLOW_INTERVAL_MS;
        timer = setTimeout(run, waitMs);
        timer.unref?.();
      });
  };
  run();

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await running;
  };
}

async function readTmuxPaneTitle(): Promise<string | null> {
  const pane = process.env.TMUX_PANE;
  if (!pane || !process.env.TMUX) return null;
  const result = await new TmuxUtilities().executeTmuxCommand(['display-message', '-p', '-t', pane, '#{pane_title}']);
  return result?.returncode === 0 ? result.stdout.replace(/\r?\n$/, '') : null;
}

/** The names Codex gives its conversations, from the index it appends each (re)naming to. */
function createCodexThreadNames(codexHome: string) {
  const tail = createJsonlFileTail(join(codexHome, 'session_index.jsonl'));
  const names = new Map<string, string>();
  return {
    of: async (threadId: string): Promise<string | null> => {
      await tail.readNew((value) => {
        if (!value || typeof value !== 'object') return;
        const record = value as Record<string, unknown>;
        if (typeof record.id !== 'string' || typeof record.thread_name !== 'string') return;
        names.set(record.id, record.thread_name.trim().slice(0, PROVIDER_SESSION_INFO_TITLE_MAX));
      });
      return names.get(threadId) || null;
    },
  };
}
