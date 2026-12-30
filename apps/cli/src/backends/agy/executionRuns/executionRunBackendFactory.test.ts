import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAcpConfigOptionOverridesV1 } from '@piggercode/protocol';
import type { AgentBackend } from '@/agent/core/AgentBackend';
import { createExecutionRunBackend } from '@/agent/executionRuns/runtime/createExecutionRunBackend';
import type { AskReadingLimits } from '@/agent/executionRuns/sharedFolderSearch/createSharedFolderSearch';
import { runEphemeralExecutionRunTextPrompt } from '@/agent/executionRuns/runtime/runEphemeralExecutionRunTextPrompt';
import { agyMachineAccounts } from '@/backends/agy/accounts/agyMachineAccounts';
import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';

import { prepareAgyReadOnlyStart } from './agyReadOnlyStart';

const mount = vi.hoisted(() => ({ isShared: false }));
// What the operating system says about where a folder is mounted from.
vi.mock('@/integrations/folderShare/sharedFolderHealth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/integrations/folderShare/sharedFolderHealth')>(),
  isInSharedFolder: () => mount.isShared,
}));

const QUOTA_NOTICE = '⚠ Individual quota reached. Contact your administrator to enable overages. Resets in 3h12m0s.';

type Start = Readonly<{
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Where agy keeps logins and conversations. */
  appData: string;
  /** Where it reads its settings, and what they say. */
  settingsFolder: string;
  settings: Record<string, unknown> | null;
  /** The folder agy shares with the Antigravity app, and what is in it. */
  sharedFolder: string;
  shared: string[];
  rules: string | null;
  agent: string | null;
  hooks: string | null;
}>;
type Received = Readonly<{ start?: Start; mcpServers?: unknown[]; mode?: string; model?: string; prompt?: string }>;

