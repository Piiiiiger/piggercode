import { appendFileSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import { fakeServerSession } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';
import type { OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';

import {
  CODEX_ANSWERING_SCREEN,
  CODEX_COMMAND_CENTER_SCREEN,
  CODEX_OPEN_ELSEWHERE_SCREEN,
  CODEX_START_SCREEN,
  CODEX_STARTING_TOOLS_SCREEN,
  CODEX_TRANSCRIPT_SCREEN,
  CODEX_TRUST_SCREEN,
} from './__fixtures__/codexScreens';
import { followCodexTerminal, readCodexWindowTitle } from './codexTerminalFollower';

const FIRST = '01a1c03e-91d3-7dc3-a965-9f0c6ff6e973';
const NEXT = '01a1c040-0000-7000-8000-000000000002';
const SUBAGENT = '01a1c041-0000-7000-8000-000000000003';
const THIRD = '01a1c042-0000-7000-8000-000000000005';
const FOURTH = '01a1c043-0000-7000-8000-000000000006';
/** Codex 0.180.0 cuts each part of its title: the id to 32 characters with its "...", a name to 48, a folder to 24. */
const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 3)}...` : text);
const titleOf = (threadId: string, name = threadId, folder = 'repo') => `${cut(threadId, 32)} | ${cut(name, 48)} | ${cut(folder, 24)}`;

/** The terminal's title until Codex sets its own: the computer's name. */
const TITLE_BEFORE = 'my-computer';
const DRAFT_SCREEN = '\u001b[1m›\u001b[0m no, look at the tests first';
/** The main screen with that text in its input box. */
const withDraft = (draft: string) => CODEX_START_SCREEN.replace(/\u001b\[2mAsk Codex to do anything/, draft);
const SIGN_IN_MENU = '  Welcome to Codex\n\n> 1. Sign in with ChatGPT\n  2. Sign in with Device Code\n';

const dirs: string[] = [];
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function codexHome(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'codex-terminal-'));
  dirs.push(dir);
  return dir;
}

/** The time a conversation id begins with: when Codex made it. */
const beganAt = (threadId: string) => new Date(Number.parseInt(threadId.replaceAll('-', '').slice(0, 12), 16));
/** The id of a conversation begun now. */
function newThreadId(): string {
  const time = Date.now().toString(16).padStart(12, '0');
  return `${time.slice(0, 8)}-${time.slice(8)}-7000-8000-000000000004`;
}

/** A conversation as Codex keeps it: its rollout, and its name in the index. Returns the rollout. */
async function conversation(
  home: string,
  threadId: string,
  name: string | null,
  meta: Record<string, unknown> = {},
): Promise<string> {
  const began = beganAt(threadId);
  const [year, month, day] = [began.getFullYear(), began.getMonth() + 1, began.getDate()].map((part) => String(part).padStart(2, '0'));
  const file = join(home, 'sessions', year!, month!, day!, `rollout-${year}-${month}-${day}T09-00-00-${threadId}.jsonl`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ type: 'session_meta', payload: { id: threadId, cwd: '/work/repo', ...meta } })}\n`);
  if (name) await rename(home, threadId, name);
  return file;
}

/** What codex 0.180.0 records of a turn it ends with an error; without one the turn went well. */
const REFUSED = {
  message: 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 6:41 AM.',
  codex_error_info: 'usage_limit_exceeded',
};
const turn = (endedAtMs: number, error?: Readonly<{ message: string; codex_error_info: unknown }>): string => [
  { type: 'task_started', turn_id: 'turn-1', started_at: Math.floor(endedAtMs / 1000) },
  { type: 'token_count', info: null },
  { type: 'task_complete', turn_id: 'turn-1', last_agent_message: error ? null : 'Done.', ...(error ? { error } : {}) },
].map((payload) => `${JSON.stringify({ timestamp: new Date(endedAtMs).toISOString(), type: 'event_msg', payload })}\n`).join('');

