import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';

import type { DaemonTerminalErrorCode, DaemonTerminalStreamEvent } from '@piggercode/protocol';

import type { Disposable, PtyProvider, PtyProcess } from '@/integrations/pty/ptyProvider';
import { createTerminalUrlDetector } from './terminalUrlDetection';
import { resolveTerminalShell } from './terminalShellCandidates';

type ErrorResult = Readonly<{
  ok: false;
  errorCode: DaemonTerminalErrorCode;
  error: string;
}>;

type EnsureOk = Readonly<{ ok: true; terminalId: string; reused: boolean }>;
type ReadOk = Readonly<{ ok: true; terminalId: string; events: readonly DaemonTerminalStreamEvent[]; nextCursor: number; done: boolean; waited?: boolean }>;
type SimpleOk = Readonly<{ ok: true }>;

export type TerminalPtySessionManagerConfig = Readonly<{
  maxSessions: number;
  idleTimeoutMs: number;
  bufferMaxBytes: number;
  bufferMaxEvents: number;
  urlParseBufferLimit: number;
  maxWriteChunkBytes: number;
  defaultCols: number;
  defaultRows: number;
}>;

export type TerminalPtyLaunchSpec = Readonly<{
  file: string;
  args: readonly string[];
  env?: Readonly<Record<string, string>>;
}>;

type TerminalPtyEnsureInput = Readonly<{
  terminalKey: string;
  cwd: string;
  cols?: number;
  rows?: number;
  initialCommand?: string;
  launch?: TerminalPtyLaunchSpec;
  /**
   * Whether the launched program draws its whole view again, terminal modes included, when told its window changed:
   * a tmux client does (`repaint`).
   */
  repaintable?: boolean;
  /**
   * Whether the launched program takes the keyboard over only when it draws, as a tmux client does. What is typed
   * before that waits for it: the terminal itself would echo it, turn Enter into a line feed and Ctrl+C into a kill.
   */
  readsOnceItDraws?: boolean;
}>;

export type TerminalPtySessionManager = Readonly<{
  ensure: (input: TerminalPtyEnsureInput) => EnsureOk | ErrorResult;
  /** With `waitMs`, a read that finds nothing new waits that long for output (or the end) before answering. */
  read: (input: Readonly<{ terminalId: string; cursor: number; maxBytes: number; maxEvents: number; waitMs?: number }>) => Promise<ReadOk | ErrorResult>;
  input: (input: Readonly<{ terminalId: string; data: string }>) => SimpleOk | ErrorResult;
  resize: (input: Readonly<{ terminalId: string; cols: number; rows: number }>) => SimpleOk | ErrorResult;
  close: (input: Readonly<{ terminalId: string }>) => SimpleOk | ErrorResult;
  restart: (input: TerminalPtyEnsureInput) => EnsureOk | ErrorResult;
  /** Has the terminal's program draw its view whole again, without a new launch; `cursor` is where that output starts. */
  repaint: (input: Readonly<{ terminalId: string }>) => Readonly<{ ok: true; cursor: number }> | ErrorResult;
}>;

function okDisabled(errorCode: DaemonTerminalErrorCode): ErrorResult {
  return { ok: false, errorCode, error: errorCode };
}

type EventBuffer = {
  baseCursor: number;
  events: DaemonTerminalStreamEvent[];
  bytes: number;
};

function estimateEventBytes(event: DaemonTerminalStreamEvent): number {
  switch (event.t) {
    case 'data':
      return Buffer.byteLength(event.data ?? '', 'utf8');
    case 'url':
      return Buffer.byteLength(event.url ?? '', 'utf8') + 64;
    case 'gap':
      return 32;
    case 'exit':
      return 32;
  }
}

