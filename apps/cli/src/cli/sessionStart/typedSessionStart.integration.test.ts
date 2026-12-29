import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { dispatchCli } from '@/cli/dispatch';
import { configuration, reloadConfiguration } from '@/configuration';
import { clearDaemonStateForTests, writeCredentialsLegacy, writeDaemonState } from '@/persistence';
import { writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

const { mockIo, joinTmux, startService } = vi.hoisted(() => ({
  mockIo: vi.fn(),
  joinTmux: vi.fn(async (_params: unknown) => 0),
  startService: vi.fn(async () => ({ unref: () => {} })),
}));

vi.mock('socket.io-client', () => ({ io: mockIo }));
// This terminal's own tmux client, and the process of the service.
vi.mock('@/terminal/attachment/tmuxAttach', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/terminal/attachment/tmuxAttach')>(),
  runTmuxAttach: joinTmux,
}));
vi.mock('@/daemon/runtime/spawnDetachedDaemonStartSync', () => ({ spawnDetachedDaemonStartSync: startService }));

const STARTED_SESSION = 'session-started-by-the-service';
const RUNNING_SESSION = 'session-already-running';
const SESSION_ELSEWHERE = 'session-on-another-computer';
const terminal = (window: string) => ({ mode: 'tmux' as const, requested: 'tmux' as const, tmux: { target: `happy:${window}` } });