async function rename(home: string, threadId: string, name: string): Promise<void> {
  await appendFile(join(home, 'session_index.jsonl'), `${JSON.stringify({ id: threadId, thread_name: name, updated_at: '2026-11-10T00:00:00Z' })}\n`);
}

/** A Codex in the terminal: `terminal` is what tmux shows of it, the rest is what the follower told. */
async function follow(options: Readonly<{
  home?: string;
  initialThreadId?: string | null;
  screen?: string | null;
  firstScreens?: ReadonlyArray<string | null>;
  title?: string | null;
  paneWasEmptied?: boolean;
  isSwitchInProgress?: () => boolean;
  promptToEnter?: string;
  isPromptFromUser?: boolean;
  /** How entering a text in the terminal goes, one after another; it works after these. */
  entered?: ReadonlyArray<Awaited<ReturnType<OwnTerminalPane['typeLine']>>>;
  onTyped?: () => void;
  intervalMs?: number;
}> = {}) {
  const home = options.home ?? await codexHome();
  const terminal: { screen: string | null; title: string | null; /** What it shows before that, for one reading each. */ first: Array<string | null> } = {
    screen: options.screen ?? null,
    title: options.title === undefined ? TITLE_BEFORE : options.title,
    first: [...options.firstScreens ?? []],
  };
  const server = fakeServerSession();
  const activities: NativeTerminalActivity[] = [];
  const conversationIds: Array<string | null> = [options.initialThreadId ?? null];
  const events: string[] = [];
  const typed: string[] = [];
  const limitHits: Array<Readonly<{ threadId: string | null; atMs: number }>> = [];
  let looks = 0;
  /** Until the follower has seen the terminal as it is now. */
  const looked = async (): Promise<void> => {
    const before = looks;
    await vi.waitFor(() => expect(looks).toBeGreaterThan(before + 2), { timeout: 4_000, interval: 5 });
  };
  const known = <T>(list: T[], next: T): void => {
    if (JSON.stringify(list.at(-1)) !== JSON.stringify(next)) list.push(next);
  };
  stops.push(followCodexTerminal({
    session: server.session,
    codexHome: home,
    initialThreadId: options.initialThreadId ?? null,
    promptToEnter: options.promptToEnter ?? null,
    isPromptFromUser: options.isPromptFromUser ?? false,
    pane: {
      readScreen: async () => (terminal.first.length > 0 ? terminal.first.shift()! : terminal.screen),
      typeLine: async (text) => {
        typed.push(text);
        options.onTyped?.();
        return options.entered?.[typed.length - 1] ?? { success: true };
      },
    },
    paneWasEmptied: options.paneWasEmptied ?? true,
    isSwitchInProgress: options.isSwitchInProgress ?? (() => false),
    reportActivity: (activity) => {
      if (activity.kind !== 'unknown') known(activities, activity);
    },
    onConversationId: (threadId) => known(conversationIds, threadId),
    onLimitHit: (atMs) => limitHits.push({ threadId: conversationIds.at(-1) ?? null, atMs }),
    onStarted: () => events.push('started'),
    onMainScreen: () => events.push('main screen'),
    readWindowTitle: async () => {
      looks += 1;
      return terminal.title;
    },
    intervalMs: options.intervalMs ?? 10,
    startupIntervalMs: 5,
  }));
  return { terminal, server, activities, conversationIds, limitHits, events, typed, looked };
}

const aMoment = () => new Promise((resolve) => setTimeout(resolve, 60));

