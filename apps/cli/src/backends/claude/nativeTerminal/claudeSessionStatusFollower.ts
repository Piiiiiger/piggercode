import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { readClaudeSessionId } from '@/backends/claude/utils/findClaudeTranscript';
import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import { logger } from '@/ui/logger';

/**
 * Claude Code's own record of what one of its processes shows: `<config dir>/sessions/<pid>.json`,
 * rewritten on every change (Claude Code 2.1.322). `status` is `busy`, `idle` or `waiting`, or
 * `shell` (2.1.323): idle while a shell Claude started in the background still runs. A wait names what
 * it waits for (`waitingFor`): "input needed" is a question, "dialog open" is a dialog the user opened
 * (such as `/config`), anything else ("permission prompt", "sandbox request", …) is an approval.
 */
export function claudeSessionStatusPath(claudeConfigDir: string, claudePid: number): string {
  return join(claudeConfigDir, 'sessions', `${claudePid}.json`);
}

/** The conversation Claude shows, and the folder it works in (another one once it went to a worktree). */
export type ClaudeShownConversation = Readonly<{ claudeSessionId: string; cwd: string }>;

function readClaudeShownConversation(record: unknown): ClaudeShownConversation | null {
  if (!record || typeof record !== 'object') return null;
  const { sessionId, cwd } = record as { sessionId?: unknown; cwd?: unknown };
  const claudeSessionId = readClaudeSessionId(sessionId);
  return claudeSessionId && typeof cwd === 'string' && cwd ? { claudeSessionId, cwd } : null;
}

/** What the record says Claude shows; null for a record this cannot read, or a dialog the user opened. */
export function readClaudeSessionActivity(record: unknown): NativeTerminalActivity | null {
  if (!record || typeof record !== 'object') return null;
  const { status, waitingFor } = record as { status?: unknown; waitingFor?: unknown };
  if (status === 'busy') return { kind: 'working' };
  if (status === 'idle') return { kind: 'idle' };
  if (status === 'shell') return { kind: 'idle', background: true };
  if (status !== 'waiting') return null;
  if (waitingFor === 'dialog open') return null;
  return { kind: 'waiting', on: waitingFor === 'input needed' ? 'question' : 'permission' };
}

/**
 * How often the record is read. It sets how late a notification can be; one read of a small file a
 * second costs nothing, and works whether Claude rewrites the file in place or replaces it.
 */
const STATUS_READ_INTERVAL_MS = 1_000;

/**
 * Reports what Claude shows each time its record changes, and once that it cannot tell (no record, an
 * unreadable one, or a state it does not know); the record read after that is reported even if it is
 * the one reported before. `reportConversation` gets the conversation at every read of a whole record, changed or
 * not, whatever Claude does. Returns how to stop.
 */
export function followClaudeSessionStatus(params: Readonly<{
  statusPath: string;
  reportActivity: (activity: NativeTerminalActivity) => void;
  reportStarted?: () => void;
  reportConversation?: (conversation: ClaudeShownConversation) => void;
  intervalMs?: number;
}>): () => Promise<void> {
  let lastRaw: string | null = null;
  let conversation: ClaudeShownConversation | null = null;
  let unknownReported = false;
  let backgroundReported = false;
  let idleHeldBack = false;
  let startedReported = false;
  const reportUnknown = (): void => {
    lastRaw = null;
    idleHeldBack = false;
    if (unknownReported) return;
    unknownReported = true;
    params.reportActivity({ kind: 'unknown' });
  };
  const read = async (): Promise<void> => {
    let raw: string;
    try {
      raw = await readFile(params.statusPath, 'utf8');
    } catch (error) {
      // Claude writes it once it has started, and removes it when it quits.
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        logger.infoFile('[claude-terminal] Could not read the Claude status', serializeAxiosErrorForLog(error));
      }
      reportUnknown();
      return;
    }
    if (raw === lastRaw) {
      idleHeldBack = false;
      if (conversation) params.reportConversation?.(conversation);
      return;
    }
    let record: unknown;
    try {
      record = JSON.parse(raw);
    } catch {
      // Half written (a rewrite in progress) or broken: not known until a whole record is read.
      reportUnknown();
      return;
    }
    conversation = readClaudeShownConversation(record);
    if (conversation) params.reportConversation?.(conversation);
    const activity = readClaudeSessionActivity(record);
    if (!activity) {
      reportUnknown();
      return;
    }
    if (!startedReported) {
      startedReported = true;
      params.reportStarted?.();
    }
    // When its background shell ends, Claude passes through idle (0.08 s on 2.1.330) on its way to the
    // shell's result. Only an idle the next read still shows ends the turn.
    if (backgroundReported && activity.kind === 'idle' && activity.background !== true && !idleHeldBack) {
      idleHeldBack = true;
      return;
    }
    idleHeldBack = false;
    backgroundReported = activity.kind === 'idle' && activity.background === true;
    lastRaw = raw;
    unknownReported = false;
    params.reportActivity(activity);
  };

  let stopped = false;
  let running: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  const schedule = (delayMs: number) => {
    timer = setTimeout(() => {
      running = read().finally(() => {
        running = null;
        if (!stopped) schedule(params.intervalMs ?? STATUS_READ_INTERVAL_MS);
      });
    }, delayMs);
    timer.unref?.();
  };
  schedule(0);

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await running;
  };
}
