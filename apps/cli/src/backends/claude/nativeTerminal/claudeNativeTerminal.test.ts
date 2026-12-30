import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  accountSettingsParse,
  type TerminalAccountSessionRequestV1,
  type TerminalAccountSessionResponseV1,
} from '@piggercode/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnthropicModelEntry } from '@/backends/claude/models/fetchAnthropicModels';
import { configOptionOverrides, fakeServerSession, NO_CONTROLS } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';
import type { OwnTerminalPane } from '@/terminal/nativeTerminal/ownTerminalPane';
import type { NativeTerminalCliSpec } from '@/terminal/nativeTerminal/runNativeTerminalSession';

const { fetchAnthropicModelsMock, readClaudeCodeNativeCredentialMock, toDaemon, outside } = vi.hoisted(() => ({
  fetchAnthropicModelsMock: vi.fn<(...args: unknown[]) => Promise<AnthropicModelEntry[] | null>>(),
  readClaudeCodeNativeCredentialMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
  /** What the terminal told the daemon, which is another process. */
  toDaemon: [] as TerminalAccountSessionRequestV1[],
  outside: {
    /** What the daemon answers. */
    daemonReply: null as ((request: TerminalAccountSessionRequestV1) => TerminalAccountSessionResponseV1) | null,
    /** What the tmux pane of the terminal shows; null for a terminal outside tmux. */
    screen: null as string | null,
  },
}));

vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  sendDaemonTerminalAccountSession: async (request: TerminalAccountSessionRequestV1) => {
    toDaemon.push(request);
    return outside.daemonReply?.(request) ?? { ok: true };
  },
}));

vi.mock('@/terminal/nativeTerminal/ownTerminalPane', () => ({
  createOwnTerminalPane: (): OwnTerminalPane | null => {
    const text = outside.screen;
    return text === null ? null : {
      readScreen: async () => text,
      readCapture: async () => ({ text, styledText: text, hostKind: 'tmux', capturedAtMs: 1 }),
      typeLine: async () => ({ success: true }),
      pressEscape: async () => true,
      clear: async () => true,
    };
  },
}));

// The model lookup's boundaries: the Anthropic Models API and Claude's own credential file.
vi.mock('@/backends/claude/models/fetchAnthropicModels', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/claude/models/fetchAnthropicModels')>();
  return { ...actual, fetchAnthropicModels: fetchAnthropicModelsMock };
});

vi.mock('@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/backends/claude/connectedServices/nativeAuth/claudeCodeCredentialFile')>();
  return { ...actual, readClaudeCodeNativeCredential: readClaudeCodeNativeCredentialMock };
});

import { resetClaudeModelCatalogCacheForTests } from '@/backends/claude/models/resolveClaudeModelCatalog';

import {
  claudeNativeTerminal,
  claudeNativeTerminalEnv,
  resolveClaudeNativeTerminalReportedEffortLevels,
} from './claudeNativeTerminal';
import { claudeSessionStatusPath } from './claudeSessionStatusFollower';
import { getProjectPath } from '../utils/path';
import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { planClaudeNativeTerminalLaunch } from './claudeNativeTerminalLaunch';

/** Claude Code's default renderer, given as a flag (it outranks every settings file). */
const RENDERER = ['--settings', '{"tui":"fullscreen"}'];