describe('readCodexWindowTitle', () => {
  // The titles codex 0.180.0 showed in tmux with `tui.terminal_title=["activity","thread-id","thread-title","project-name"]`.
  it('reads the conversation Codex shows and what it is doing', () => {
    const idPrefix = '01a1c03e-91d3-7dc3-a965-9f0c6';
    expect(readCodexWindowTitle(titleOf(FIRST, 'Fix login'))).toEqual({ activity: { kind: 'idle' }, threadIdPrefix: idPrefix });
    expect(readCodexWindowTitle(`\u280b ${titleOf(FIRST, 'A | B')}`)).toEqual({ activity: { kind: 'working' }, threadIdPrefix: idPrefix });
    for (const mark of ['!', '.']) {
      expect(readCodexWindowTitle(`[ ${mark} ] Action Required | ${titleOf(FIRST)}`))
        .toEqual({ activity: { kind: 'waiting', on: 'permission' }, threadIdPrefix: idPrefix });
    }
    expect(readCodexWindowTitle(FIRST)).toEqual({ activity: { kind: 'idle' }, threadIdPrefix: FIRST });
  });

  it('reads a title that shows no conversation yet', () => {
    for (const title of ['repo', 'Fix login | repo', 'deadbeef | repo', '']) {
      expect(readCodexWindowTitle(title)).toEqual({ activity: { kind: 'idle' }, threadIdPrefix: null });
    }
    expect(readCodexWindowTitle('\u280b repo')).toEqual({ activity: { kind: 'working' }, threadIdPrefix: null });
  });
});

describe('followCodexTerminal: the conversation', () => {
  it('records the conversation the terminal shows whatever its name and folder, and follows it to the next', async () => {
    const home = await codexHome();
    const longName = 'Work out why the login page forgets the user after the relay restarts';
    await conversation(home, FIRST, longName, { cwd: '/work/repo/packages/web' });
    const { terminal, server, conversationIds, activities } = await follow({ home });

    terminal.title = `\u2839 ${titleOf(FIRST, longName, 'a-folder-with-quite-a-long-name')}`;
    await vi.waitFor(() => expect(server.metadata()).toMatchObject({
      codexSessionId: FIRST,
      summary: { text: longName },
      providerSessionInfoV1: { provider: 'codex', sessionId: FIRST, title: longName },
    }));
    terminal.title = titleOf(FIRST, longName);
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'working' }, { kind: 'idle' }]));

    // `/new`: Codex writes the new conversation with its first message. Until then nothing can go on with it, nor
    // with the last one; the session keeps the last one to reopen.
    terminal.title = titleOf(NEXT);
    await vi.waitFor(() => expect(conversationIds).toEqual([null, FIRST, null]));
    expect(server.metadata()).toMatchObject({ codexSessionId: FIRST });
    await conversation(home, NEXT, 'Release notes');
    await vi.waitFor(() => expect(server.metadata()).toMatchObject({ codexSessionId: NEXT, summary: { text: 'Release notes' } }));
    expect(conversationIds).toEqual([null, FIRST, null, NEXT]);
  });

  it('keeps a reopened conversation and takes its renames', async () => {
    const home = await codexHome();
    await conversation(home, FIRST, 'Fix login');
    const { server, conversationIds } = await follow({ home, initialThreadId: FIRST, title: titleOf(FIRST, 'Fix login') });

    await vi.waitFor(() => expect(server.metadata()).toMatchObject({ summary: { text: 'Fix login' } }));
    await rename(home, FIRST, 'Login fix');
    await vi.waitFor(() => expect(server.metadata()).toMatchObject({
      summary: { text: 'Login fix' },
      providerSessionInfoV1: { sessionId: FIRST, title: 'Login fix' },
    }));
    expect(conversationIds).toEqual([FIRST]);
  });

  it('keeps the conversation while the user looks at one of its subagents', async () => {
    const home = await codexHome();
    await conversation(home, FIRST, 'Fix login');
    await conversation(home, SUBAGENT, null, { source: { subagent: { thread_spawn: { parent_thread_id: FIRST } } } });
    const { terminal, server, conversationIds } = await follow({ home, title: titleOf(FIRST, 'Fix login') });
    await vi.waitFor(() => expect(conversationIds).toEqual([null, FIRST]));

    terminal.title = titleOf(SUBAGENT);
    await vi.waitFor(() => expect(conversationIds).toEqual([null, FIRST, null, FIRST]));
    await aMoment();
    // Known for what it is now: the switcher is not told again and again that the conversation is unknown.
    expect(conversationIds).toEqual([null, FIRST, null, FIRST]);
    expect(server.metadata()).toMatchObject({ codexSessionId: FIRST });
  });

  it('records the conversation and its name again after a write the relay rejected', async () => {
    const home = await codexHome();
    await conversation(home, FIRST, 'Fix login');
    const { terminal, server } = await follow({ home });
    vi.mocked(server.session.updateMetadata)
      .mockRejectedValueOnce(new Error('relay away'))
      .mockRejectedValueOnce(new Error('relay away'));
    terminal.title = titleOf(FIRST, 'Fix login');

    await vi.waitFor(() => expect(server.metadata()).toMatchObject({
      codexSessionId: FIRST,
      providerSessionInfoV1: { sessionId: FIRST, title: 'Fix login' },
    }));
  });
});

