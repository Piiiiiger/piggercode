import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AnthropicModelEntry } from '@/backends/claude/models/fetchAnthropicModels';
import { configOptionOverrides, fakeServerSession, NO_CONTROLS } from '@/terminal/nativeTerminal/nativeTerminalSession.testkit';

const { fetchAnthropicModelsMock, readClaudeCodeNativeCredentialMock } = vi.hoisted(() => ({
  fetchAnthropicModelsMock: vi.fn<(...args: unknown[]) => Promise<AnthropicModelEntry[] | null>>(),
  readClaudeCodeNativeCredentialMock: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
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

import { claudeNativeTerminalEnv, followClaudeTitle, resolveClaudeNativeTerminalReportedEffortLevels } from './claudeNativeTerminal';
import { sanitizeClaudeSubscriptionSettingsJson } from '../connectedServices/syncClaudeConnectedServiceHome';
import { PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { planClaudeNativeTerminalLaunch } from './claudeNativeTerminalLaunch';

/** Claude Code's default renderer, given as a flag (it outranks every settings file). */
const RENDERER = ['--settings', '{"tui":"fullscreen"}'];

const dirs: string[] = [];
afterEach(async () => {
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
    // claude's own --resume keeps neither: it would take the ones in its settings files.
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

  it('makes no lookup for a model PiggerCode lists, or when no model was chosen', async () => {
    for (const modelId of ['claude-opus-5-5', null]) {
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

  it('strips base URL, proxy, and cloud-provider env vars for claude-subscription accounts and sanitizes settings.json', () => {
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
    expect(subEnv.HTTPS_PROXY).toBeUndefined();
    expect(subEnv.CLAUDE_CODE_USE_BEDROCK).toBeUndefined();

    const sanitized = JSON.parse(sanitizeClaudeSubscriptionSettingsJson(JSON.stringify({
      apiKeyHelper: '/usr/local/bin/helper',
      alwaysThinkingEnabled: true,
      env: {
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:8317',
        ANTHROPIC_AUTH_TOKEN: 'cpa-token',
        CUSTOM_FLAG: 'keep',
      },
    })));
    expect(sanitized).toEqual({
      alwaysThinkingEnabled: true,
      env: { CUSTOM_FLAG: 'keep' },
    });
  });
});

describe('followClaudeTitle', () => {
  it('names the session after the title Claude gives the conversation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-terminal-'));
    dirs.push(dir);
    const transcriptPath = join(dir, 'c-1.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix login', sessionId: 'c-1' })}\n`);
    const server = fakeServerSession();

    const stop = followClaudeTitle({ session: server.session, transcriptPath, claudeSessionId: 'c-1' });
    try {
      await vi.waitFor(() => expect(server.metadata()).toMatchObject({
        summary: { text: 'Fix login' },
        providerSessionInfoV1: { provider: 'claude', sessionId: 'c-1', title: 'Fix login' },
      }));
    } finally {
      await stop();
    }
  });

  it('names the session again after a write the relay rejected, once Claude writes more', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-terminal-'));
    dirs.push(dir);
    const transcriptPath = join(dir, 'c-1.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix login', sessionId: 'c-1' })}\n`);
    const server = fakeServerSession();
    vi.mocked(server.session.updateMetadata).mockRejectedValueOnce(new Error('relay away'));

    const stop = followClaudeTitle({ session: server.session, transcriptPath, claudeSessionId: 'c-1' });
    try {
      await vi.waitFor(() => expect(server.session.updateMetadata).toHaveBeenCalledTimes(1));
      await appendFile(transcriptPath, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'and the tests' } })}\n`);
      await vi.waitFor(() => expect(server.metadata()).toMatchObject({ summary: { text: 'Fix login' } }));
    } finally {
      await stop();
    }
  });

  it('still reads a change Claude made while a write the relay then rejected was under way', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'claude-terminal-'));
    dirs.push(dir);
    const transcriptPath = join(dir, 'c-1.jsonl');
    await writeFile(transcriptPath, `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix login', sessionId: 'c-1' })}\n`);
    const server = fakeServerSession();
    let rejectWrite: (error: Error) => void = () => undefined;
    vi.mocked(server.session.updateMetadata).mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      rejectWrite = reject;
    }));

    const stop = followClaudeTitle({ session: server.session, transcriptPath, claudeSessionId: 'c-1' });
    try {
      await vi.waitFor(() => expect(server.session.updateMetadata).toHaveBeenCalledTimes(1));
      await appendFile(transcriptPath, `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'and the tests' } })}\n`);
      await new Promise((resolve) => setTimeout(resolve, 500));
      rejectWrite(new Error('relay away'));
      await vi.waitFor(() => expect(server.metadata()).toMatchObject({ summary: { text: 'Fix login' } }));
    } finally {
      await stop();
    }
  });
});