describe('an agent command typed in a terminal', () => {
  let server: Server;
  let home = '';
  let port = 0;
  let output: ReturnType<typeof captureConsoleText>;
  let accountSettings: Record<string, unknown> = {};
  /** What reached the service, which stands in for the daemon together with the relay behind one HTTP server. */
  let starts: Record<string, unknown>[] = [];
  let startOutcome: Record<string, unknown> = {};
  let sessionLookupStatus = 200;

  const run = async (...args: string[]) => await dispatchCli({ args, rawArgv: ['piggercode', ...args], terminalRuntime: null });
  const refusal = async (...args: string[]): Promise<string> => {
    await expect(run(...args)).rejects.toThrow('process.exit(1)');
    return output.text();
  };
  const serviceIsRunning = () => writeDaemonState({
    pid: process.pid,
    httpPort: port,
    startedAt: Date.now(),
    startedWithCliVersion: configuration.currentCliVersion,
    controlToken: 'test-token',
  });

  beforeEach(async () => {
    accountSettings = {};
    starts = [];
    startOutcome = { status: 'success', sessionId: STARTED_SESSION };
    sessionLookupStatus = 200;
    joinTmux.mockClear();
    startService.mockClear();
    bindApiSessionSocketMock(mockIo, createApiSessionSocketStub());

    server = createServer(async (req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      if (pathname === '/ping') return reply(200, { status: 'ok' });
      if (pathname === '/spawn-session') {
        const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        starts.push(request);
        return reply(200, { success: true, status: 'pending', sessionIdStatus: 'pending', spawnNonce: request.spawnNonce });
      }
      if (pathname === '/spawn-session/resolve') {
        if (startOutcome.status === 'success') {
          await writeTerminalAttachmentInfo({ happyHomeDir: home, sessionId: STARTED_SESSION, terminal: terminal('started') });
        }
        return reply(200, startOutcome);
      }
      if (pathname === '/v2/account/settings') return reply(200, { version: 1, content: { t: 'plain', v: accountSettings } });
      const sessionId = pathname.startsWith('/v2/sessions/') ? decodeURIComponent(pathname.slice('/v2/sessions/'.length)) : '';
      if (sessionId && sessionLookupStatus !== 200) return reply(sessionLookupStatus, {});
      if (sessionId === STARTED_SESSION || sessionId === RUNNING_SESSION || sessionId === SESSION_ELSEWHERE) {
        return reply(200, {
          session: {
            id: sessionId, seq: 1, createdAt: 1, updatedAt: 2, active: sessionId === RUNNING_SESSION, activeAt: 2,
            archivedAt: null, metadata: JSON.stringify({
              path: '/repo', flavor: 'claude', nativeTerminal: true,
              ...(sessionId === SESSION_ELSEWHERE ? { machineId: 'another-computer', permissionMode: 'yolo' } : {}),
            }),
            metadataVersion: 1, agentState: null, agentStateVersion: 0, pendingCount: 0, pendingVersion: 0,
            dataEncryptionKey: null, encryptionMode: 'plain', share: null,
          },
        });
      }
      return reply(404, { error: 'Not found' });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    port = (server.address() as AddressInfo).port;

    home = await createTempDir('piggercode-typed-start-');
    vi.stubEnv('PIGGERCODE_HOME_DIR', home);
    vi.stubEnv('PIGGERCODE_SERVER_URL', `http://127.0.0.1:${port}`);
    vi.stubEnv('PIGGERCODE_WEBAPP_URL', 'http://127.0.0.1:3000');
    vi.stubEnv('PIGGERCODE_SESSION_AUTOSTART_DAEMON', '');
    vi.stubEnv('PIGGERCODE_SESSION_REQUESTED_DIRECTORY', undefined);
    reloadConfiguration();
    await writeCredentialsLegacy({ token: 'token-test', secret: new Uint8Array(32).fill(1) });
    serviceIsRunning();

    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`process.exit(${code ?? 0})`); });
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    output = captureConsoleText();
  });

  afterEach(async () => {
    output.restore();
    vi.restoreAllMocks();
    joinTmux.mockImplementation(async () => 0);
    startService.mockImplementation(async () => ({ unref: () => {} }));
    delete (process.stdin as { isTTY?: boolean }).isTTY;
    delete (process.stdout as { isTTY?: boolean }).isTTY;
    await clearDaemonStateForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await new Promise((resolve) => { server.close(resolve); });
    await removeTempDir(home);
  });

  it.each([
    [['codex'], 'codex'],
    [['claude'], 'claude'],
    [['agy'], 'agy'],
    [[], 'claude'],
  ])('%j has the service open the agent\'s terminal and joins it here', async (args, agentId) => {
    await run(...args);

    expect(starts).toEqual([expect.objectContaining({
      directory: process.cwd(),
      backendTarget: { kind: 'builtInAgent', agentId },
      nativeTerminal: true,
    })]);
    expect(joinTmux.mock.calls.map(([joined]) => joined)).toEqual([{ sessionId: STARTED_SESSION, terminal: terminal('started') }]);
    // How to come back to it is said before the terminal takes over the window.
    expect(output.text()).toContain(`piggercode attach ${STARTED_SESSION}`);
  });

  it('starts it with everything that was typed', async () => {
    accountSettings = {
      profiles: [{
        id: 'router',
        name: 'Router',
        environmentVariables: [{ name: 'OPENAI_BASE_URL', value: 'https://router.example.test' }],
        defaultPermissionModeByTargetKey: { 'agent:codex': 'read-only' },
        compatibilityByTargetKey: { 'agent:codex': true },
        createdAt: 0,
        updatedAt: 0,
        version: '1.0.0',
      }],
      sessionDefaultPermissionModeByTargetKey: { 'agent:codex': 'yolo' },
    };

    await run('codex', '--model', 'gpt-5.5', '--resume', 'conversation-1', '-C', 'sub/folder', '--launch-profile', 'Router');
    await run('codex', '--launch-profile', 'router', '--permission-mode', 'safe-yolo');
    await run('codex');
    await run('claude', '--agent-mode', 'plan');

    expect(starts).toEqual([
      expect.objectContaining({
        modelId: 'gpt-5.5',
        resume: 'conversation-1',
        directory: join(process.cwd(), 'sub/folder'),
        profileId: 'router',
        environmentVariables: expect.objectContaining({ OPENAI_BASE_URL: 'https://router.example.test' }),
        permissionMode: 'read-only',
      }),
      expect.objectContaining({ profileId: 'router', permissionMode: 'safe-yolo' }),
      expect.objectContaining({ permissionMode: 'yolo' }),
      expect.objectContaining({ agentModeId: 'plan' }),
    ]);
  });

  it('takes nothing over from the session whose shell it was typed in, least of all another computer', async () => {
    vi.stubEnv('PIGGERCODE_SESSION_ID', SESSION_ELSEWHERE);

    await run('codex');

    expect(starts).toEqual([expect.not.objectContaining({ machineId: expect.anything() })]);
    expect(starts[0]?.permissionMode).not.toBe('yolo');
    expect(joinTmux).toHaveBeenCalledTimes(1);
  });

  it.each([
    [['codex', 'fix this'], 'fix this'],
    [['codex', 'exec', '--json'], 'exec --json'],
    [['claude', '--settings', 'mine.json'], '--settings mine.json'],
    [['claude', '--chrome'], '--chrome'],
    [['--js-runtime', 'bun'], '--js-runtime bun'],
    [['--refresh-settings'], '--refresh-settings'],
    [['--tmux'], '--tmux'],
    [['agy', '--mode=plan'], '--mode=plan'],
    [['claude', '--existing-session', RUNNING_SESSION], '--existing-session'],
    [['claude', '--happy-starting-mode', 'remote'], '--happy-starting-mode remote'],
    [['codex', '--agent-mode', 'plan'], 'Codex has no agent mode'],
    [['agy', '--launch-profile', 'router'], 'launch profile'],
    [['agy', '--auth', 'cs:work'], 'account'],
    [['claude', '--agent-mode', 'plan', '--yolo'], 'permission'],
    [['--resume'], 'piggercode resume'],
    [['uninstall', '--yes'], 'Unknown command "uninstall". See: piggercode --help'],
    [['claude', 'uninstall'], 'Set it inside claude'],
  ])('refuses %j by name and starts nothing', async (args, named) => {
    expect(await refusal(...args)).toContain(named);
    expect(starts).toEqual([]);
    expect(joinTmux).not.toHaveBeenCalled();
  });

  it.each(['stdin', 'stdout'] as const)('refuses to start without a terminal on %s, and names the command for scripts', async (stream) => {
    Object.defineProperty(process[stream], 'isTTY', { value: false, configurable: true });

    expect(await refusal('codex')).toContain('piggercode session create --backend codex');
    expect(starts).toEqual([]);
  });

  it('says why a session did not start, and joins nothing', async () => {
    startOutcome = { status: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Codex quit before its terminal was up' };

    expect(await refusal('codex')).toContain('Codex quit before its terminal was up');
    expect(joinTmux).not.toHaveBeenCalled();
  });

  it('points to the list of sessions only while the one that was asked for may still open', async () => {
    startOutcome = { status: 'error', errorCode: 'CHILD_EXITED_BEFORE_WEBHOOK', errorMessage: 'The session ended before it was up' };
    expect(await refusal('codex')).not.toContain('piggercode session list --active');

    startOutcome = { status: 'error', errorCode: 'SESSION_WEBHOOK_TIMEOUT', errorMessage: 'The session did not report in time' };
    expect(await refusal('codex')).toContain('piggercode session list --active');
  });

  it('ends as the terminal it joined ended', async () => {
    joinTmux.mockResolvedValue(1);

    await expect(run('codex')).rejects.toThrow('process.exit(1)');
    expect(starts).toHaveLength(1);
  });

  it.each([['codex'], ['claude'], ['agy']])('starts the service first when it is not running: %s', async (agent) => {
    await clearDaemonStateForTests();
    startService.mockImplementation(async () => {
      serviceIsRunning();
      return { unref: () => {} };
    });

    await run(agent);

    expect(startService).toHaveBeenCalledTimes(1);
    expect(joinTmux).toHaveBeenCalledTimes(1);
  });

  it('says that no service runs when it may not start one', async () => {
    vi.stubEnv('PIGGERCODE_SESSION_AUTOSTART_DAEMON', '0');
    await clearDaemonStateForTests();

    expect(await refusal('codex')).toContain('The PiggerCode service is not running');
    expect(startService).not.toHaveBeenCalled();
  });

  describe('--resume', () => {
    beforeEach(async () => {
      await writeTerminalAttachmentInfo({ happyHomeDir: home, sessionId: RUNNING_SESSION, terminal: terminal('running') });
    });

    it('of plain piggercode opens the PiggerCode session of that id', async () => {
      await run('--resume', RUNNING_SESSION);

      expect(starts).toEqual([]);
      expect(joinTmux.mock.calls.map(([joined]) => joined)).toEqual([
        expect.objectContaining({ sessionId: RUNNING_SESSION, terminal: terminal('running') }),
      ]);
    });

    it.each([
      ['--model', 'opus'],
      ['-C', 'sub/folder'],
    ])('of plain piggercode refuses other choices for a PiggerCode session, which has its own: %s', async (...choice) => {
      expect(await refusal('--resume', RUNNING_SESSION, ...choice)).toContain('--resume');
      expect(joinTmux).not.toHaveBeenCalled();
    });

    it('of plain piggercode reopens the agent\'s own conversation when no session has that id', async () => {
      await run('--resume', 'conversation-1');

      expect(starts).toEqual([expect.objectContaining({ resume: 'conversation-1' })]);
    });

    it('of plain piggercode starts nothing when the relay cannot tell whose id it is', async () => {
      sessionLookupStatus = 500;

      await refusal('--resume', RUNNING_SESSION);
      expect(starts).toEqual([]);
      expect(joinTmux).not.toHaveBeenCalled();
    });

    it('of a named agent is always a conversation of that agent', async () => {
      await run('claude', '--resume', RUNNING_SESSION);

      expect(starts).toEqual([expect.objectContaining({ resume: RUNNING_SESSION })]);
    });
  });
});