describe('followCodexTerminal: a used-up limit', () => {
  it('tells of each turn that was refused since it follows the conversation, and of nothing else', async () => {
    const home = await codexHome();
    const file = await conversation(home, FIRST, 'Fix login');
    // The refusal the conversation goes on after, on another account.
    await appendFile(file, turn(Date.now() - 60_000, REFUSED));
    const { limitHits } = await follow({ home, initialThreadId: FIRST, screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await aMoment();
    expect(limitHits).toEqual([]);

    const [first, second] = [Date.now() + 1_000, Date.now() + 2_000];
    await appendFile(file, turn(first, REFUSED));
    await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: FIRST, atMs: first }]));
    await appendFile(file, `${JSON.stringify({ type: 'event_msg', payload: { type: 'thread_name_updated' } })}\n`);
    await aMoment();
    expect(limitHits).toHaveLength(1);

    // In the same words, whether the first one is still on the screen or not.
    await appendFile(file, turn(second, REFUSED));
    await vi.waitFor(() => expect(limitHits.slice(1)).toEqual([{ threadId: FIRST, atMs: second }]));

    // Another error, a turn that went well after a refusal, and one that began since.
    await appendFile(file, turn(second + 1_000, { message: 'stream disconnected', codex_error_info: { http_connection_failed: { http_status_code: 502 } } }));
    await aMoment();
    await appendFile(file, turn(second + 2_000, REFUSED) + turn(second + 3_000));
    await aMoment();
    await appendFile(file, turn(second + 4_000, REFUSED) + turn(second + 5_000).split('\n')[0] + '\n');
    await aMoment();
    expect(limitHits).toHaveLength(2);
  });

  it('takes the refusals of a conversation opened in the terminal for its history, also when another terminal has just written them', async () => {
    const home = await codexHome();
    await conversation(home, FIRST, 'Fix login');
    const { terminal, conversationIds, limitHits, looked } = await follow({ home, initialThreadId: FIRST, screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await aMoment();
    const file = await conversation(home, NEXT, null);
    await appendFile(file, turn(Date.now(), REFUSED));
    await aMoment();

    terminal.title = titleOf(NEXT);
    await vi.waitFor(() => expect(conversationIds.at(-1)).toBe(NEXT));
    await aMoment();
    expect(limitHits).toEqual([]);

    // `/new`, with nothing asked there yet, and back: meanwhile another terminal had the last one.
    terminal.title = titleOf(newThreadId());
    await vi.waitFor(() => expect(conversationIds.at(-1)).toBeNull());
    await appendFile(file, turn(Date.now(), REFUSED));
    await looked();
    terminal.title = titleOf(NEXT);
    await vi.waitFor(() => expect(conversationIds.at(-1)).toBe(NEXT));
    await looked();
    expect(limitHits).toEqual([]);

    const refusedAtMs = Date.now() + 1_000;
    await appendFile(file, turn(refusedAtMs, REFUSED));
    await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: NEXT, atMs: refusedAtMs }]));
  });

  it('takes a new conversation refused before the next look for its own, in the words the last one was refused in', async () => {
    const home = await codexHome();
    const file = await conversation(home, FIRST, 'Fix login');
    const { terminal, limitHits } = await follow({ home, initialThreadId: FIRST, screen: CODEX_START_SCREEN, title: titleOf(FIRST), intervalMs: 250 });
    const first = Date.now() + 1;
    await appendFile(file, turn(first, REFUSED));
    await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: FIRST, atMs: first }]));

    // `/new` and a quick first message, between two looks at the terminal; by then Codex asks something over its input box,
    // and tmux does not answer once.
    const quick = newThreadId();
    const next = Date.now() + 1;
    await appendFile(await conversation(home, quick, null), turn(next, REFUSED));
    const question = 'Ask the owner for more?\n› 1. Yes\n  2. No';
    Object.assign(terminal, { title: titleOf(quick), first: [question, null], screen: question });
    await vi.waitFor(() => expect(limitHits.slice(1)).toEqual([{ threadId: quick, atMs: next }]));
    terminal.screen = CODEX_START_SCREEN;

    // `/new` and a first message only some looks later: until then Codex shows the conversation and has no file of it.
    const slow = newThreadId().replace(/4$/, '5');
    terminal.title = titleOf(slow);
    await new Promise((resolve) => setTimeout(resolve, 600));
    const last = Date.now() + 1;
    await appendFile(await conversation(home, slow, null), turn(last, REFUSED));
    await vi.waitFor(() => expect(limitHits.slice(2)).toEqual([{ threadId: slow, atMs: last }]));
  });

  it('leaves a refusal to the terminal that has the conversation open', async () => {
    const home = await codexHome();
    const { terminal, limitHits, looked } = await follow({ home, title: 'repo', screen: CODEX_START_SCREEN });
    let file = '';
    /** Refused there, and opened here before the next look. */
    const open = async (threadId: string, first: Array<string | null>, screen: string): Promise<void> => {
      file = await conversation(home, threadId, 'Fix login');
      appendFileSync(file, turn(Date.now(), REFUSED));
      Object.assign(terminal, { title: titleOf(threadId), first, screen });
      await looked();
    };
    // Free again by the second look, when the first one could not tell: codex 0.180.0 shows an empty screen for a moment, or tmux did not answer.
    await open(FIRST, [''], CODEX_START_SCREEN);
    await open(NEXT, [null], CODEX_START_SCREEN);
    // Open there for longer. A Codex that starts with the conversation shows the input box of its start screen for a moment;
    // then tmux does not answer, or `esc` or `^t` hides that it is open elsewhere.
    for (const [threadId, first] of [
      [THIRD, [CODEX_OPEN_ELSEWHERE_SCREEN, CODEX_COMMAND_CENTER_SCREEN]],
      [FOURTH, [CODEX_START_SCREEN, null, CODEX_TRANSCRIPT_SCREEN, CODEX_COMMAND_CENTER_SCREEN]],
    ] as const) {
      await open(threadId, [...first], CODEX_OPEN_ELSEWHERE_SCREEN);
      await vi.waitFor(() => expect(terminal.first).toEqual([]));
      await looked();
      // Refused there again, closed there and taken over here with `r`, all since the last look.
      appendFileSync(file, turn(Date.now(), REFUSED));
      terminal.screen = CODEX_START_SCREEN;
      await looked();
    }
    expect(limitHits).toEqual([]);

    // From then on it is refused here, whatever its screen shows.
    const atMs = Date.now() + 1_000;
    terminal.screen = null;
    appendFileSync(file, turn(atMs, REFUSED));
    await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: FOURTH, atMs }]));
  });

  // Root may read any file.
  it.skipIf(process.getuid?.() === 0)('takes a refusal at a later look when the file could not be found or read at this one', async () => {
    const home = await codexHome();
    const file = await conversation(home, FIRST, 'Fix login');
    const day = dirname(file);
    await chmod(day, 0o000);
    const { terminal, limitHits, looked } = await follow({ home, initialThreadId: FIRST, screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await aMoment();
    await chmod(day, 0o700);
    await aMoment();
    const refusedAtMs = Date.now() + 1_000;
    await chmod(file, 0o200);
    await appendFile(file, turn(refusedAtMs, REFUSED));
    await aMoment();
    expect(limitHits).toEqual([]);

    await chmod(file, 0o600);
    await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: FIRST, atMs: refusedAtMs }]));

    // When it is taken over from another terminal just then, what was refused there stays that one's.
    const other = await conversation(home, NEXT, 'Release notes');
    Object.assign(terminal, { screen: CODEX_OPEN_ELSEWHERE_SCREEN, title: titleOf(NEXT) });
    await looked();
    appendFileSync(other, turn(Date.now(), REFUSED));
    await chmod(other, 0o200);
    terminal.screen = CODEX_START_SCREEN;
    await looked();
    await chmod(other, 0o600);
    await looked();
    expect(limitHits).toHaveLength(1);
  });
});