const dirs: string[] = [];
afterEach(async () => {
  outside.daemonReply = null;
  outside.screen = null;
  vi.unstubAllEnvs();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('planClaudeNativeTerminalLaunch', () => {
  it('passes claude only the conversation to start or resume', () => {
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: null,
      controls: NO_CONTROLS,
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
    })).toEqual({ claudeSessionId: 'new-id', args: [...RENDERER, '--session-id', 'new-id'] });
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: 'old-id',
      firstPrompt: null,
      controls: NO_CONTROLS,
      transcriptExists: (id) => id === 'old-id',
      newClaudeSessionId: () => 'new-id',
    })).toEqual({ claudeSessionId: 'old-id', args: [...RENDERER, '--resume', 'old-id'] });
  });

  it('starts a conversation that never got a message again under its own id instead of failing to resume it', () => {
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: 'old-id',
      firstPrompt: null,
      controls: NO_CONTROLS,
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
    })).toEqual({ claudeSessionId: 'old-id', args: [...RENDERER, '--session-id', 'old-id'] });
  });

  it('keeps claude on its fullscreen renderer whatever a settings file says, now or later', () => {
    // A running claude switches renderer when `tui` changes in a settings file, and a session switched out of
    // the fullscreen renderer that way stays blank or cut off; a flag outranks the files, so the switch never comes.
    for (const resume of [null, 'old-id']) {
      const { args } = planClaudeNativeTerminalLaunch({
        resumeClaudeSessionId: resume,
        firstPrompt: 'hi',
        controls: NO_CONTROLS,
        transcriptExists: () => resume !== null,
        newClaudeSessionId: () => 'new-id',
      });
      const at = args.indexOf('--settings');
      expect(at).toBeGreaterThanOrEqual(0);
      expect(at).toBeLessThan(args.indexOf('--'));
      expect(JSON.parse(args[at + 1] ?? '')).toEqual({ tui: 'fullscreen' });
    }
  });

  it('gives claude the text typed in the new-session screen as its first prompt, even one that looks like a flag', () => {
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: '--help me fix the login bug',
      controls: NO_CONTROLS,
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
    })).toEqual({ claudeSessionId: 'new-id', args: [...RENDERER, '--session-id', 'new-id', '--', '--help me fix the login bug'] });
  });

  it('appends shared-folder system prompt before -- when provided', () => {
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: 'hello',
      controls: NO_CONTROLS,
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
      appendSystemPrompt: 'Use ssh laptop for git grep.',
    })).toEqual({
      claudeSessionId: 'new-id',
      args: [...RENDERER, '--session-id', 'new-id', '--append-system-prompt', 'Use ssh laptop for git grep.', '--', 'hello'],
    });
  });
});

