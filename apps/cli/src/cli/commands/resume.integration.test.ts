import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { SOCKET_RPC_EVENTS } from '@piggercode/protocol/socketRpc';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { configuration, reloadConfiguration } from '@/configuration';
import { clearDaemonStateForTests, writeCredentialsLegacy, writeDaemonState } from '@/persistence';
import { writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';

import { handleResumeCliCommand } from './resume';

const { mockIo, joinTmux } = vi.hoisted(() => ({
  mockIo: vi.fn(),
  joinTmux: vi.fn(async (_params: unknown) => 0),
}));

vi.mock('socket.io-client', () => ({ io: mockIo }));
// This terminal's own tmux client.
vi.mock('@/terminal/attachment/tmuxAttach', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/terminal/attachment/tmuxAttach')>(),
  runTmuxAttach: joinTmux,
}));

const SESSION = 'session-stopped';
const secret = new Uint8Array(32).fill(7);
const terminal = { mode: 'tmux' as const, requested: 'tmux' as const, tmux: { target: 'happy:reopened' } };

describe('piggercode resume of a stopped session', () => {
  let server: Server;
  let home = '';
  let machineId = '';
  let output: ReturnType<typeof captureConsoleText>;
  let metadata: Record<string, unknown> = {};
  /** The machines that were replaced, as the relay lists them. */
  let machines: Record<string, unknown>[] = [];
  /** What reached the machine through the relay, and what it answers. */
  let requests: { method: string; request: Record<string, unknown> }[] = [];
  let outcome: Record<string, unknown> = {};

  const resume = async () => await handleResumeCliCommand({
    args: ['resume', SESSION], rawArgv: ['piggercode', 'resume', SESSION], terminalRuntime: null,
  });
  const refusal = async (): Promise<string> => {
    await expect(resume()).rejects.toThrow('process.exit(1)');
    return output.text();
  };

  beforeEach(async () => {
    requests = [];
    machines = [];
    joinTmux.mockClear();
    server = createServer((req, res) => {
      const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');
      const reply = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      if (pathname === '/ping') return reply(200, { status: 'ok' });
      if (pathname === '/v2/account/settings') return reply(200, { version: 1, content: { t: 'plain', v: {} } });
      if (pathname === '/v1/machines') return reply(200, machines);
      if (pathname !== `/v2/sessions/${SESSION}`) return reply(404, {});
      return reply(200, {
        session: {
          id: SESSION, seq: 4, createdAt: 1, updatedAt: 2, active: false, activeAt: 1, archivedAt: null,
          metadata: encodeBase64(encrypt(secret, 'legacy', metadata)), metadataVersion: 1,
          agentState: null, agentStateVersion: 0, pendingCount: 0, pendingVersion: 0,
          dataEncryptionKey: null, encryptionMode: 'e2ee', share: null,
        },
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    const { port } = server.address() as AddressInfo;

    mockIo.mockImplementation(() => createApiSessionSocketStub({
      emit: (event, args) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return;
        const [call, acknowledge] = args as [{ method: string; params: string }, (value: unknown) => void];
        const request = decrypt(secret, 'legacy', decodeBase64(call.params, 'base64')) as Record<string, unknown>;
        requests.push({ method: call.method, request });
        const answer = async () => {
          if (request.type === 'resume-session') {
            return { type: 'success', sessionId: SESSION, spawnNonce: request.spawnNonce };
          }
          if (outcome.status === 'success') {
            await writeTerminalAttachmentInfo({ happyHomeDir: home, sessionId: SESSION, terminal });
          }
          return outcome;
        };
        void answer().then((result) => acknowledge({ ok: true, result: encodeBase64(encrypt(secret, 'legacy', result)) }));
      },
    }));

    home = await createTempDir('piggercode-resume-');
    vi.stubEnv('PIGGERCODE_HOME_DIR', home);
    vi.stubEnv('PIGGERCODE_SERVER_URL', `http://127.0.0.1:${port}`);
    vi.stubEnv('PIGGERCODE_WEBAPP_URL', 'http://127.0.0.1:3000');
    vi.stubEnv('PIGGERCODE_SESSION_AUTOSTART_DAEMON', '0');
    vi.stubEnv('PIGGERCODE_NONINTERACTIVE', undefined);
    reloadConfiguration();
    await writeCredentialsLegacy({ token: 'token-test', secret });
    ({ machineId } = await authAndSetupMachineIfNeeded());
    writeDaemonState({
      pid: process.pid, httpPort: port, startedAt: Date.now(), machineId,
      startedWithCliVersion: configuration.currentCliVersion, controlToken: 'test-token',
    });
    metadata = {
      flavor: 'claude', claudeSessionId: 'conversation-1', path: '/repo', nativeTerminal: true, machineId, host: 'studio',
    };
    outcome = { status: 'success', sessionId: SESSION };

    vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`process.exit(${code ?? 0})`); });
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    output = captureConsoleText();
  });

  afterEach(async () => {
    output.restore();
    vi.restoreAllMocks();
    joinTmux.mockImplementation(async () => 0);
    delete (process.stdin as { isTTY?: boolean }).isTTY;
    delete (process.stdout as { isTTY?: boolean }).isTTY;
    await clearDaemonStateForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await new Promise((resolve) => { server.close(resolve); });
    await removeTempDir(home);
  });

  it('has the service here open its terminal again, waits until it is up, and joins it', async () => {
    await resume();

    expect(requests.map(({ method }) => method)).toEqual([
      `${machineId}:spawn-happy-session`,
      `${machineId}:daemon.spawnSession.resolve`,
    ]);
    expect(requests[0]?.request).toMatchObject({
      type: 'resume-session',
      sessionId: SESSION,
      directory: '/repo',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      nativeTerminal: true,
      executionAuthorization: { provenance: 'user_request' },
    });
    expect(joinTmux.mock.calls.map(([joined]) => joined)).toEqual([{ sessionId: SESSION, terminal }]);
  });

  it('says why the session did not come up, and joins nothing', async () => {
    outcome = { status: 'error', errorCode: 'SPAWN_FAILED', errorMessage: 'Claude quit before its terminal was up' };

    expect(await refusal()).toContain('Claude quit before its terminal was up');
    expect(joinTmux).not.toHaveBeenCalled();
  });

  it.each([
    ['of another machine', () => { metadata.machineId = 'machine-elsewhere'; }, 'on another machine ("studio")'],
    ['that names no machine', () => { delete metadata.machineId; }, 'on another machine ("studio")'],
    ['without a conversation to go on with', () => { delete metadata.claudeSessionId; }, 'not vendor-resumable'],
    ['outside a terminal', () => {
      Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });
    }, 'this is none'],
  ])('asks nothing of the service for a session %s', async (_what, change, reason) => {
    change();

    expect(await refusal()).toContain(reason);
    expect(requests).toEqual([]);
    expect(joinTmux).not.toHaveBeenCalled();
  });

  it('reopens here what belongs to the machine this one replaced', async () => {
    metadata.machineId = 'machine-before';
    machines = [{ id: 'machine-before', replacedByMachineId: machineId }, { id: machineId }];

    await resume();

    expect(requests[0]?.method).toBe(`${machineId}:spawn-happy-session`);
    expect(joinTmux).toHaveBeenCalledTimes(1);
  });

  it('says that the service is not running when it is not', async () => {
    await clearDaemonStateForTests();

    expect(await refusal()).toContain('The PiggerCode service is not running');
    expect(requests).toEqual([]);
  });
});