function pushEvent(buffer: EventBuffer, event: DaemonTerminalStreamEvent, limits: Pick<TerminalPtySessionManagerConfig, 'bufferMaxBytes' | 'bufferMaxEvents'>): void {
  buffer.events.push(event);
  buffer.bytes += estimateEventBytes(event);

  const maxEvents = Math.max(1, Math.trunc(limits.bufferMaxEvents));
  const maxBytes = Math.max(1, Math.trunc(limits.bufferMaxBytes));

  while (buffer.events.length > maxEvents || buffer.bytes > maxBytes) {
    const removed = buffer.events.shift();
    if (!removed) break;
    buffer.bytes -= estimateEventBytes(removed);
    buffer.baseCursor += 1;
  }
}

function readFromBuffer(params: Readonly<{
  buffer: EventBuffer;
  cursor: number;
  maxBytes: number;
  maxEvents: number;
  done: boolean;
}>): { events: readonly DaemonTerminalStreamEvent[]; nextCursor: number; done: boolean } {
  const buffer = params.buffer;
  const baseCursor = buffer.baseCursor;
  const requested = Math.max(0, Math.trunc(params.cursor));
  const effectiveCursor = Math.max(requested, baseCursor);
  const startIndex = effectiveCursor - baseCursor;

  const boundedMaxBytes = Math.max(1, Math.trunc(params.maxBytes));
  const boundedMaxEvents = Math.max(1, Math.trunc(params.maxEvents));

  const out: DaemonTerminalStreamEvent[] = [];
  let returnedStoredEvents = 0;
  let bytes = 0;

  if (requested < baseCursor) {
    out.push({ t: 'gap', droppedBefore: baseCursor });
  }

  for (let i = startIndex; i < buffer.events.length; i += 1) {
    const event = buffer.events[i]!;
    const eventBytes = estimateEventBytes(event);
    if (returnedStoredEvents >= boundedMaxEvents) break;
    if (returnedStoredEvents > 0 && bytes + eventBytes > boundedMaxBytes) break;
    out.push(event);
    returnedStoredEvents += 1;
    bytes += eventBytes;
    if (bytes >= boundedMaxBytes) break;
  }

  const nextCursor = effectiveCursor + returnedStoredEvents;
  const done = params.done && nextCursor >= baseCursor + buffer.events.length;
  return { events: out, nextCursor, done };
}

type PtySession = {
  terminalId: string;
  terminalKey: string;
  cwd: string;
  cols: number;
  rows: number;
  pty: PtyProcess;
  disposables: Disposable[];
  buffer: EventBuffer;
  ended: boolean;
  lastActivityAtMs: number;
  urlDetector: ReturnType<typeof createTerminalUrlDetector>;
  /** Reads waiting for output; called and cleared when output arrives or the terminal ends or closes. */
  outputWaiters: Set<() => void>;
  repaintable: boolean;
  /** What was typed before the program took the keyboard over; null once it has, and for one that reads at once. */
  heldInput: string | null;
};

function wakeOutputWaiters(session: PtySession): void {
  const waiters = [...session.outputWaiters];
  session.outputWaiters.clear();
  for (const wake of waiters) wake();
}

/** False when the program takes no more input: it can have ended although its exit was not reported yet. */
function writeToProgram(session: PtySession, data: string): boolean {
  try {
    session.pty.write(data);
    return true;
  } catch {
    return false;
  }
}

function splitByApproxBytesUtf8(input: string, maxBytes: number): string[] {
  if (input.length === 0) return [];
  const safeMaxBytes = Math.max(1, Math.trunc(maxBytes));
  if (input.length * 3 <= safeMaxBytes) return [input];
  if (input.length <= safeMaxBytes && Buffer.byteLength(input, 'utf8') <= safeMaxBytes) {
    return [input];
  }

  const out: string[] = [];
  let chunkStart = 0;
  let chunkBytes = 0;
  let index = 0;

  while (index < input.length) {
    const first = input.charCodeAt(index);
    let unitLen = 1;
    let byteLen = 1;
    if (first >= 0x80) {
      if (first < 0x800) {
        byteLen = 2;
      } else if (first >= 0xd800 && first <= 0xdbff && index + 1 < input.length) {
        const second = input.charCodeAt(index + 1);
        if (second >= 0xdc00 && second <= 0xdfff) {
          unitLen = 2;
          byteLen = 4;
        } else {
          byteLen = 3;
        }
      } else {
        byteLen = 3;
      }
    }

    if (chunkBytes > 0 && chunkBytes + byteLen > safeMaxBytes) {
      out.push(input.slice(chunkStart, index));
      chunkStart = index;
      chunkBytes = 0;
    }

    chunkBytes += byteLen;
    index += unitLen;
  }

  if (chunkStart < input.length) {
    out.push(input.slice(chunkStart));
  }
  return out;
}

function resolveTerminalSpawnEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const configuredPromptEolMark = env.PIGGERCODE_DAEMON_TERMINAL_PROMPT_EOL_MARK;
  return {
    ...env,
    // zsh otherwise paints a '%' marker when prompt-adjacent output lacks a final newline.
    PROMPT_EOL_MARK: typeof configuredPromptEolMark === 'string'
      ? configuredPromptEolMark
      : (env.PROMPT_EOL_MARK ?? ''),
  };
}

export function createTerminalPtySessionManager(params: Readonly<{
  ptyProvider: PtyProvider;
  config: TerminalPtySessionManagerConfig;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  /** Sends `signal` to the process group led by `pid` (a PTY's launched program leads its own). */
  signalProcessGroup?: (pid: number, signal: NodeJS.Signals) => void;
}>): TerminalPtySessionManager {
  const now = params.now ?? (() => Date.now());
  const signalProcessGroup = params.signalProcessGroup ?? ((pid: number, signal: NodeJS.Signals) => process.kill(-pid, signal));
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const config = params.config;

  const sessionsById = new Map<string, PtySession>();
  const terminalIdByKey = new Map<string, string>();

  const reapIdle = () => {
    const current = now();
    const timeoutMs = Math.max(0, Math.trunc(config.idleTimeoutMs));
    if (!timeoutMs) return;

    for (const [terminalId, session] of sessionsById) {
      // A terminal someone is waiting to read is being watched, not idle.
      if (session.outputWaiters.size > 0) continue;
      if (current - session.lastActivityAtMs < timeoutMs) continue;
      try {
        session.pty.kill();
      } catch {
        // best-effort
      }
      for (const d of session.disposables) {
        try {
          d.dispose();
        } catch {
          // best-effort
        }
      }
      sessionsById.delete(terminalId);
      if (terminalIdByKey.get(session.terminalKey) === terminalId) {
        terminalIdByKey.delete(session.terminalKey);
      }
    }
  };

  const closeById = (terminalId: string): SimpleOk | ErrorResult => {
    reapIdle();
    const session = sessionsById.get(terminalId);
    if (!session) return okDisabled('terminal_not_found');
    try {
      session.pty.kill();
    } catch {
      // best-effort
    }
    for (const d of session.disposables) {
      try {
        d.dispose();
      } catch {
        // best-effort
      }
    }
    sessionsById.delete(terminalId);
    wakeOutputWaiters(session);
    if (terminalIdByKey.get(session.terminalKey) === terminalId) {
      terminalIdByKey.delete(session.terminalKey);
    }
    return { ok: true };
  };

  const ensure = (input: TerminalPtyEnsureInput): EnsureOk | ErrorResult => {
    reapIdle();
    const existingId = terminalIdByKey.get(input.terminalKey) ?? null;
    if (existingId) {
      const existing = sessionsById.get(existingId);
      if (existing && !existing.ended) {
        existing.lastActivityAtMs = now();
        const cols = typeof input.cols === 'number' && Number.isFinite(input.cols) ? Math.max(2, Math.trunc(input.cols)) : existing.cols;
        const rows = typeof input.rows === 'number' && Number.isFinite(input.rows) ? Math.max(2, Math.trunc(input.rows)) : existing.rows;
        if (cols !== existing.cols || rows !== existing.rows) {
          try {
            existing.pty.resize(cols, rows);
            existing.cols = cols;
            existing.rows = rows;
          } catch {
            // ignore resize failures
          }
        }
        return { ok: true, terminalId: existingId, reused: true };
      }
    }

    // Enforce maxSessions by evicting the oldest idle session first.
    const maxSessions = Math.max(1, Math.trunc(config.maxSessions));
    if (sessionsById.size >= maxSessions) {
      let oldest: PtySession | null = null;
      for (const session of sessionsById.values()) {
        if (!oldest || session.lastActivityAtMs < oldest.lastActivityAtMs) {
          oldest = session;
        }
      }
      if (oldest) {
        closeById(oldest.terminalId);
      }
    }

    const terminalId = randomUUID();
    const cols = typeof input.cols === 'number' && Number.isFinite(input.cols) ? Math.max(2, Math.trunc(input.cols)) : config.defaultCols;
    const rows = typeof input.rows === 'number' && Number.isFinite(input.rows) ? Math.max(2, Math.trunc(input.rows)) : config.defaultRows;

    const shell = input.launch ?? resolveTerminalShell(env, platform);

    let pty: PtyProcess;
    try {
      pty = params.ptyProvider.spawn({
        file: shell.file,
        args: [...shell.args],
        options: {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: input.cwd,
          env: {
            ...resolveTerminalSpawnEnv(env),
            ...(input.launch?.env ?? {}),
          },
          encoding: 'utf8',
        },
      });
    } catch (error) {
      return okDisabled('terminal_spawn_failed');
    }

    const buffer: EventBuffer = { baseCursor: 0, events: [], bytes: 0 };
    const urlDetector = createTerminalUrlDetector({ bufferLimit: config.urlParseBufferLimit });
    const session: PtySession = {
      terminalId,
      terminalKey: input.terminalKey,
      cwd: input.cwd,
      cols,
      rows,
      pty,
      disposables: [],
      buffer,
      ended: false,
      lastActivityAtMs: now(),
      urlDetector,
      outputWaiters: new Set(),
      repaintable: input.repaintable === true,
      heldInput: input.readsOnceItDraws === true ? '' : null,
    };

    session.disposables.push(
      pty.onData((data) => {
        session.lastActivityAtMs = now();
        const text = String(data ?? '');
        if (text) {
          const chunks = splitByApproxBytesUtf8(text, config.maxWriteChunkBytes);
          for (const chunk of chunks) {
            pushEvent(session.buffer, { t: 'data', data: chunk }, config);
          }
          const urls = urlDetector.ingest(text);
          for (const url of urls) {
            pushEvent(session.buffer, { t: 'url', ...url }, config);
          }
          wakeOutputWaiters(session);
          const typedBefore = session.heldInput;
          session.heldInput = null;
          if (typedBefore) writeToProgram(session, typedBefore);
        }
      }),
    );

    session.disposables.push(
      pty.onExit((e) => {
        session.lastActivityAtMs = now();
        session.ended = true;
        session.heldInput = null;
        pushEvent(session.buffer, { t: 'exit', exitCode: e.exitCode ?? null, signal: typeof e.signal === 'number' ? e.signal : null }, config);
        wakeOutputWaiters(session);
      }),
    );

    sessionsById.set(terminalId, session);
    terminalIdByKey.set(input.terminalKey, terminalId);

    if (!input.launch && input.initialCommand && input.initialCommand.trim()) {
      const cmd = input.initialCommand.endsWith('\n') ? input.initialCommand : `${input.initialCommand}\n`;
      try {
        pty.write(cmd);
      } catch {
        // ignore
      }
    }

    return { ok: true, terminalId, reused: false };
  };

  const restart = (input: TerminalPtyEnsureInput): EnsureOk | ErrorResult => {
    reapIdle();
    const existing = terminalIdByKey.get(input.terminalKey) ?? null;
    if (existing) {
      closeById(existing);
    }
    return ensure({
      terminalKey: input.terminalKey,
      cwd: input.cwd,
      cols: input.cols,
      rows: input.rows,
      initialCommand: input.initialCommand,
      launch: input.launch,
      repaintable: input.repaintable,
      readsOnceItDraws: input.readsOnceItDraws,
    });
  };

  const readNow = (input: Readonly<{ terminalId: string; cursor: number; maxBytes: number; maxEvents: number }>): ReadOk | ErrorResult => {
    reapIdle();
    const session = sessionsById.get(input.terminalId);
    if (!session) return okDisabled('terminal_not_found');
    session.lastActivityAtMs = now();
    const { events, nextCursor, done } = readFromBuffer({
      buffer: session.buffer,
      cursor: input.cursor,
      maxBytes: input.maxBytes,
      maxEvents: input.maxEvents,
      done: session.ended,
    });
    return { ok: true, terminalId: input.terminalId, events, nextCursor, done };
  };

  const read = async (input: Readonly<{ terminalId: string; cursor: number; maxBytes: number; maxEvents: number; waitMs?: number }>): Promise<ReadOk | ErrorResult> => {
    const first = readNow(input);
    const waitMs = Math.max(0, Math.trunc(input.waitMs ?? 0));
    const session = sessionsById.get(input.terminalId);
    if (!first.ok || first.events.length > 0 || first.done || waitMs === 0 || !session) return first;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        session.outputWaiters.delete(wake);
        resolve();
      }, waitMs);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      session.outputWaiters.add(wake);
    });
    session.lastActivityAtMs = now();
    const after = readNow(input);
    return after.ok ? { ...after, waited: true } : after;
  };

  const inputData = (input: Readonly<{ terminalId: string; data: string }>): SimpleOk | ErrorResult => {
    reapIdle();
    const session = sessionsById.get(input.terminalId);
    if (!session) return okDisabled('terminal_not_found');
    if (session.ended) return okDisabled('terminal_not_found');
    session.lastActivityAtMs = now();
    const data = String(input.data ?? '');
    if (session.heldInput !== null) {
      session.heldInput += data;
      return { ok: true };
    }
    return writeToProgram(session, data) ? { ok: true } : okDisabled('terminal_not_found');
  };

  const resize = (input: Readonly<{ terminalId: string; cols: number; rows: number }>): SimpleOk | ErrorResult => {
    reapIdle();
    const session = sessionsById.get(input.terminalId);
    if (!session) return okDisabled('terminal_not_found');
    if (session.ended) return okDisabled('terminal_not_found');
    session.lastActivityAtMs = now();
    try {
      session.pty.resize(input.cols, input.rows);
      session.cols = input.cols;
      session.rows = input.rows;
      return { ok: true };
    } catch {
      return okDisabled('terminal_not_found');
    }
  };

  const close = (input: Readonly<{ terminalId: string }>): SimpleOk | ErrorResult => closeById(input.terminalId);

  // The window-change signal goes to the terminal's process group, as the kernel sends it on a real resize: the
  // launched program and the tmux client it runs both get it, and the client redraws in full (a same-size resize
  // sends no signal at all). A helper process that owns the terminal sends it itself. Windows terminals have no
  // process groups.
  const repaint = (input: Readonly<{ terminalId: string }>): Readonly<{ ok: true; cursor: number }> | ErrorResult => {
    reapIdle();
    const session = sessionsById.get(input.terminalId);
    if (!session || session.ended) return okDisabled('terminal_not_found');
    const { pid, redraw } = session.pty;
    const signalWindowChange = redraw
      ?? (typeof pid === 'number' && pid > 0 ? () => signalProcessGroup(pid, 'SIGWINCH') : null);
    if (!session.repaintable || platform === 'win32' || signalWindowChange === null) {
      return okDisabled('terminal_repaint_unsupported');
    }
    session.lastActivityAtMs = now();
    const cursor = session.buffer.baseCursor + session.buffer.events.length;
    try {
      signalWindowChange();
    } catch {
      return okDisabled('terminal_not_found');
    }
    return { ok: true, cursor };
  };

  return {
    ensure,
    restart,
    read,
    input: inputData,
    resize,
    close,
    repaint,
  };
}