describe('followCodexTerminal: the start', () => {
  it('tells the user about a question before the main screen, and takes it back once the main screen shows', async () => {
    // Its input box is there before it has read its login: no sign that it runs with it, nor of its main screen.
    const { terminal, activities, events } = await follow({ screen: CODEX_START_SCREEN });
    await aMoment();
    expect(activities).toEqual([]);
    expect(events).toEqual([]);

    // Asking about the folder, Codex runs with its login: an account switch does not go back.
    terminal.screen = CODEX_TRUST_SCREEN;
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'waiting', on: 'question', atStartup: true }]));
    expect(events).toEqual(['started']);
    terminal.screen = CODEX_START_SCREEN;
    await aMoment();
    expect(events).toEqual(['started']);

    // With its main screen Codex sets its own title, first without a conversation.
    terminal.title = 'repo';
    await vi.waitFor(() => expect(events).toEqual(['started', 'main screen']));
    expect(activities).toEqual([{ kind: 'waiting', on: 'question', atStartup: true }, { kind: 'idle' }]);
  });

  it('takes a turn from the first look on, and an approval in it for no question from before the main screen', async () => {
    const reopened = await follow({ title: titleOf(FIRST) });
    await vi.waitFor(() => expect(reopened.events).toEqual(['started', 'main screen']));
    expect(reopened.activities).toEqual([{ kind: 'idle' }]);

    const working = await follow({ screen: CODEX_ANSWERING_SCREEN, title: `\u280b ${titleOf(FIRST)}` });
    await vi.waitFor(() => expect(working.activities).toEqual([{ kind: 'working' }]));

    const approval = await follow({ screen: CODEX_TRUST_SCREEN });
    await vi.waitFor(() => expect(approval.activities).toHaveLength(1));
    approval.terminal.screen = 'Allow Codex to run `ls`?\n› 1. Yes\n  2. No';
    approval.terminal.title = `[ ! ] Action Required | ${titleOf(FIRST)}`;
    await vi.waitFor(() => expect(approval.activities.at(-1)).toEqual({ kind: 'waiting', on: 'permission' }));
    await aMoment();
    expect(approval.activities.map((activity) => activity.kind)).toEqual(['waiting', 'waiting']);
    expect(approval.events).toEqual(['started', 'main screen']);
  });

  it('takes Codex starting its tools for no turn: nothing was asked of it, so nothing finishes', async () => {
    const { terminal, activities } = await follow({ screen: CODEX_STARTING_TOOLS_SCREEN, title: `\u280b ${titleOf(FIRST)}` });
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'idle' }]));
    await aMoment();
    expect(activities).toEqual([{ kind: 'idle' }]);

    // A turn, with something over its last words for a moment: it goes on.
    terminal.screen = CODEX_ANSWERING_SCREEN;
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'idle' }, { kind: 'working' }]));
    terminal.screen = CODEX_STARTING_TOOLS_SCREEN;
    await aMoment();
    expect(activities).toEqual([{ kind: 'idle' }, { kind: 'working' }]);
  });

  it('leaves a sign-in menu to an account switch that is still under way, and to the user after it', async () => {
    let switching = true;
    const { activities, events } = await follow({ screen: SIGN_IN_MENU, isSwitchInProgress: () => switching });
    await aMoment();
    // The switcher goes back by itself: no push for a menu that is about to go.
    expect(activities).toEqual([]);
    expect(events).toEqual([]);

    switching = false;
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'waiting', on: 'question', atStartup: true }]));
    expect(events).toEqual([]);
  });

  it('takes nothing an earlier Codex left in the terminal for this one', async () => {
    const left = titleOf(FIRST, 'Fix login');
    const { terminal, activities, events } = await follow({
      initialThreadId: FIRST,
      paneWasEmptied: false,
      screen: CODEX_STARTING_TOOLS_SCREEN,
      title: left,
    });
    await aMoment();
    expect(events).toEqual([]);
    expect(activities).toEqual([]);

    // Its own title: it works on something the earlier one did not.
    terminal.screen = CODEX_ANSWERING_SCREEN;
    terminal.title = `\u280b ${left}`;
    await vi.waitFor(() => expect(events).toEqual(['started', 'main screen']));
    terminal.title = left;
    await vi.waitFor(() => expect(activities).toEqual([{ kind: 'working' }, { kind: 'idle' }]));
  });
});