describe('planClaudeNativeTerminalLaunch with the new-session screen\'s choices', () => {
  const args = (controls: Partial<typeof NO_CONTROLS>, resume: string | null = null) => planClaudeNativeTerminalLaunch({
    resumeClaudeSessionId: resume,
    firstPrompt: resume ? null : 'hi',
    controls: { ...NO_CONTROLS, ...controls },
    transcriptExists: () => resume !== null,
    newClaudeSessionId: () => 'new-id',
  }).args;

  it('starts claude with the chosen model and its own name for the chosen permissions', () => {
    expect(args({ modelId: 'opus', permissionMode: 'bypassPermissions' }))
      .toEqual([...RENDERER, '--session-id', 'new-id', '--model', 'opus', '--permission-mode', 'bypassPermissions', '--', 'hi']);
    expect(args({ permissionMode: 'read-only' })).toEqual([...RENDERER, '--session-id', 'new-id', '--permission-mode', 'dontAsk', '--', 'hi']);
    expect(args({ permissionMode: 'safe-yolo' })).toEqual([...RENDERER, '--session-id', 'new-id', '--permission-mode', 'auto', '--', 'hi']);
  });

  it('starts in plan mode when plan was chosen, and leaves the default permissions to claude', () => {
    expect(args({ permissionMode: 'safe-yolo', agentModeId: 'plan' }))
      .toEqual([...RENDERER, '--session-id', 'new-id', '--permission-mode', 'plan', '--', 'hi']);
    expect(args({ permissionMode: 'default', agentModeId: 'build' })).toEqual([...RENDERER, '--session-id', 'new-id', '--', 'hi']);
  });

  it('reopens a conversation with the same choices', () => {
    expect(args({ modelId: 'sonnet', permissionMode: 'safe-yolo' }, 'old-id'))
      .toEqual([...RENDERER, '--resume', 'old-id', '--model', 'sonnet', '--permission-mode', 'auto']);
  });

  it('reopens a conversation on the model and thinking level it last answered with, unless others were chosen', () => {
    const reopen = (controls: Partial<typeof NO_CONTROLS>) => planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: 'old-id',
      firstPrompt: null,
      controls: { ...NO_CONTROLS, ...controls },
      transcriptExists: () => true,
      lastReplyChoices: { modelId: 'claude-opus-5-5', effort: 'max' },
      newClaudeSessionId: () => 'new-id',
    }).args;
    expect(reopen({})).toEqual([...RENDERER, '--resume', 'old-id', '--model', 'claude-opus-5-5', '--effort', 'max']);
    expect(reopen({ configOptionOverrides: configOptionOverrides({ reasoning_effort: 'medium' }) }))
      .toEqual([...RENDERER, '--resume', 'old-id', '--model', 'claude-opus-5-5', '--effort', 'medium']);
    // A level goes only with the model it was used with.
    expect(reopen({ modelId: 'claude-fable-5-2' })).toEqual([...RENDERER, '--resume', 'old-id', '--model', 'claude-fable-5-2']);
  });

  it('takes no model of a third-party service along to Anthropic', () => {
    const { args } = planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: 'old-id',
      firstPrompt: null,
      controls: { ...NO_CONTROLS, modelId: 'small-model' },
      transcriptExists: () => true,
      lastReplyChoices: { modelId: 'small-model', effort: 'max' },
      modelNames: { of: 'anthropic' },
      startModelNames: { of: 'third_party', models: ['big-model', 'small-model'] },
      newClaudeSessionId: () => 'new-id',
    });

    expect(args).toEqual([...RENDERER, '--resume', 'old-id', '--model', 'default']);
  });

  it('names no Claude model and no thinking level to a third-party service', () => {
    const launchOn = (controls: Partial<typeof NO_CONTROLS>, lastReply: string | null = null) => planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: lastReply ? 'old-id' : null,
      firstPrompt: null,
      controls: { ...NO_CONTROLS, ...controls },
      transcriptExists: () => lastReply !== null,
      lastReplyChoices: lastReply ? { modelId: lastReply, effort: 'max' } : null,
      modelNames: { of: 'third_party', models: ['big-model[1m]'] },
      newClaudeSessionId: () => 'new-id',
    }).args;
    const choices = configOptionOverrides({ reasoning_effort: 'high', ultracode: 'true' });

    expect(launchOn({ modelId: 'claude-opus-5-6', configOptionOverrides: choices })).toEqual([...RENDERER, '--session-id', 'new-id']);
    expect(launchOn({ modelId: 'opus', configOptionOverrides: choices })).toEqual([...RENDERER, '--session-id', 'new-id', '--model', 'opus']);
    expect(launchOn({}, 'big-model')).toEqual([...RENDERER, '--resume', 'old-id', '--model', 'big-model[1m]']);
    expect(launchOn({}, 'claude-opus-5-6')).toEqual([...RENDERER, '--resume', 'old-id']);
  });

  it('starts claude at the thinking level chosen for the model, the model\'s usual one included', () => {
    // Claude would otherwise use the level in its own settings files, which the screen does not show.
    for (const level of ['max', 'xhigh']) {
      expect(args({ modelId: 'claude-opus-5-5', configOptionOverrides: configOptionOverrides({ reasoning_effort: level }) }))
        .toEqual([...RENDERER, '--session-id', 'new-id', '--model', 'claude-opus-5-5', '--effort', level, '--', 'hi']);
    }
  });

  it('starts the newest Fable and Haiku at the chosen thinking level, and with Ultracode when chosen', () => {
    for (const modelId of ['claude-fable-5-2', 'claude-haiku-5-5']) {
      expect(args({ modelId, configOptionOverrides: configOptionOverrides({ reasoning_effort: 'high' }) }))
        .toEqual([...RENDERER, '--session-id', 'new-id', '--model', modelId, '--effort', 'high', '--', 'hi']);
      const launched = args({ modelId, configOptionOverrides: configOptionOverrides({ ultracode: 'true' }) });
      expect(JSON.parse(launched[launched.indexOf('--settings') + 1] ?? '')).toEqual({ tui: 'fullscreen', ultracode: true });
    }
  });

  it('leaves the thinking level to claude when no model was chosen to check it against', () => {
    expect(args({ configOptionOverrides: configOptionOverrides({ reasoning_effort: 'max' }) }))
      .toEqual([...RENDERER, '--session-id', 'new-id', '--', 'hi']);
  });

  it('turns Ultracode on in the one settings flag claude reads and keeps the chosen thinking level', () => {
    // Claude Code 2.1.336: Ultracode adds dynamic workflows and leaves the thinking level as it is.
    const launched = args({
      modelId: 'claude-opus-5-5',
      configOptionOverrides: configOptionOverrides({ ultracode: 'true', reasoning_effort: 'max' }),
    });
    expect(launched.filter((arg) => arg === '--settings')).toHaveLength(1);
    expect(JSON.parse(launched[launched.indexOf('--settings') + 1] ?? '')).toEqual({ tui: 'fullscreen', ultracode: true });
    expect(launched.slice(launched.indexOf('--effort'), launched.indexOf('--effort') + 2)).toEqual(['--effort', 'max']);
  });

  it('turns Ultracode off when off was chosen, whatever claude\'s own settings say', () => {
    const settingsOf = (launched: readonly string[]) => JSON.parse(launched[launched.indexOf('--settings') + 1] ?? '');
    expect(settingsOf(args({ modelId: 'claude-opus-5-5', configOptionOverrides: configOptionOverrides({ ultracode: 'false' }) })))
      .toEqual({ tui: 'fullscreen', ultracode: false });
    // Nothing chosen, or a model without Ultracode: claude's own settings stay in charge.
    expect(settingsOf(args({ modelId: 'claude-opus-5-5' }))).toEqual({ tui: 'fullscreen' });
    expect(settingsOf(args({ modelId: 'claude-sonnet-4-6', configOptionOverrides: configOptionOverrides({ ultracode: 'false' }) })))
      .toEqual({ tui: 'fullscreen' });
  });

  it('gives claude the account\'s subagent limit, and at 0 takes away what starts them', () => {
    const settingsAt = (subagentLimit: number | null, ultracode?: 'true' | 'false') => {
      const launched = planClaudeNativeTerminalLaunch({
        resumeClaudeSessionId: null,
        firstPrompt: null,
        controls: {
          ...NO_CONTROLS,
          modelId: 'claude-opus-5-5',
          configOptionOverrides: ultracode ? configOptionOverrides({ ultracode }) : null,
        },
        transcriptExists: () => false,
        newClaudeSessionId: () => 'new-id',
        subagentLimit,
      }).args;
      expect(launched.filter((arg) => arg === '--settings')).toHaveLength(1);
      return JSON.parse(launched[launched.indexOf('--settings') + 1] ?? '');
    };

    expect(settingsAt(null)).toEqual({ tui: 'fullscreen' });
    expect(settingsAt(3)).toEqual({ tui: 'fullscreen', env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3' } });
    // Claude Code 2.1.358 ignores a 0 in that variable.
    expect(settingsAt(0)).toEqual({ tui: 'fullscreen', permissions: { deny: ['Agent'] }, disableWorkflows: true });
    expect(settingsAt(0, 'false')).toMatchObject({ ultracode: false, disableWorkflows: true });
    // Ultracode chosen for the session is the choice to have many agents at work.
    expect(settingsAt(0, 'true')).toEqual({ tui: 'fullscreen', ultracode: true });
  });

  it('gives a model PiggerCode does not list its thinking level and Ultracode from the levels it reports', () => {
    const launch = (reportedEffortLevels: Readonly<{ modelId: string; levels: readonly string[] }> | null) => planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: null,
      controls: {
        ...NO_CONTROLS,
        modelId: 'claude-opus-9',
        configOptionOverrides: configOptionOverrides({ reasoning_effort: 'xhigh', ultracode: 'true' }),
      },
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
      reportedEffortLevels,
    }).args;

    expect(launch({ modelId: 'claude-opus-9', levels: ['low', 'high', 'xhigh'] }))
      .toEqual(['--settings', '{"tui":"fullscreen","ultracode":true}', '--session-id', 'new-id', '--model', 'claude-opus-9', '--effort', 'xhigh']);
    // No evidence, or levels another model reported: neither goes.
    for (const reported of [null, { modelId: 'claude-opus-8', levels: ['low', 'high', 'xhigh'] }]) {
      expect(launch(reported)).toEqual([...RENDERER, '--session-id', 'new-id', '--model', 'claude-opus-9']);
    }
  });

  it('embeds the built-in statusLine command in the same single --settings JSON flag', () => {
    const launched = planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: 'hi',
      controls: {
        ...NO_CONTROLS,
        modelId: 'claude-opus-5-5',
        configOptionOverrides: configOptionOverrides({ ultracode: 'true' }),
      },
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
      statusLineCommand: "'/opt/piggercode/node' '/opt/piggercode/cliStatuslineEntrypoint.mjs' 'claude'",
    }).args;
    expect(launched.filter((arg) => arg === '--settings')).toHaveLength(1);
    expect(JSON.parse(launched[launched.indexOf('--settings') + 1] ?? '')).toEqual({
      tui: 'fullscreen',
      ultracode: true,
      statusLine: {
        type: 'command',
        command: "'/opt/piggercode/node' '/opt/piggercode/cliStatuslineEntrypoint.mjs' 'claude'",
        padding: 0,
        refreshInterval: 15,
      },
    });
  });
});

