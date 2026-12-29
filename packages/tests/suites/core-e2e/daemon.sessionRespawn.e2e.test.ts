import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { startClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { askDaemon, listDaemonSessions } from '../../src/testkit/daemon/controlServerClient';
import { waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { sleep, waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: a session whose program died', () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
  }, 60_000);

  it('goes on with its conversation when the daemon may open it again, and stays closed after a stop', async () => {
    const testDir = run.testDir('session-respawn');
    const directory = join(testDir, 'workspace');
    await mkdir(directory);
    const relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(relay.stop);
    const claude = await startClaudeDaemon({
      testDir,
      relayUrl: relay.baseUrl,
      env: {
        PIGGERCODE_DAEMON_SESSION_RESPAWN_ENABLED: '1',
        PIGGERCODE_DAEMON_SESSION_RESPAWN_BASE_DELAY_MS: '50',
        PIGGERCODE_DAEMON_SESSION_RESPAWN_JITTER_MS: '0',
        // How often the daemon looks whether its sessions still run.
        PIGGERCODE_DAEMON_HEARTBEAT_INTERVAL: '1000',
      },
    });
    cleanups.push(claude.stop);
    const daemon = claude.daemon.state;
    const sessionId = await claude.startSession({ directory });
    const firstStart = await waitForFakeClaudeInvocation(claude.claudeLog, ({ argv }) => argv.includes('--session-id'));
    const conversationId = firstStart.argv[firstStart.argv.indexOf('--session-id') + 1];
    const [first] = await listDaemonSessions(daemon);
    expect(first).toMatchObject({ happySessionId: sessionId });

    process.kill(first!.pid, 'SIGKILL');

    const secondStart = await waitForFakeClaudeInvocation(claude.claudeLog, ({ argv }) => argv.includes('--resume'));
    expect(secondStart.argv[secondStart.argv.indexOf('--resume') + 1]).toBe(conversationId);
    await waitFor(async () => {
      const [again] = await listDaemonSessions(daemon);
      return again?.happySessionId === sessionId && again.pid !== first!.pid;
    }, { timeoutMs: 30_000, context: 'the daemon knows the program that runs now' });

    await askDaemon(daemon, '/stop-session', { sessionId });

    await waitFor(async () => (await listDaemonSessions(daemon)).length === 0, { timeoutMs: 30_000, context: 'the session ended' });
    await sleep(1_000);
    expect(await listDaemonSessions(daemon)).toEqual([]);
  }, 240_000);
});