describe('followCodexTerminal: what a reopened conversation goes on with', () => {
  const promptToEnter = 'Continue where you left off.';

  it('enters it once, as soon as Codex shows its main screen', async () => {
    const { terminal, typed } = await follow({ initialThreadId: FIRST, screen: CODEX_START_SCREEN, promptToEnter });
    await aMoment();
    expect(typed).toEqual([]);
    Object.assign(terminal, { screen: CODEX_STARTING_TOOLS_SCREEN, title: `⠙ ${titleOf(FIRST)}` });
    await vi.waitFor(() => expect(typed).toEqual([promptToEnter]));
    Object.assign(terminal, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await aMoment();
    expect(typed).toEqual([promptToEnter]);
  });

  it('waits while Codex asks something or a menu covers the input box', async () => {
    const { terminal, typed } = await follow({
      initialThreadId: FIRST, screen: CODEX_START_SCREEN, title: `[ ! ] Action Required | ${titleOf(FIRST)}`, promptToEnter,
    });
    await aMoment();
    Object.assign(terminal, { screen: 'Select Model\n› 1. gpt-6.1-sol\n  2. gpt-6', title: titleOf(FIRST) });
    await aMoment();
    expect(typed).toEqual([]);
    terminal.screen = CODEX_START_SCREEN;
    await vi.waitFor(() => expect(typed).toEqual([promptToEnter]));
  });

  it('tries again while nothing of it reached the terminal, but not once some of it may have', async () => {
    const nothing = { success: false, reason: 'load_failed', duplicateRisk: 'none' } as const;
    const unclear = { success: false, reason: 'timeout', duplicateRisk: 'possible' } as const;
    const at = (...entered: Array<typeof nothing | typeof unclear>) => follow({
      initialThreadId: FIRST, promptToEnter, isPromptFromUser: true, screen: CODEX_START_SCREEN, title: titleOf(FIRST), entered,
    });
    const [later, once] = await Promise.all([at(nothing, nothing), at(unclear)]);
    await vi.waitFor(() => expect(later.typed).toEqual([promptToEnter, promptToEnter, promptToEnter]));
    await aMoment();
    expect(later.typed).toHaveLength(3);
    expect(once.typed).toEqual([promptToEnter]);
  });

  it('says that what the user asked for was not entered, until Codex works again', async () => {
    const unclear = { success: false, reason: 'timeout', duplicateRisk: 'possible' } as const;
    const notEntered = { kind: 'idle', promptNotEntered: true } as const;
    const at = (options: Parameters<typeof follow>[0]) => follow({
      initialThreadId: FIRST, promptToEnter, isPromptFromUser: true, screen: CODEX_START_SCREEN, title: titleOf(FIRST), ...options,
    });
    const [halfEntered, elsewhere, ofTheSwitcher] = await Promise.all([
      at({ entered: [unclear] }),
      // The user is in another conversation by then, where a turn runs.
      at({ screen: CODEX_ANSWERING_SCREEN, title: `⠙ ${titleOf(NEXT)}` }),
      at({ entered: [unclear], isPromptFromUser: false }),
    ]);

    await vi.waitFor(() => expect(halfEntered.activities).toEqual([{ kind: 'idle' }, notEntered]));
    await elsewhere.looked();
    expect(elsewhere.activities).toEqual([{ kind: 'working' }]);
    Object.assign(elsewhere.terminal, { screen: CODEX_START_SCREEN, title: titleOf(NEXT) });
    await vi.waitFor(() => expect(elsewhere.activities).toEqual([{ kind: 'working' }, notEntered]));
    await ofTheSwitcher.looked();
    expect(ofTheSwitcher.activities).toEqual([{ kind: 'idle' }]);

    Object.assign(halfEntered.terminal, { screen: CODEX_ANSWERING_SCREEN, title: `⠙ ${titleOf(FIRST)}` });
    await vi.waitFor(() => expect(halfEntered.activities.at(-1)).toEqual({ kind: 'working' }));
    Object.assign(halfEntered.terminal, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await vi.waitFor(() => expect(halfEntered.activities).toEqual([{ kind: 'idle' }, notEntered, { kind: 'working' }, { kind: 'idle' }]));
  });

  it('knows that what it entered was refused here, however fast', async () => {
    // Open elsewhere for some looks, or free again (or readable) between two readings of one look.
    for (const firstScreens of [Array(5).fill(CODEX_OPEN_ELSEWHERE_SCREEN), [CODEX_OPEN_ELSEWHERE_SCREEN], [null]]) {
      const home = await codexHome();
      const file = await conversation(home, FIRST, 'Fix login');
      const refusedAt: number[] = [];
      const { limitHits } = await follow({
        home, initialThreadId: FIRST, promptToEnter, isPromptFromUser: true, firstScreens, screen: CODEX_START_SCREEN, title: titleOf(FIRST),
        onTyped: () => {
          // Never in the millisecond the text is entered in: Codex asks its service first.
          refusedAt.push(Date.now() + 1);
          appendFileSync(file, turn(refusedAt[0]!, REFUSED));
        },
      });
      await vi.waitFor(() => expect(limitHits).toEqual([{ threadId: FIRST, atMs: refusedAt[0] }]));
    }
  });

  it('leaves it to a user who is quicker', async () => {
    const at = (screen: string, title: string) => follow({ initialThreadId: FIRST, promptToEnter, screen, title });
    const terminals = await Promise.all([
      at(DRAFT_SCREEN, titleOf(FIRST)),
      at(CODEX_ANSWERING_SCREEN, `⠙ ${titleOf(FIRST)}`),
      at(CODEX_START_SCREEN, titleOf(NEXT)),
      at(withDraft('\n  no, look at the tests first'), titleOf(FIRST)),
    ]);
    await aMoment();
    for (const { terminal } of terminals) Object.assign(terminal, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await aMoment();
    expect(terminals.map(({ typed }) => typed)).toEqual([[], [], [], []]);
  });

  it('does not enter it into a turn that began between two readings of one look', async () => {
    // The title spins already. The screen still has the user's draft at the first readings, and their turn at the next.
    const { terminal, typed, looked } = await follow({
      initialThreadId: FIRST, promptToEnter, isPromptFromUser: true, title: `⠙ ${titleOf(FIRST)}`,
      firstScreens: [DRAFT_SCREEN, DRAFT_SCREEN], screen: CODEX_ANSWERING_SCREEN,
    });
    await looked();
    expect(typed).toEqual([]);
    Object.assign(terminal, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await vi.waitFor(() => expect(typed).toEqual([promptToEnter]));
  });

  it('keeps what the user asked for with the new session until the input box is free', async () => {
    const { terminal, typed, looked } = await follow({
      initialThreadId: FIRST, promptToEnter, isPromptFromUser: true, screen: DRAFT_SCREEN, title: titleOf(FIRST),
    });
    await aMoment();
    terminal.title = `⠙ ${titleOf(FIRST)}`;
    await looked();
    terminal.screen = CODEX_ANSWERING_SCREEN;
    await looked();
    expect(typed).toEqual([]);
    Object.assign(terminal, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    await vi.waitFor(() => expect(typed).toEqual([promptToEnter]));
  });
});
