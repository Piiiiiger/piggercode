import { appendFile, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { accountSettingsParse, type TerminalAccountSessionRequestV1, type TerminalAccountSessionResponseV1 } from '@piggercode/protocol';
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  readConnectedServiceStateSharingManifest,
  writeConnectedServiceStateSharingManifest,
} from '@/daemon/connectedServices/stateSharing/connectedServiceStateSharingManifest';
import type { NativeTerminalActivity } from '@/terminal/nativeTerminal/nativeTerminalActivityReporter';
import { configOptionOverrides, fakeServerSession, NO_CONTROLS } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';

import {
  CODEX_LIMIT_SCREEN,
  CODEX_OPEN_ELSEWHERE_SCREEN,
  CODEX_START_SCREEN,
  CODEX_TRUST_SCREEN,
} from './__fixtures__/codexScreens';
import { codexNativeTerminal, planCodexNativeTerminalLaunch } from './codexNativeTerminal';

/** The terminal Codex runs in, and the daemon: what is outside this process. */
const outside = vi.hoisted(() => ({
  screen: '',
  title: '',
  /** What was pasted into the terminal and sent with Enter. */
  entered: [] as string[],
  daemon: (_request: TerminalAccountSessionRequestV1): TerminalAccountSessionResponseV1 => ({ ok: true }),
}));
vi.mock('@/integrations/tmux', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/integrations/tmux')>(),
  TmuxUtilities: class {
    private buffer = '';
    async executeTmuxCommand(args: string[], ...[, , , , stdin]: Array<string | undefined>) {
      const answer = (stdout: string) => ({ returncode: 0, stdout, stderr: '', command: args });
      if (args[0] === 'capture-pane') return answer(outside.screen);
      if (args.includes('#{pane_title}')) return answer(`${outside.title}\n`);
      if (args[0] === 'send-keys' && args.includes('-R')) outside.screen = '';
      if (args[0] === 'select-pane') outside.title = args.at(-1) ?? '';
      if (args[0] === 'load-buffer') this.buffer = stdin ?? '';
      if (args[0] === 'send-keys' && args.includes('C-m')) outside.entered.push(this.buffer);
      return answer('');
    }
  },
}));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  sendDaemonTerminalAccountSession: async (request: TerminalAccountSessionRequestV1) => outside.daemon(request),
}));

const FIRST = '01a1c03e-91d3-7dc3-a965-9f0c6ff6e973';
const NEXT = '01a1c040-22b7-7a10-8c4d-3e5f60718293';
/** What every start adds: Codex's window title carries the conversation's id, which is how the session knows it. */
const TITLE_ARGS = ['-c', 'tui.terminal_title=["activity","thread-id","thread-title","project-name"]'];
/** Codex reads its login from the account's `auth.json`, whatever the user's own Codex keeps it in. */
const LOGIN_ARGS = ['-c', 'cli_auth_credentials_store="file"'];

