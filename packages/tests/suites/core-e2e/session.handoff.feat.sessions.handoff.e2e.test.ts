import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { listDaemonSessions } from '../../src/testkit/daemon/controlServerClient';
import { resolveDaemonCliSnapshotDir } from '../../src/testkit/daemon/daemon';
import { readFakeClaudeLogEvents, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { runCliCommand } from '../../src/testkit/process/cliCommand';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

/** What a person sees in, or types into, the terminal of the only session on a computer. */
function tmux(computer: ClaudeDaemon, ...args: string[]): string {
  const { status, stdout, stderr } = spawnSync('tmux', args, {
    env: { ...process.env, TMUX: '', TMUX_TMPDIR: join(computer.homeDir, 'tmux') },
    encoding: 'utf8',
  });
  expect(status, stderr).toBe(0);
  return stdout;
}

const sessionsOf = async (computer: ClaudeDaemon) => (await listDaemonSessions(computer.daemon.state)).map((session) => session.happySessionId);

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: a session moves to another computer', () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
  }, 60_000);

  it.each([
    ['server_routed_stream', {}],
    ['direct_peer', {
      PIGGERCODE_MACHINE_TRANSFER_DIRECT_PEER_SERVER_ENABLED: '1',
      PIGGERCODE_MACHINE_TRANSFER_DIRECT_PEER_ADVERTISED_HOSTS: '127.0.0.1',
      PIGGERCODE_SESSION_HANDOFF_DIRECT_PEER_BIND_HOST: '127.0.0.1',
    }],
  ])('takes its conversation and its folder along, and brings the changes back (%s)', async (transportStrategy, env) => {
    const testDir = run.testDir(`session-handoff-${transportStrategy}`);
    const relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(relay.stop);
    const startComputer = async (name: string, account?: ClaudeDaemon) => {
      const computerDir = join(testDir, name);
      const userDir = join(computerDir, 'user');
      const project = join(userDir, 'project');
      await mkdir(userDir, { recursive: true });
      const computer = await startClaudeDaemon({ testDir: computerDir, relayUrl: relay.baseUrl, account, env: { ...env, HOME: userDir } });
      cleanups.push(computer.stop);
      return { ...computer, computerDir, project };
    };
    const first = await startComputer('first');
    const second = await startComputer('second', first);
    await mkdir(first.project);
    await writeFile(join(first.project, 'README.md'), 'written on the first computer\n');
    await writeFile(join(first.project, 'old.txt'), 'goes on the second computer\n');

    const sessionId = await first.startSession({ directory: first.project });
    const started = await waitForFakeClaudeInvocation(first.claudeLog, ({ argv }) => argv.includes('--session-id'));
    const conversationId = started.argv[started.argv.indexOf('--session-id') + 1]!;
    await waitFor(() => tmux(first, 'capture-pane', '-p', '-t', 'happy').includes('❯'), { timeoutMs: 30_000, context: 'the agent is on the screen' });
    tmux(first, 'send-keys', '-t', 'happy', 'said on the first computer', 'Enter');
    await waitFor(async () => (await readFakeClaudeLogEvents(first.claudeLog))
      .some((event) => event.type === 'local_stdin_turn_completed'), { timeoutMs: 30_000, context: 'the agent answered' });

    const move = async (from: typeof first, to: typeof first, strategy: 'transfer_snapshot' | 'sync_changes') => {
      const answer: unknown = JSON.parse(await runCliCommand({
        testDir: from.computerDir,
        cliHomeDir: from.homeDir,
        serverUrl: relay.baseUrl,
        webappUrl: relay.baseUrl,
        env: from.env,
        label: 'move-session',
        args: ['session', 'actions', 'execute', sessionId, 'session.handoff', '--json', '--input-json', JSON.stringify({
          targetMachineId: to.machineId,
          targetPath: to.project,
          workspaceTransfer: { enabled: true, strategy, conflictPolicy: 'replace_existing' },
        })],
        launchOptions: {
          snapshotDir: resolveDaemonCliSnapshotDir({ testDir: from.computerDir, env: from.env }),
          skipSourceFreshnessCheck: true,
        },
        timeoutMs: 120_000,
      }));
      expect(answer).toMatchObject({ ok: true, data: { result: { status: { status: 'completed', transportStrategy } } } });
      expect(await sessionsOf(to)).toEqual([sessionId]);
      expect(await sessionsOf(from)).toEqual([]);
      const resumed = await waitForFakeClaudeInvocation(to.claudeLog, ({ argv }) => argv.includes('--resume'));
      expect(resumed).toMatchObject({ cwd: to.project });
      expect(resumed.argv[resumed.argv.indexOf('--resume') + 1]).toBe(conversationId);
    };

    await move(first, second, 'transfer_snapshot');

    await expect(readFile(join(second.project, 'README.md'), 'utf8')).resolves.toBe('written on the first computer\n');
    await waitFor(() => tmux(second, 'capture-pane', '-p', '-t', 'happy').includes('❯'), { timeoutMs: 30_000, context: 'the agent is on the screen' });

    await writeFile(join(second.project, 'README.md'), 'changed on the second computer\n');
    await writeFile(join(second.project, 'new.txt'), 'made on the second computer\n');
    await rm(join(second.project, 'old.txt'));

    await move(second, first, 'sync_changes');

    await expect(readFile(join(first.project, 'README.md'), 'utf8')).resolves.toBe('changed on the second computer\n');
    await expect(readFile(join(first.project, 'new.txt'), 'utf8')).resolves.toBe('made on the second computer\n');
    await expect(readFile(join(first.project, 'old.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  }, 420_000);
});