describe('a read-only agy execution run', () => {
  let tempDir: string;
  let home: string;
  let workspace: string;

  const writeUserFile = (path: string, content: unknown): void => {
    mkdirSync(dirname(join(home, '.gemini', path)), { recursive: true });
    writeFileSync(join(home, '.gemini', path), typeof content === 'string' ? content : JSON.stringify(content));
  };

  /** Stands in for agy over ACP: finds its folders the way agy 1.6.4 does, leaves there what agy leaves when it opens a session, and notes what it was given. */
  const installFakeAgy = (behaviour: Readonly<{
    startMode?: string;
    refusesMode?: boolean;
    /** What it does not leave behind, as an agy that reads its settings somewhere else. */
    leavesOut?: 'settings' | 'shared';
  }> = {}): Readonly<{ received: () => Received[]; starts: () => Start[] }> => {
    const script = join(tempDir, 'fake-agy.mjs');
    const record = join(tempDir, 'received');
    writeFileSync(script, `
      import readline from 'node:readline';
      import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      const behaviour = ${JSON.stringify(behaviour)};
      const flag = (name, otherwise) => process.argv.find((arg) => arg.startsWith('--' + name + '='))?.slice(name.length + 3) ?? otherwise;
      const sharedFolder = join(process.env.HOME, flag('gemini-dir', '.gemini'));
      const appData = join(sharedFolder, flag('app-data-dir', 'antigravity-cli'));
      const settingsFolder = join(appData, flag('cli_dir_name', ''));
      const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null);
      const note = (what) => appendFileSync(${JSON.stringify(record)}, JSON.stringify(what) + '\\n');
      const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
      const settings = read(join(settingsFolder, 'settings.json'));
      // It takes over what an older version kept beside the login, until a mark says that this was done.
      if (!existsSync(join(sharedFolder, 'config', '.migrated'))) {
        for (const name of ['hooks.json', 'mcp_config.json', 'plugins']) {
          if (existsSync(join(appData, name))) cpSync(join(appData, name), join(sharedFolder, 'config', name), { recursive: true });
        }
      }
      note({ start: {
        args: process.argv.slice(2), cwd: process.cwd(), env: process.env, appData, settingsFolder, sharedFolder,
        settings: settings && JSON.parse(settings),
        shared: existsSync(sharedFolder) ? readdirSync(sharedFolder, { recursive: true }).sort() : [],
        rules: read(join(sharedFolder, 'GEMINI.md')),
        agent: read(join('.agents', 'agents', flag('agent', '') + '.md')),
        hooks: read(join('.agents', 'hooks.json')),
      } });
      const leave = (folder, name) => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, name), '{}'); };
      const answers = { ANSWER_QUOTA: ${JSON.stringify(`\n${QUOTA_NOTICE}\n`)}, QUOTE_QUOTA: ${JSON.stringify(`The log says:\n${QUOTA_NOTICE}`)} };
      readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
        if (!line.trim()) return;
        const { id, method, params } = JSON.parse(line);
        if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
        if (method === 'session/new' || method === 'session/load') {
          if (params.mcpServers.length > 0) note({ mcpServers: params.mcpServers });
          if (behaviour.leavesOut !== 'settings') leave(join(settingsFolder, 'cache'), 'onboarding.json');
          if (behaviour.leavesOut !== 'shared') leave(join(sharedFolder, 'config'), 'mcp_config.json');
          const modes = { currentModeId: behaviour.startMode ?? 'default', availableModes: ['default', 'accept-edits', 'auto', 'plan'].map((name) => ({ id: name, name })) };
          return send({ id, result: { ...(method === 'session/new' ? { sessionId: 'agy-conversation' } : {}), modes } });
        }
        if (method === 'session/set_mode') {
          note({ mode: params.modeId });
          return send({ id, ...(behaviour.refusesMode ? { error: { code: -32602, message: 'unknown mode' } } : { result: {} }) });
        }
        if (method === 'session/set_model') { note({ model: params.modelId }); return send({ id, result: {} }); }
        if (method === 'session/prompt') {
          const prompt = params.prompt[0].text;
          note({ prompt });
          if (prompt.endsWith('REFUSE_QUOTA')) return send({ id, error: { code: -32000, message: 'RESOURCE_EXHAUSTED: Individual quota reached for model' } });
          const text = Object.entries(answers).find(([question]) => prompt.endsWith(question))?.[1] ?? 'ok';
          send({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
          return send({ id, result: { stopReason: 'end_turn' } });
        }
        if (id !== undefined) send({ id, result: {} });
      });
    `);
    const command = join(tempDir, 'fake-agy');
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    vi.stubEnv('PIGGERCODE_AGY_PATH', command);
    const received = (): Received[] => (existsSync(record) ? readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Received) : []);
    return { received, starts: () => received().flatMap(({ start }) => start ?? []) };
  };

  const createRun = (options: Readonly<{
    runId?: string;
    cwd?: string;
    permissionMode?: string;
    modelId?: string;
    loginHome?: string;
  }> = {}): AgentBackend => createExecutionRunBackend({
    cwd: options.cwd ?? workspace,
    runId: options.runId ?? 'run-1',
    backendId: 'agy',
    permissionMode: options.permissionMode ?? 'read-only',
    ...(options.modelId ? { modelId: options.modelId } : {}),
    ...(options.loginHome ? { connectedServicesEnv: { PIGGERCODE_AGY_LOGIN_HOME: options.loginHome } } : {}),
    start: { intent: 'review', retentionPolicy: 'resumable' },
  });

  const ask = async (backend: AgentBackend, prompts: readonly string[], resume = false): Promise<void> => {
    try {
      const { sessionId } = resume ? await backend.loadSessionWithReplayCapture!('agy-conversation') : await backend.startSession();
      for (const prompt of prompts) {
        await backend.sendPrompt(sessionId, prompt);
        await backend.waitForResponseComplete!();
      }
    } finally {
      await backend.dispose();
    }
  };

  /** The start folders a run has now, beside the working folder agy keeps. */
  const leftOf = (start: Start | undefined): string[] => readdirSync(dirname(start!.cwd)).filter((name) => name !== 'cwd');

  beforeEach(() => {
    tempDir = realpathSync(createTempDirSync('piggercode-agy-run-'));
    home = join(tempDir, 'home');
    workspace = join(tempDir, 'workspace');
    mkdirSync(workspace);
    mkdirSync(home);
    mount.isShared = false;
    vi.stubEnv('HOME', home);
    vi.spyOn(agyMachineAccounts(), 'namespaceSupport').mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    removeTempDirSync(tempDir);
  });

  it('exists for looking only, and not without tools', () => {
    installFakeAgy();
    expect(() => createRun({ permissionMode: 'yolo' })).toThrow(/read-only/);
    expect(() => createRun({ permissionMode: 'no_tools' })).toThrow(/without tools/);
    expect(() => createExecutionRunBackend({
      cwd: workspace,
      runId: 'run-effort',
      backendId: 'agy',
      permissionMode: 'read-only',
      sessionConfigOptionOverrides: buildAcpConfigOptionOverridesV1({
        updatedAt: 1,
        overrides: { reasoning_effort: { updatedAt: 1, value: 'high' } },
      }),
    })).toThrow(/reasoning_effort/i);
    for (const permissionMode of ['readonly', 'plan']) expect(() => createRun({ permissionMode })).not.toThrow();
  });

  it('works by settings of its own: nothing the user allows, everything they forbid, and none of what they let agy run', async () => {
    writeUserFile('antigravity-cli/settings.json', {
      model: 'Gemini 4 Neon',
      useG1Credits: true,
      agentMode: 'auto',
      toolPermission: 'always-proceed',
      enableTerminalSandbox: false,
      allowNonWorkspaceAccess: true,
      sandboxProxy: { http: { address: 'proxy.example.test:8080' } },
      permissions: { allow: ['command(*)'], ask: ['read_file(/etc)'], deny: ['read_file(.env)'] },
    });
    writeUserFile('config/config.json', {
      userSettings: { globalPermissionGrants: { allow: ['command(*)', 'unsandboxed(*)'], ask: ['command(curl)'], deny: ['read_file(/srv/keys)'] } },
    });
    writeUserFile('config/projects/default-cli-project.json', {
      permissionGrants: { permissionGrants: { allow: ['write_file(*)'], deny: ['read_file(private)'] } },
    });
    for (const folder of ['config', 'antigravity-cli']) {
      writeUserFile(`${folder}/hooks.json`, { mine: { PreToolUse: [] } });
      writeUserFile(`${folder}/mcp_config.json`, { mcpServers: { mine: { command: 'mine' } } });
      writeUserFile(`${folder}/plugins/mine/plugin.json`, { name: 'mine' });
    }
    writeUserFile('config/skills/mine/SKILL.md', 'A skill');
    writeUserFile('GEMINI.md', 'Answer in Chinese.');
    const agy = installFakeAgy();

    await ask(createRun(), ['Inspect target.ts']);

    const [start] = agy.starts();
    expect(start?.settings).toEqual({
      model: 'Gemini 4 Neon',
      useG1Credits: true,
      agentMode: '',
      toolPermission: 'proceed-in-sandbox',
      enableTerminalSandbox: true,
      allowNonWorkspaceAccess: false,
      permissions: {
        allow: [`read_file(${workspace})`],
        // A relative path means one in the workspace, which the project is not in. Nobody can be asked.
        deny: [
          'read_file(.env)', `read_file(${workspace}/.env)`, 'read_file(/etc)',
          'read_file(/srv/keys)', 'command(curl)',
          'read_file(private)', `read_file(${workspace}/private)`,
          'write_file(*)',
        ],
      },
    });
    expect(start?.shared).toEqual(['GEMINI.md', 'config', 'config/.migrated', 'config/skills', 'config/skills/mine', 'config/skills/mine/SKILL.md']);
    expect(start?.rules).toBe('Answer in Chinese.');
    expect(start?.args).toContain('--sandbox');
    expect(start?.agent).toMatch(/^tools:\n {2}- read_file\n {2}- run_command\n {2}- search_web\n---$/m);
    // The project's own hooks and MCP servers run without a question in every folder of the workspace.
    expect(start?.args.join(' ')).not.toContain('--add-dir');
    expect(start?.cwd).not.toBe(workspace);
  });

  it('starts anew with other folders when a conversation is taken up again, and leaves none of them behind', async () => {
    const agy = installFakeAgy();
    await ask(createRun(), ['Inspect target.ts']);
    await ask(createRun(), ['Go on'], true);

    const [first, second] = agy.starts();
    expect([first?.appData, second?.appData]).toEqual(Array(2).fill(join(home, '.gemini', 'antigravity-cli')));
    expect(second?.cwd).toBe(first?.cwd);
    for (const folder of ['settingsFolder', 'sharedFolder'] as const) expect(second?.[folder]).not.toBe(first?.[folder]);
    expect(second?.env.TMPDIR).not.toBe(first?.env.TMPDIR);
    expect(second?.env.TMPDIR).toContain(dirname(second!.cwd));
    expect(leftOf(first)).toEqual([]);
  });

  it.each([
    { title: 'reads its settings somewhere else', behaviour: { leavesOut: 'settings' } },
    { title: 'uses the folder it shares with the app', behaviour: { leavesOut: 'shared' } },
    { title: 'keeps its start mode', behaviour: { startMode: 'auto', refusesMode: true } },
  ] as const)('asks nothing of an agy that $title', async ({ behaviour }) => {
    const agy = installFakeAgy(behaviour);
    for (const open of [
      (backend: AgentBackend) => backend.startSession('Inspect target.ts'),
      (backend: AgentBackend) => backend.loadSession!('agy-conversation'),
    ]) {
      const backend = createRun();
      await expect(open(backend)).rejects.toThrow(/Update agy/);
      expect(leftOf(agy.starts().at(-1))).toEqual([]);
      await backend.dispose();
    }
    expect(agy.starts()).toHaveLength(2);
    expect(agy.received().flatMap(({ prompt }) => prompt ?? [])).toEqual([]);
  });

  it('leaves the mode agy starts in before it chooses the model and asks', async () => {
    const agy = installFakeAgy({ startMode: 'auto' });
    await ask(createRun({ modelId: 'gemini-4-carbon-high' }), ['Inspect target.ts']);
    expect(agy.received().slice(1)).toEqual([
      { mode: 'default' },
      { model: 'gemini-4-carbon-high' },
      { prompt: expect.stringMatching(/Inspect target\.ts$/) },
    ]);

    // The catalogue's own word for "whatever agy has chosen" is no model agy knows.
    await ask(createRun({ modelId: 'default' }), ['Inspect target.ts']);
    expect(agy.received().flatMap(({ model }) => model ?? [])).toEqual(['gemini-4-carbon-high']);
  });

  it.each([
    { title: 'the project is in a shared folder', sharedFolder: true, sandbox: true },
    { title: 'agy has no sandbox', sharedFolder: false, sandbox: false },
  ])('has no shell commands when $title', async ({ sharedFolder, sandbox }) => {
    if (!sandbox) vi.spyOn(agyMachineAccounts(), 'namespaceSupport').mockResolvedValue({ ok: false, reason: 'userns off' });
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux');
    mount.isShared = sharedFolder;
    const agy = installFakeAgy();
    await ask(createRun(), ['Inspect target.ts']);

    const [start] = agy.starts();
    expect(start?.settings).toMatchObject({ permissions: { deny: ['write_file(*)', 'command(*)', 'unsandboxed(*)'] } });
    expect(start?.agent).toMatch(/^tools:\n {2}- read_file\n {2}- search_web\n---$/m);
    expect(start?.hooks).toBeNull();
  });

  it('gets the search of its shared folder as its only MCP server, which it may use without a question', async () => {
    mount.isShared = true;
    const agy = installFakeAgy();
    await ask(createRun(), ['Inspect target.ts']);
    await ask(createRun(), ['Go on'], true);

    const servers = agy.received().flatMap(({ mcpServers }) => (mcpServers ? [mcpServers] : []));
    expect(servers).toEqual(Array(2).fill([
      { type: 'http', name: 'piggercode_search', url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/.{32,}$/), headers: [] },
    ]));
    for (const { settings } of agy.starts()) {
      expect(settings).toMatchObject({ permissions: { allow: [
        `read_file(${workspace})`, 'mcp(piggercode_search/search_text)', 'mcp(piggercode_search/find_files)',
      ] } });
    }
    expect(agy.received().flatMap(({ prompt }) => prompt ?? [])[0]).toContain('`search_text`');
    // The server ends with the run.
    for (const [server] of servers) await expect(fetch((server as { url: string }).url)).rejects.toThrow();
  });

  it('tells that search what agy may not read by the rules of its start', async () => {
    writeUserFile('antigravity-cli/settings.json', { permissions: { deny: ['read_file(.env)', 'read_file(~/keys)'] } });
    let askReadingLimits: AskReadingLimits | undefined;
    const workingDirectory = join(tempDir, 'run', 'cwd');
    mkdirSync(workingDirectory, { recursive: true });
    const start = await prepareAgyReadOnlyStart({
      projectFolder: workspace,
      workingDirectory,
      loginHome: join(tempDir, 'login'),
      sharedFolderReadOnly: true,
      sharedFolderSearch: {
        start: async (ask) => {
          askReadingLimits = ask;
          return 'http://127.0.0.1:1/secret';
        },
      },
    });
    try {
      expect(start.mcpServers).toEqual({ piggercode_search: { url: 'http://127.0.0.1:1/secret' } });
      const limits = await askReadingLimits!(new AbortController().signal);
      expect(new Set(limits!.forbidden.map(({ base, pattern }) => join(base, pattern)))).toEqual(new Set([join(workspace, '.env'), join(home, 'keys')]));
    } finally {
      await start.cleanup();
    }
  });

  it('refuses a command that wants to leave the sandbox, with a reason, and lets every other one pass', async () => {
    const agy = installFakeAgy();
    await ask(createRun(), ['Inspect target.ts']);
    const hooks = JSON.parse(agy.starts()[0]!.hooks!) as Record<string, { PreToolUse: Array<{ matcher: string; hooks: Array<{ command: string }> }> }>;
    const [{ matcher, hooks: [hook] }] = Object.values(hooks)[0]!.PreToolUse as [{ matcher: string; hooks: [{ command: string }] }];
    expect(matcher).toBe('run_command');
    // agy's own form of the question.
    const answer = (args: Record<string, unknown>): string => execFileSync('/bin/sh', ['-c', hook.command], {
      input: JSON.stringify({ toolCall: { id: 'toolu_1', name: 'run_command', args }, hookEventName: 'PreToolUse' }),
      encoding: 'utf8',
    });
    expect(JSON.parse(answer({ CommandLine: 'touch x', BypassSandbox: true }))).toEqual({ decision: 'deny', reason: expect.stringContaining('sandbox') });
    expect(answer({ CommandLine: 'git log', BypassSandbox: false })).toBe('');
    expect(answer({ CommandLine: 'grep \'"BypassSandbox":true\' target.ts' })).toBe('');
  });

  it('reads a worktree with its repository, and nothing the user forbids in either', async () => {
    const repository = join(tempDir, 'repository');
    const data = join(repository, '.git', 'worktrees', 'side');
    const worktree = join(tempDir, 'side');
    for (const folder of [data, join(worktree, 'packages', 'app')]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(data, 'commondir'), '../..\n');
    writeFileSync(join(data, 'gitdir'), `${join(worktree, '.git')}\n`);
    writeFileSync(join(worktree, '.git'), `gitdir: ${data}\n`);
    writeUserFile('antigravity-cli/settings.json', { permissions: { deny: ['read_file(.env)'] } });
    const agy = installFakeAgy();
    await ask(createRun({ cwd: join(worktree, 'packages', 'app') }), ['Inspect target.ts']);
    const project = join(worktree, 'packages', 'app');
    expect(agy.starts()[0]?.settings).toMatchObject({
      permissions: {
        allow: [project, worktree, join(repository, '.git')].map((path) => `read_file(${path})`),
        deny: ['read_file(.env)', `read_file(${project}/.env)`, `read_file(${worktree}/.env)`, 'write_file(*)'],
      },
    });
  });

  it.each([
    'antigravity-cli/settings.json',
    'config/config.json',
    'config/projects/mine.json',
  ])('does not start while it cannot tell what %s forbids', async (path) => {
    writeUserFile('antigravity-cli/cache/default_project_id.txt', 'mine\n');
    writeUserFile(path, '{ "permissions": { "deny": ["read_file(/srv/keys)"] }, SECRET');
    const agy = installFakeAgy();
    const backend = createRun();
    const refusal = await backend.startSession().then(() => null, (error: Error) => error);
    expect(refusal?.message).toContain(join(home, '.gemini', path));
    expect(refusal?.message).not.toContain('SECRET');
    await backend.dispose();
    expect(agy.starts()).toEqual([]);
  });

  it('is told where the project is, once by each process', async () => {
    const agy = installFakeAgy();
    await ask(createRun(), ['Inspect target.ts', 'Go on']);
    await ask(createRun(), ['And now?'], true);
    const prompts = agy.received().flatMap(({ prompt }) => prompt ?? []);
    expect(prompts).toEqual([expect.stringMatching(/\n\nInspect target\.ts$/), 'Go on', expect.stringMatching(/\n\nAnd now\?$/)]);
    for (const index of [0, 2]) expect(prompts[index]).toContain(workspace);
  });

  it.each([
    { login: 'a login of its own', separate: true },
    { login: 'the default login', separate: false },
  ])('gives a run on $login the environment that login is used with, and the user\'s own settings', async ({ separate }) => {
    const ownSettings = {
      CLOUD_CODE_URL: 'https://other.example.test',
      AGY_LLM_GATEWAY_URL: 'https://gateway.example.test',
      AGY_ADC_AUTH: 'true',
      DBUS_SESSION_BUS_ADDRESS: 'unix:path=/nowhere',
    };
    const proxies = {
      HTTPS_PROXY: 'http://proxy.example.test:8080',
      AGY_LLM_GATEWAY_PROXY_URL: 'http://proxy.example.test:8081',
    };
    for (const [name, value] of Object.entries({ ...ownSettings, ...proxies })) vi.stubEnv(name, value);
    writeUserFile('antigravity-cli/settings.json', { permissions: { deny: ['read_file(/srv/keys)'] } });
    const loginHome = join(tempDir, 'login');
    const agy = installFakeAgy();
    await ask(createRun(separate ? { loginHome } : {}), ['Inspect target.ts']);

    const [start] = agy.starts();
    expect(start?.env).toMatchObject({ ...proxies, ...(separate ? { HOME: loginHome } : { ...ownSettings, HOME: home }) });
    if (separate) for (const name of Object.keys(ownSettings)) expect(start?.env).not.toHaveProperty(name);
    expect(start?.appData).toBe(join(separate ? loginHome : home, '.gemini', 'antigravity-cli'));
    expect(start?.settings).toMatchObject({ permissions: { deny: ['read_file(/srv/keys)', 'write_file(*)'] } });
  });

  it('tells a used-up quota as a usage limit, however agy says it', async () => {
    installFakeAgy();
    const run = (prompt: string): Promise<string> => runEphemeralExecutionRunTextPrompt({
      cwd: workspace,
      sessionId: 'session-1',
      backendId: 'agy',
      permissionMode: 'read-only',
      intent: 'audit',
      prompt,
    });
    await expect(run('REFUSE_QUOTA')).rejects.toThrow(/usage_limit/i);
    // Over ACP agy 1.6.3 gives the refusal as the turn's answer, with no error.
    await expect(run('ANSWER_QUOTA')).rejects.toThrow(/usage_limit/i);
    expect(await run('QUOTE_QUOTA')).toContain(QUOTA_NOTICE);
  });
});
