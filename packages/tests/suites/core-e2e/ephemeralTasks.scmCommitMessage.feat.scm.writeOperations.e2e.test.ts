import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { EphemeralTaskRunResponseSchema } from '@piggercode/protocol';
import { SESSION_RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { startClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { callLegacyEncryptedSessionRpc } from '../../src/testkit/sessionRpc';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: a commit message written by the agent', () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
  }, 60_000);

  it('gives the app the message for the changed files of the session', async () => {
    const testDir = run.testDir('commit-message');
    const repository = join(testDir, 'workspace');
    await mkdir(repository);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repository, stdio: 'ignore' });
    await writeFile(join(repository, 'README.md'), '# commit message e2e\n');
    git('init');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    git('add', 'README.md');
    git('commit', '-m', 'initial commit');
    await writeFile(join(repository, 'README.md'), '# commit message e2e\n\npending line\n');

    const relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(relay.stop);
    const claude = await startClaudeDaemon({
      testDir,
      relayUrl: relay.baseUrl,
      env: { PIGGERCODE_E2E_FAKE_CLAUDE_SCENARIO: 'commit-message-json' },
    });
    cleanups.push(claude.stop);
    const ui = createUserScopedSocketCollector(relay.baseUrl, claude.token);
    cleanups.push(() => ui.close());
    ui.connect();
    await waitFor(() => ui.isConnected(), { timeoutMs: 20_000, context: 'the app is connected' });
    const sessionId = await claude.startSession({ directory: repository });

    await expect(callLegacyEncryptedSessionRpc({
      ui,
      sessionId,
      method: SESSION_RPC_METHODS.EPHEMERAL_TASK_RUN,
      req: {
        kind: 'scm.commit_message',
        sessionId,
        input: { backendId: 'claude', scope: { kind: 'paths', include: ['README.md'] } },
        permissionMode: 'read_only',
      },
      secret: claude.secret,
      schema: EphemeralTaskRunResponseSchema,
      timeoutMs: 40_000,
    })).resolves.toMatchObject({ ok: true, result: { message: 'feat: ephemeral commit message' } });
  }, 240_000);
});
