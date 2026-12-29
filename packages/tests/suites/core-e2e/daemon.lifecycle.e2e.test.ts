import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForServer } from '../../src/testkit/cliAuth';
import { storeApiKeyAccount } from '../../src/testkit/connectedAccounts';
import { askDaemon as ask, listDaemonSessions } from '../../src/testkit/daemon/controlServerClient';
import {
  readDaemonState,
  resolveDaemonCliSnapshotDir,
  sanitizeDaemonEnvForSpawn,
  startTestDaemon,
  waitForDaemonState,
  type DaemonState,
} from '../../src/testkit/daemon/daemon';
import { createSessionHome, type SessionHome } from '../../src/testkit/daemon/sessionHome';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { runCliCommand } from '../../src/testkit/process/cliCommand';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { isProcessAlive } from '../../src/testkit/process/processTree';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { spawnLoggedProcess } from '../../src/testkit/process/spawnProcess';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

async function waitForExit(pid: number): Promise<void> {
  await waitFor(() => !isProcessAlive(pid), { timeoutMs: 30_000, context: `process ${pid} ended` });
}

describe('core e2e: the life of the daemon', () => {
  let relay: StartedServer;
  let token: string;
  const secret = Uint8Array.from(randomBytes(32));

  let testDir: string;
  let home: SessionHome;
  let serverId: string;
  let env: NodeJS.ProcessEnv;
  let daemon: DaemonState;
  let outsideProgram: ChildProcess | null = null;

  beforeAll(async () => {
    relay = await startServerLight({ testDir: run.testDir('relay'), dbProvider: 'sqlite' });
    token = (await createTestAuth(relay.baseUrl)).token;
  }, 180_000);

  afterAll(async () => {
    await relay.stop();
  }, 60_000);

  beforeEach(async () => {
    testDir = run.testDir(`daemon-${randomUUID()}`);
    home = await createSessionHome(testDir);
    ({ serverId } = await seedCliAuthForServer({ cliHome: home.dir, serverUrl: relay.baseUrl, token, secret }));
    env = {
      ...process.env,
      PIGGERCODE_VARIANT: 'dev',
      PIGGERCODE_SERVER_URL: relay.baseUrl,
      PIGGERCODE_WEBAPP_URL: relay.baseUrl,
      PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
      PIGGERCODE_E2E_FAKE_CLAUDE_LOG: join(testDir, 'fake-claude.jsonl'),
    };
    daemon = (await startTestDaemon({ testDir, happyHomeDir: home.dir, env })).state;
  }, 120_000);

  afterEach(async () => {
    await home.remove();
    outsideProgram?.kill('SIGKILL');
    outsideProgram = null;
  }, 60_000);

  const askDaemon = async <T>(path: string, body?: object): Promise<T> => await ask<T>(daemon, path, body);
  const listSessions = async () => await listDaemonSessions(daemon);

  /** A session somebody opened with the command, which reports itself to the daemon. */
  async function reportSessionFromOutside(): Promise<void> {
    outsideProgram = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    await askDaemon('/session-started', {
      sessionId: 'opened-in-a-terminal',
      metadata: {
        path: testDir,
        host: 'test-host',
        homeDir: home.dir,
        happyHomeDir: home.dir,
        happyLibDir: testDir,
        happyToolsDir: testDir,
        hostPid: outsideProgram.pid,
        startedBy: 'terminal',
        machineId: 'test-machine',
      },
    });
  }

  it('knows no session at first, and then one that was opened without it', async () => {
    expect(await listSessions()).toEqual([]);

    await reportSessionFromOutside();

    expect(await listSessions()).toEqual([
      expect.objectContaining({
        happySessionId: 'opened-in-a-terminal',
        pid: outsideProgram!.pid,
        startedBy: expect.not.stringMatching(/^daemon$/),
      }),
    ]);
  }, 60_000);

  it('ends when it is asked to, and leaves nothing that says it runs', async () => {
    await askDaemon('/stop');

    await waitForExit(daemon.pid);
    expect(await readDaemonState(home.dir)).toBeNull();
  }, 60_000);

  it('ends on SIGTERM, cleans up and says so in its log', async () => {
    process.kill(daemon.pid, 'SIGTERM');

    await waitForExit(daemon.pid);
    expect(await readDaemonState(home.dir)).toBeNull();
    const log = await readFile(daemon.daemonLogPath!, 'utf8');
    expect(log).toContain('Received SIGTERM');
    expect(log).toContain('cleanup');
  }, 60_000);

  it('keeps running when another one is started', async () => {
    const said = await runCliCommand({
      testDir,
      cliHomeDir: home.dir,
      serverUrl: relay.baseUrl,
      webappUrl: relay.baseUrl,
      env,
      label: 'second-daemon',
      args: ['daemon', 'start-sync'],
      launchOptions: { snapshotDir: resolveDaemonCliSnapshotDir({ testDir, env }), skipSourceFreshnessCheck: true },
    });

    expect(said).toMatch(/already running/i);
    expect((await readDaemonState(home.dir))?.pid).toBe(daemon.pid);
    expect(await listSessions()).toEqual([]);
  }, 120_000);

  it('starts again after it was killed and could not clean up', async () => {
    process.kill(daemon.pid, 'SIGKILL');
    await waitForExit(daemon.pid);
    expect((await readDaemonState(home.dir))?.pid).toBe(daemon.pid);

    const killedPid = daemon.pid;
    daemon = (await startTestDaemon({ testDir, happyHomeDir: home.dir, env })).state;

    expect(daemon.pid).not.toBe(killedPid);
    expect(await listSessions()).toEqual([]);
  }, 120_000);

  it('makes way for a daemon of another version', async () => {
    const statePath = join(home.dir, 'servers', serverId, 'daemon.state.json');
    await writeFile(statePath, JSON.stringify({ ...JSON.parse(await readFile(statePath, 'utf8')), startedWithCliVersion: '0.0.1' }));
    const program = await resolveCliTestLaunchSpec({ testDir, env }, { snapshotDir: resolveDaemonCliSnapshotDir({ testDir, env }), skipSourceFreshnessCheck: true });

    const replacement = spawnLoggedProcess({
      command: program.command,
      args: [...program.args, 'daemon', 'start-sync'],
      cwd: program.cwd ?? testDir,
      env: { ...sanitizeDaemonEnvForSpawn(env), ...program.env, CI: '1', PIGGERCODE_HOME_DIR: home.dir },
      stdoutPath: join(testDir, 'replacement.stdout.log'),
      stderrPath: join(testDir, 'replacement.stderr.log'),
    });
    try {
      const next = await waitForDaemonState(home.dir, { excludePid: daemon.pid, timeoutMs: 60_000 });
      expect(next.startedWithCliVersion).toBe(daemon.startedWithCliVersion);
      expect(isProcessAlive(daemon.pid)).toBe(false);
    } finally {
      await replacement.stop();
    }
  }, 120_000);

  it.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('starts and stops several sessions at the same time, and one for a request that came twice', async () => {
    await reportSessionFromOutside();
    const connectedServices = await storeApiKeyAccount({
      serverBaseUrl: relay.baseUrl,
      token,
      material: { type: 'legacy', secret },
      serviceId: 'anthropic',
    });
    const directory = join(testDir, 'workspace');
    await mkdir(directory);
    const start = async (spawnNonce: string) =>
      (await askDaemon<{ sessionId: string }>('/spawn-session', { directory, connectedServices, spawnNonce })).sessionId;

    const [first, second, third, thirdAgain] = await Promise.all(['nonce-1', 'nonce-2', 'nonce-3', 'nonce-3'].map(start));

    expect(thirdAgain).toBe(third);
    const started = [first, second, third];
    expect(new Set(started).size).toBe(3);
    const sessions = await listSessions();
    expect(sessions.map((session) => session.happySessionId).sort()).toEqual([...started, 'opened-in-a-terminal'].sort());
    const ours = sessions.filter((session) => session.startedBy === 'daemon');
    expect(ours).toHaveLength(3);

    await Promise.all(started.map(async (sessionId) => await askDaemon('/stop-session', { sessionId })));

    for (const { pid } of ours) await waitForExit(pid);
    expect((await listSessions()).map((session) => session.happySessionId)).toEqual(['opened-in-a-terminal']);
  }, 240_000);
});