describe('planCodexNativeTerminalLaunch', () => {
  it('starts a new conversation, with the text typed in the new-session screen as its first prompt', () => {
    expect(planCodexNativeTerminalLaunch({ resumeThreadId: null, firstPrompt: null, controls: NO_CONTROLS })).toEqual({ threadId: null, args: ['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS] });
    expect(planCodexNativeTerminalLaunch({ resumeThreadId: null, firstPrompt: '-v fix the login bug', controls: NO_CONTROLS }))
      .toEqual({ threadId: null, args: ['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS, '--', '-v fix the login bug'] });
  });

  it('reopens the conversation the session had, with what it is to go on with', () => {
    expect(planCodexNativeTerminalLaunch({ resumeThreadId: FIRST, firstPrompt: null, controls: NO_CONTROLS }))
      .toEqual({ threadId: FIRST, args: ['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS, 'resume', FIRST] });
    expect(planCodexNativeTerminalLaunch({ resumeThreadId: FIRST, firstPrompt: '- continue', controls: NO_CONTROLS }))
      .toEqual({ threadId: FIRST, args: ['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS, 'resume', FIRST, '--', '- continue'] });
  });

  it('writes the conversation into the terminal itself, new or reopened, so the pane keeps it', () => {
    for (const resumeThreadId of [null, FIRST]) {
      expect(planCodexNativeTerminalLaunch({ resumeThreadId, firstPrompt: 'hi', controls: NO_CONTROLS }).args[0]).toBe('--no-alt-screen');
    }
  });
});

describe('planCodexNativeTerminalLaunch with the new-session screen\'s choices', () => {
  it('starts codex with the chosen model, permissions, thinking and speed', () => {
    expect(planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: 'hi',
      controls: {
        ...NO_CONTROLS,
        modelId: 'gpt-6.1-sol',
        permissionMode: 'safe-yolo',
        configOptionOverrides: configOptionOverrides({ reasoning_effort: 'high', service_tier: 'fast' }),
      },
    }).args).toEqual([
      '--no-alt-screen',
      ...TITLE_ARGS,
      '--model', 'gpt-6.1-sol',
      '--ask-for-approval', 'never', '--sandbox', 'workspace-write',
      '-c', 'model_reasoning_effort="high"', '-c', 'service_tier="fast"',
      ...LOGIN_ARGS,
      '--', 'hi',
    ]);
  });

  it('leaves approvals and sandbox to the Codex config for 「CLI 设置」, and Standard speed to Codex', () => {
    expect(planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: null,
      controls: { ...NO_CONTROLS, permissionMode: 'default', configOptionOverrides: configOptionOverrides({ service_tier: 'standard' }) },
    }).args).toEqual(['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS]);
  });

  it('passes developer_instructions override when shared-folder terminal guidance is present', () => {
    expect(planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: 'hello',
      controls: NO_CONTROLS,
      developerInstructions: 'Use ssh laptop\nfor git grep.',
    }).args).toEqual([
      '--no-alt-screen',
      ...TITLE_ARGS,
      '-c',
      'developer_instructions="Use ssh laptop\\nfor git grep."',
      ...LOGIN_ARGS,
      '--',
      'hello',
    ]);
  });

  it('gives codex the account\'s subagent limit, and at 0 turns off both of its ways to run them', () => {
    const argsAt = (subagentLimit: number | null) => planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: null,
      controls: NO_CONTROLS,
      subagentLimit,
    }).args;
    expect(argsAt(null)).toEqual(['--no-alt-screen', ...TITLE_ARGS, ...LOGIN_ARGS]);
    expect(argsAt(3)).toEqual(['--no-alt-screen', ...TITLE_ARGS, '-c', 'agents.max_concurrent_threads_per_session=3', ...LOGIN_ARGS]);
    // Codex 0.180.0: with `multi_agent_v2` turned on in the user's config, `agents.enabled=false` alone leaves the tools.
    expect(argsAt(0)).toEqual(['--no-alt-screen', ...TITLE_ARGS, '-c', 'agents.enabled=false', '-c', 'features.multi_agent_v2=false', ...LOGIN_ARGS]);
  });

  it('reopens a conversation with the same choices', () => {
    expect(planCodexNativeTerminalLaunch({
      resumeThreadId: FIRST,
      firstPrompt: null,
      controls: { ...NO_CONTROLS, permissionMode: 'yolo', modelId: 'gpt-6.1-sol' },
    }).args).toEqual(['--no-alt-screen', ...TITLE_ARGS, '--model', 'gpt-6.1-sol', '--ask-for-approval', 'never', '--sandbox', 'danger-full-access', ...LOGIN_ARGS, 'resume', FIRST]);
  });

  it('gives every Codex the status panel on its command line, as an account\'s config has none', () => {
    const { args } = planCodexNativeTerminalLaunch({
      resumeThreadId: null,
      firstPrompt: null,
      controls: NO_CONTROLS,
      statuslineProvider: { command: '/opt/piggercode/node', args: ['/opt/piggercode/cliStatuslineEntrypoint.mjs', 'codex'] },
    });
    expect(args).toContain('features.tui_extensions_statusline=true');
    expect(args).toContain('tui.status_line_provider={server="piggercode_statusline",tool="statusline"}');
  });
});

describe('a Codex terminal with a connected account', () => {
  let root: string;
  let repo: string;
  let accountHome: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'codex-account-terminal-')));
    [repo, accountHome] = [join(root, 'repo'), join(root, 'account-a')];
    await Promise.all([repo, accountHome, join(root, 'bin')].map((dir) => mkdir(dir)));
    await writeFile(join(root, 'bin', 'codex'), '#!/bin/sh\n');
    await chmod(join(root, 'bin', 'codex'), 0o755);
    Object.assign(outside, { screen: '', title: '', entered: [], daemon: () => ({ ok: true }) });
    vi.stubEnv('PATH', `${join(root, 'bin')}:${process.env.PATH ?? ''}`);
    vi.stubEnv('TMUX', '/tmp/tmux-test/default,1,0');
    vi.stubEnv('TMUX_PANE', '%1');
    vi.stubEnv('CODEX_HOME', accountHome);
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, JSON.stringify([
      { kind: 'profile', serviceId: 'openai-codex', profileId: 'a', credentialRevision: null },
    ]));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it.each(['openai-codex', 'openai'])('runs on its %s account alone, whatever login the computer itself is set up with', async (serviceId) => {
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, JSON.stringify([{ kind: 'profile', serviceId, profileId: 'a' }]));
    vi.stubEnv('OPENAI_API_KEY', 'sk-computer');
    vi.stubEnv('CODEX_ACCESS_TOKEN', 'computer-token');
    vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:7890');
    const { env, cli } = await codexNativeTerminal.planLaunch({ directory: repo, resumeId: null, firstPrompt: null, controls: NO_CONTROLS });
    expect(env).not.toHaveProperty('OPENAI_API_KEY');
    expect(env).not.toHaveProperty('CODEX_ACCESS_TOKEN');
    // A network proxy says how to reach the internet, not whose account to use.
    expect(env).toMatchObject({ CODEX_HOME: accountHome, HTTP_PROXY: 'http://127.0.0.1:7890' });
    expect(cli.args).toContain('cli_auth_credentials_store="file"');
  });

  it('tells the user Codex asks whether to trust the folder, and keeps the answer for the next session', async () => {
    const userHome = join(root, 'user');
    await writeConnectedServiceStateSharingManifest(accountHome, {
      ...await readConnectedServiceStateSharingManifest(accountHome),
      configSourceHome: userHome,
    });
    const launch = await codexNativeTerminal.planLaunch({
      directory: repo,
      resumeId: null,
      firstPrompt: null,
      controls: NO_CONTROLS,
      audit: {
        promptFilePath: join(root, 'prompt.txt'),
        promptHookStateFilePath: join(root, 'prompt-hook-state.txt'),
        claudeHookCommand: 'true',
        httpAuditUrl: 'http://127.0.0.1:1/audit',
        mcpConfigFilePath: join(root, 'mcp.json'),
        mcpBridgeCommand: '/opt/piggercode/node',
        mcpBridgeArgs: ['/opt/piggercode/bridge.mjs'],
        mcpBridgeConfigFilePath: join(root, 'bridge.json'),
        cliCommand: '/opt/piggercode/node',
        cliArgs: ['/opt/piggercode/piggercode.mjs'],
      },
    });
    await launch.beforeStart?.();
    // Codex names a conversation only when config.toml knows every server the command line brings.
    expect(parse(await readFile(join(accountHome, 'config.toml'), 'utf8')).mcp_servers).toMatchObject({
      piggercode: { command: 'piggercode', enabled: false },
    });
    expect(launch.cli.args).toContain('mcp_servers.piggercode.enabled=true');

    Object.assign(outside, { screen: CODEX_START_SCREEN, title: 'my-computer' });
    const activities: NativeTerminalActivity[] = [];
    const stop = launch.follow({
      session: fakeServerSession().session,
      childPid: null,
      reportActivity: (activity) => activities.push(activity),
      reportStarted: () => undefined,
    });
    await vi.waitFor(() => expect(activities).not.toEqual([]));
    outside.screen = CODEX_TRUST_SCREEN;
    await vi.waitFor(() => expect(activities).toContainEqual({ kind: 'waiting', on: 'question', atStartup: true }));

    await appendFile(join(accountHome, 'config.toml'), `\n[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`);
    Object.assign(outside, { screen: CODEX_START_SCREEN, title: 'repo' });
    await vi.waitFor(async () => expect(parse(await readFile(join(userHome, 'config.toml'), 'utf8')))
      .toEqual({ projects: { [repo]: { trust_level: 'trusted' } } }), { timeout: 5_000 });
    expect(activities.at(-1)).toEqual({ kind: 'idle' });
    await stop();
  });

  const titleOf = (threadId: string): string => `${threadId.slice(0, 29)}... | Fix login | repo`;
  async function writeConversation(threadId: string): Promise<string> {
    const rollout = join(accountHome, 'sessions', '2026', '11', '10', `rollout-2026-11-10T09-00-00-${threadId}.jsonl`);
    await mkdir(dirname(rollout), { recursive: true });
    await writeFile(rollout, `${JSON.stringify({ type: 'session_meta', payload: { id: threadId } })}\n`);
    return rollout;
  }
  const refuseTurn = (rollout: string, atMs: number): Promise<void> => appendFile(rollout, `${JSON.stringify({
    timestamp: new Date(atMs).toISOString(),
    type: 'event_msg',
    payload: {
      type: 'task_complete',
      last_agent_message: null,
      error: { message: 'You’ve hit your usage limit.', codex_error_info: 'usage_limit_exceeded' },
    },
  })}\n`);

  /** A session in the conversation FIRST on account a. The daemon moves it to account b when it hears of a refused turn. */
  async function startSession(readLastInputAt: () => number, getAccountSettings?: () => ReturnType<typeof accountSettingsParse>) {
    const [nextHome, server] = [join(root, 'account-b'), fakeServerSession()];
    const requests: TerminalAccountSessionRequestV1[] = [];
    const isAsked = (kind: TerminalAccountSessionRequestV1['kind']): boolean => requests.some((request) => request.kind === kind);
    outside.daemon = (request) => {
      requests.push(request);
      if (request.kind === 'prepare_switch') return { ok: true, preparedEnv: { CODEX_HOME: nextHome } };
      if (request.kind !== 'signals') return { ok: true };
      if (!request.limitHit || isAsked('result')) return { ok: true, decision: { action: 'none' } };
      return {
        ok: true,
        decision: {
          action: 'switch',
          request: {
            requestId: 'request-1',
            toSelection: { kind: 'profile', serviceId: 'openai-codex', profileId: 'b' },
            reason: 'exhausted',
          },
          continuationPrompt: 'Continue where you left off.',
        },
      };
    };
    const rollout = await writeConversation(FIRST);
    Object.assign(outside, { screen: CODEX_START_SCREEN, title: titleOf(FIRST) });
    const launch = await codexNativeTerminal.planLaunch({
      directory: repo,
      resumeId: FIRST,
      firstPrompt: null,
      controls: NO_CONTROLS,
      ...(getAccountSettings ? { getAccountSettings } : {}),
    });

    type Spec = Parameters<Parameters<NonNullable<typeof launch.switcher>['start']>[0]['replace']>[0];
    const replacements: Array<Readonly<{ args: readonly string[]; screen: string; title: string }>> = [];
    const stops: Array<() => Promise<void>> = [];
    const start = (spec: Pick<Spec, 'follow'>) => {
      let markStarted: () => void = () => undefined;
      const started = new Promise<boolean>((resolve) => { markStarted = () => resolve(true); });
      stops.push(spec.follow({ session: server.session, childPid: null, reportActivity: () => undefined, reportStarted: markStarted }));
      return { exited: new Promise<number>(() => undefined), started, isRunning: () => true, settle: () => undefined };
    };
    const first = start(launch);
    stops.push(launch.switcher!.start({
      session: server.session,
      current: () => first,
      replace: async (spec) => {
        await spec.beforeStart?.();
        await stops.shift()!();
        await spec.beforeSpawn?.();
        replacements.push({ args: spec.cli.args, screen: outside.screen, title: outside.title });
        return { kind: 'running', cli: start(spec) };
      },
      isEnding: () => false,
      readLastInputAt: async () => readLastInputAt(),
    }));
    await first.started;
    await vi.waitFor(() => expect(isAsked('signals')).toBe(true), { timeout: 8_000 });
    return {
      firstArgs: launch.cli.args,
      rollout,
      requests,
      isAsked,
      replacements,
      banner: () => server.metadata().terminalAccountSwitchV1,
      stop: () => Promise.all(stops.map((stop) => stop())),
    };
  }

  it('goes on with the conversation on the next account when this one runs out, and takes nothing of the last Codex for the next', async () => {
    let sessionSubagentLimit = 4;
    const { firstArgs, rollout, isAsked, replacements, banner, stop } = await startSession(() => 0, () => accountSettingsParse({ sessionSubagentLimit }));
    expect(firstArgs).toContain('agents.max_concurrent_threads_per_session=4');

    // The next Codex starts with what the account has set by then.
    sessionSubagentLimit = 2;
    outside.screen = CODEX_LIMIT_SCREEN;
    await refuseTurn(rollout, Date.now());
    await vi.waitFor(() => expect(replacements).toHaveLength(1), { timeout: 10_000 });
    expect(replacements[0]!.args.slice(-2)).toEqual(['resume', FIRST]);
    expect(replacements[0]!.args).toContain('agents.max_concurrent_threads_per_session=2');
    expect(replacements[0]).toMatchObject({ screen: '', title: '' });
    expect(isAsked('result')).toBe(false);

    // Its input box alone does not say that it runs with the new login.
    outside.screen = CODEX_START_SCREEN;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(isAsked('result')).toBe(false);
    expect(outside.entered).toEqual([]);
    outside.title = titleOf(FIRST);
    await vi.waitFor(() => expect(banner()).toMatchObject({ state: 'switched', toAccountId: 'b' }), { timeout: 5_000 });
    await vi.waitFor(() => expect(outside.entered).toEqual(['Continue where you left off.']));
    await stop();
  }, 30_000);

  it('goes on with nothing another terminal had refused in a conversation it has open, but with what is refused here once it is free', async () => {
    let lastInputAt = 0;
    const { requests, replacements, stop } = await startSession(() => lastInputAt);

    // Refused there and opened here between two looks at the terminal, and within the second that tmux tells its last key by.
    const refusedAt = Date.now();
    const rollout = await writeConversation(NEXT);
    await refuseTurn(rollout, refusedAt);
    lastInputAt = Math.floor(refusedAt / 1_000) * 1_000;
    Object.assign(outside, { screen: CODEX_OPEN_ELSEWHERE_SCREEN, title: titleOf(NEXT) });
    await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ conversationId: NEXT }), { timeout: 10_000 });

    // Closed there, and opened here with `r` by a user who then left: tmux tells no last key without a client.
    lastInputAt = 0;
    outside.screen = CODEX_START_SCREEN;
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    expect(replacements).toEqual([]);
    expect(outside.entered).toEqual([]);

    await refuseTurn(rollout, Date.now());
    await vi.waitFor(() => expect(replacements.map(({ args }) => args.slice(-2))).toEqual([['resume', NEXT]]), { timeout: 10_000 });
    await stop();
  }, 30_000);
});