describe('claudeNativeTerminal', () => {
  const FIRST = '11111111-2222-4333-8444-555555555555';
  const NEXT = '66666666-7777-4888-9999-000000000000';

  /** A computer with a `claude` to start, a folder to start it in and Claude's own config folder. */
  async function installClaude() {
    const root = await mkdtemp(join(tmpdir(), 'claude-terminal-launch-'));
    dirs.push(root);
    const directory = join(root, 'repo');
    const worktree = join(root, 'repo-tree');
    await Promise.all([directory, worktree].map((dir) => mkdir(dir)));
    await writeFile(join(root, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    const configDir = join(root, 'config');
    vi.stubEnv('PATH', `${root}:${process.env.PATH ?? ''}`);
    vi.stubEnv('CLAUDE_CONFIG_DIR', configDir);
    vi.stubEnv('TMUX', '');
    return {
      root,
      directory,
      worktree,
      configDir,
      planLaunch: async (options: Partial<Parameters<typeof claudeNativeTerminal.planLaunch>[0]> = {}) => await claudeNativeTerminal.planLaunch({
        directory,
        resumeId: null,
        firstPrompt: null,
        controls: NO_CONTROLS,
        ...options,
      }),
    };
  }

  it('starts an API key account on the address the start names, and on no address the computer is set to', async () => {
    const { planLaunch } = await installClaude();
    vi.stubEnv('ANTHROPIC_API_KEY', 'account-key');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://relay.example.test/anthropic');
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, JSON.stringify([
      { kind: 'profile', serviceId: 'anthropic', profileId: 'work', credentialRevision: null },
    ]));
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY, JSON.stringify(['ANTHROPIC_API_KEY']));

    vi.stubEnv(PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']));
    const named = (await planLaunch()).env;
    expect(named).toMatchObject({ ANTHROPIC_API_KEY: 'account-key', ANTHROPIC_BASE_URL: 'https://relay.example.test/anthropic' });
    expect(named).not.toHaveProperty(PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR);

    vi.stubEnv(PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR, JSON.stringify(['ANTHROPIC_API_KEY']));
    const ambient = (await planLaunch()).env;
    expect(ambient.ANTHROPIC_API_KEY).toBe('account-key');
    expect(ambient).not.toHaveProperty('ANTHROPIC_BASE_URL');
  });

  it('starts a third-party account on its own service without asking it for models', async () => {
    fetchAnthropicModelsMock.mockClear();
    const { planLaunch } = await installClaude();
    const own = { ANTHROPIC_AUTH_TOKEN: 'key', ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic', ANTHROPIC_MODEL: 'big-model' };
    for (const [name, value] of Object.entries(own)) vi.stubEnv(name, value);
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY, JSON.stringify([
      { kind: 'profile', serviceId: 'anthropic-compatible', profileId: 'other', credentialRevision: null },
    ]));
    vi.stubEnv(PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY, JSON.stringify(Object.keys(own)));

    const { cli, env } = await planLaunch({
      controls: { ...NO_CONTROLS, modelId: 'typed-model', configOptionOverrides: configOptionOverrides({ reasoning_effort: 'high' }) },
    });

    expect(env).toMatchObject(own);
    expect(cli.args.slice(cli.args.indexOf('--model'))).toEqual(['--model', 'typed-model']);
    expect(fetchAnthropicModelsMock).not.toHaveBeenCalled();
  });

  /** What a start or a switch hands over with an account; the program it was checked with is not of the account. */
  function accountEnv(serviceId: string, own: Record<string, string>, program?: string): Record<string, string> {
    return {
      ...own,
      ...(program ? { PIGGERCODE_CLAUDE_PATH: program } : {}),
      [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId, profileId: 'work', credentialRevision: null }]),
      [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(Object.keys(own)),
    };
  }

  /** A session on `model` that starts on one account and is then switched to the other: both starts of Claude Code. */
  async function moveAccount(
    { directory, configDir, planLaunch }: Awaited<ReturnType<typeof installClaude>>,
    accounts: Readonly<{ from: Record<string, string>; to: Record<string, string>; toServiceId: 'claude-subscription' | 'anthropic-compatible'; model: string }>,
  ) {
    for (const [name, value] of Object.entries(accounts.from)) vi.stubEnv(name, value);
    await mkdir(getProjectPath(directory, configDir), { recursive: true });
    await writeFile(join(getProjectPath(directory, configDir), `${FIRST}.jsonl`), `${JSON.stringify({
      type: 'assistant', requestedModel: accounts.model, message: { role: 'assistant', model: accounts.model },
    })}\n`);
    const statusPath = claudeSessionStatusPath(configDir, 4242);
    await mkdir(join(configDir, 'sessions'), { recursive: true });
    await writeFile(statusPath, JSON.stringify({ sessionId: FIRST, cwd: directory, status: 'idle' }));
    const line = '─'.repeat(20);
    outside.screen = [line, '❯ ', line].join('\n');
    outside.daemonReply = (request) => {
      if (request.kind === 'signals') {
        const toSelection = { kind: 'profile', serviceId: accounts.toServiceId, profileId: 'work' } as const;
        return { ok: true, decision: { action: 'switch', request: { requestId: 'move', toSelection, reason: 'manual' } } };
      }
      return { ok: true, preparedEnv: accounts.to };
    };

    const launch = await planLaunch({ resumeId: FIRST, controls: { ...NO_CONTROLS, modelId: accounts.model } });
    const { session } = fakeServerSession();
    const moved: NativeTerminalCliSpec[] = [];
    const stopSwitcher = launch.switcher!.start({
      session,
      current: () => ({ exited: new Promise(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
      replace: async (cli) => {
        moved.push(cli);
        return { kind: 'ended' };
      },
      readLastInputAt: async () => 0,
      isEnding: () => false,
    });
    const stop = launch.follow({ session, childPid: 4242, reportActivity: () => undefined, reportStarted: () => undefined });
    try {
      await vi.waitFor(() => expect(moved).not.toEqual([]), { timeout: 10_000 });
    } finally {
      await stop();
      await stopSwitcher();
    }
    return { first: launch, next: moved[0]! };
  }

  const THIRD_PARTY = {
    ANTHROPIC_AUTH_TOKEN: 'key', ANTHROPIC_BASE_URL: 'https://api.example.test/anthropic',
    ANTHROPIC_MODEL: 'big-model', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'small-model', CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
  };
  const modelOf = ({ cli }: Pick<NativeTerminalCliSpec, 'cli'>) => cli.args[cli.args.indexOf('--model') + 1];

  it('moves from a third-party service to a Claude account with nothing of it but the program, not even the model chosen there', async () => {
    const claude = await installClaude();
    const checked = join(claude.root, 'checked');
    await writeFile(checked, '#!/bin/sh\n', { mode: 0o755 });

    const { first, next } = await moveAccount(claude, {
      from: accountEnv('anthropic-compatible', THIRD_PARTY, checked),
      to: accountEnv('claude-subscription', { CLAUDE_CONFIG_DIR: claude.configDir }), toServiceId: 'claude-subscription',
      model: 'small-model',
    });

    expect([first.cli.command, modelOf(first)]).toEqual([checked, 'small-model']);
    expect(first.env).toMatchObject(THIRD_PARTY);
    expect([next.cli.command, modelOf(next)]).toEqual([checked, 'default']);
    for (const name of Object.keys(THIRD_PARTY)) expect(next.env).not.toHaveProperty(name);
  });

  it('starts the program a third-party account was checked with when a session moves to it, not the one it began with', async () => {
    const claude = await installClaude();
    const checked = join(claude.root, 'checked');
    await writeFile(checked, '#!/bin/sh\n', { mode: 0o755 });

    const { first, next } = await moveAccount(claude, {
      from: accountEnv('claude-subscription', { CLAUDE_CONFIG_DIR: claude.configDir }),
      to: accountEnv('anthropic-compatible', { ...THIRD_PARTY, CLAUDE_CONFIG_DIR: claude.configDir }, checked), toServiceId: 'anthropic-compatible',
      model: 'claude-opus-5-5',
    });

    expect(first.cli.command).toBe(join(claude.root, 'claude'));
    expect(next.cli.command).toBe(checked);
    expect(next.env).toMatchObject(THIRD_PARTY);
  });

  it('starts claude with the subagent limit the account has', async () => {
    const { planLaunch } = await installClaude();
    const { args } = (await planLaunch({ getAccountSettings: () => accountSettingsParse({ sessionSubagentLimit: 2 }) })).cli;
    expect(JSON.parse(args[args.indexOf('--settings') + 1] ?? '')).toMatchObject({ env: { CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '2' } });
  });

  it('reopens a conversation Claude keeps for another folder, as it last answered, and starts one without a transcript again', async () => {
    const { root, worktree, configDir, planLaunch } = await installClaude();
    // Claude moved it when it went to work in a worktree; an account's home links the project folders.
    const kept = join(root, 'kept');
    await mkdir(kept);
    await writeFile(join(kept, `${FIRST}.jsonl`), `${JSON.stringify({
      type: 'assistant', requestedModel: 'claude-opus-5-5', effort: 'max', message: { role: 'assistant', model: 'claude-opus-5-5' },
    })}\n`);
    await mkdir(join(configDir, 'projects'), { recursive: true });
    await symlink(kept, getProjectPath(worktree, configDir), 'dir');

    const reopened = (await planLaunch({ resumeId: FIRST })).cli.args;
    expect(reopened.slice(reopened.indexOf('--resume'), reopened.indexOf('--resume') + 6))
      .toEqual(['--resume', FIRST, '--model', 'claude-opus-5-5', '--effort', 'max']);
    const unwritten = (await planLaunch({ resumeId: NEXT })).cli.args;
    expect(unwritten[unwritten.indexOf('--session-id') + 1]).toBe(NEXT);
    expect(unwritten).not.toContain('--resume');
  });

  it('goes with Claude to the conversation it shows, once the relay takes the change', async () => {
    const { directory, worktree, configDir, planLaunch } = await installClaude();
    const launch = await planLaunch({ resumeId: FIRST });
    const server = fakeServerSession();
    await server.session.updateMetadata((metadata) => ({ ...metadata, ...launch.metadata }));
    await mkdir(join(configDir, 'sessions'), { recursive: true });
    const statusPath = claudeSessionStatusPath(configDir, 4242);
    const show = async (sessionId: string, cwd: string) => {
      await writeFile(`${statusPath}.tmp`, JSON.stringify({ sessionId, cwd, status: 'idle' }));
      await rename(`${statusPath}.tmp`, statusPath);
    };
    const signals = () => toDaemon.flatMap((request) => (
      request.kind === 'signals' ? [{ conversationId: request.conversationId, transcriptExists: request.transcriptExists }] : []
    ));
    toDaemon.length = 0;

    const stopSwitcher = launch.switcher!.start({
      session: server.session,
      current: () => ({ exited: new Promise(() => undefined), started: Promise.resolve(true), isRunning: () => true, settle: () => undefined }),
      replace: async () => ({ kind: 'ended' }),
      readLastInputAt: async () => 0,
      isEnding: () => false,
    });
    const stop = launch.follow({ session: server.session, childPid: 4242, reportActivity: () => undefined, reportStarted: () => undefined });
    try {
      await show(FIRST, directory);
      await vi.waitFor(() => expect(signals().at(-1)).toEqual({ conversationId: FIRST, transcriptExists: false }), { timeout: 10_000 });

      // The relay is away when Claude goes to another conversation, and Claude's record does not change again.
      vi.mocked(server.session.updateMetadata).mockRejectedValueOnce(new Error('relay away'));
      await mkdir(getProjectPath(worktree, configDir), { recursive: true });
      await writeFile(
        join(getProjectPath(worktree, configDir), `${NEXT}.jsonl`),
        `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix login', sessionId: NEXT })}\n`,
      );
      await show(NEXT, worktree);
      await vi.waitFor(() => expect(server.metadata()).toMatchObject({
        claudeSessionId: NEXT,
        summary: { text: 'Fix login' },
        providerSessionInfoV1: { provider: 'claude', sessionId: NEXT },
      }), { timeout: 10_000 });
      await vi.waitFor(() => expect(signals().at(-1)).toEqual({ conversationId: NEXT, transcriptExists: true }), { timeout: 10_000 });
    } finally {
      await stop();
      await stopSwitcher();
    }
  });
});

describe('resolveClaudeNativeTerminalReportedEffortLevels', () => {
  const OPUS_9: AnthropicModelEntry[] = [{
    id: 'claude-opus-9',
    displayName: 'Opus 9',
    capabilities: { effort: { supported: true, low: { supported: true }, high: { supported: true }, xhigh: { supported: true } } },
  }];

  beforeEach(() => {
    fetchAnthropicModelsMock.mockReset();
    readClaudeCodeNativeCredentialMock.mockReset();
    readClaudeCodeNativeCredentialMock.mockResolvedValue(null);
    resetClaudeModelCatalogCacheForTests();
  });
  afterEach(() => resetClaudeModelCatalogCacheForTests());

  it('looks the model up with the credentials claude itself is started with', async () => {
    fetchAnthropicModelsMock.mockResolvedValue(OPUS_9);

    const reported = await resolveClaudeNativeTerminalReportedEffortLevels({
      modelId: 'claude-opus-9',
      env: { ANTHROPIC_API_KEY: 'sk-ant-child-account' },
      accountSettings: null,
    });

    expect(reported).toEqual({ modelId: 'claude-opus-9', levels: ['low', 'high', 'xhigh'] });
    expect(fetchAnthropicModelsMock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'sk-ant-child-account' }));
  });

  it('makes no lookup when the account turned model lookups off, so such a model starts without a level', async () => {
    fetchAnthropicModelsMock.mockResolvedValue(OPUS_9);

    const reported = await resolveClaudeNativeTerminalReportedEffortLevels({
      modelId: 'claude-opus-9',
      env: { ANTHROPIC_API_KEY: 'sk-ant-child-account' },
      accountSettings: { claudeDynamicModelProbeEnabled: false },
    });

    expect(fetchAnthropicModelsMock).not.toHaveBeenCalled();
    expect(readClaudeCodeNativeCredentialMock).not.toHaveBeenCalled();
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: null,
      controls: { ...NO_CONTROLS, modelId: 'claude-opus-9', configOptionOverrides: configOptionOverrides({ reasoning_effort: 'high' }) },
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
      reportedEffortLevels: reported,
    }).args).not.toContain('--effort');
  });

  it('makes no lookup for a model PiggerCode lists, or when Claude picks the model', async () => {
    for (const modelId of ['claude-opus-5-5', 'default', null]) {
      await expect(resolveClaudeNativeTerminalReportedEffortLevels({ modelId, env: { ANTHROPIC_API_KEY: 'sk-ant-x' }, accountSettings: null }))
        .resolves.toBeNull();
    }
    expect(fetchAnthropicModelsMock).not.toHaveBeenCalled();
  });

  it('lets claude start without a level when the model list cannot be fetched', async () => {
    // A failed request answers null (fetchAnthropicModels never throws).
    fetchAnthropicModelsMock.mockResolvedValue(null);

    const reported = await resolveClaudeNativeTerminalReportedEffortLevels({
      modelId: 'claude-opus-9',
      env: { ANTHROPIC_API_KEY: 'sk-ant-x' },
      accountSettings: null,
    });

    expect(reported).toEqual({ modelId: 'claude-opus-9', levels: [] });
    expect(planClaudeNativeTerminalLaunch({
      resumeClaudeSessionId: null,
      firstPrompt: null,
      controls: { ...NO_CONTROLS, modelId: 'claude-opus-9', configOptionOverrides: configOptionOverrides({ reasoning_effort: 'high' }) },
      transcriptExists: () => false,
      newClaudeSessionId: () => 'new-id',
      reportedEffortLevels: reported,
    }).args).not.toContain('--effort');
  });
});

describe('claudeNativeTerminalEnv', () => {
  it('skips the git status Claude spends minutes on in a folder another computer shares, as chat sessions do', () => {
    expect(claudeNativeTerminalEnv({ baseEnv: { PATH: '/bin' }, directory: '/home/u/code/repo', inSharedFolder: () => true })
      .CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS).toBe('1');
    expect(claudeNativeTerminalEnv({ baseEnv: { PATH: '/bin' }, directory: '/srv/repo', inSharedFolder: () => false })
      .CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS).toBeUndefined();
  });

  it('strips base URL and cloud-provider settings for claude-subscription accounts, and keeps the network proxy', () => {
    const subEnv = claudeNativeTerminalEnv({
      baseEnv: {
        PATH: '/bin',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317',
        HTTPS_PROXY: 'http://127.0.0.1:7890',
        CLAUDE_CODE_USE_BEDROCK: '1',
        [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([
          { kind: 'profile', serviceId: 'claude-subscription', profileId: 'pro-a', credentialRevision: null },
        ]),
      },
      directory: '/srv/repo',
      inSharedFolder: () => false,
    });
    expect(subEnv.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(subEnv.HTTPS_PROXY).toBe('http://127.0.0.1:7890');
    expect(subEnv.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();
  });
});
