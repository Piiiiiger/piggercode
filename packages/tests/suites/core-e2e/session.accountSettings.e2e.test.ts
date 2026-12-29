import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'core' });

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: settings of the account in a new session', () => {
  let relay: StartedServer | null = null;
  let claude: ClaudeDaemon;
  let testDir: string;

  beforeAll(async () => {
    testDir = run.testDir('session-account-settings');
    relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    claude = await startClaudeDaemon({ testDir, relayUrl: relay.baseUrl });
  }, 240_000);

  afterAll(async () => {
    await claude?.stop();
    await relay?.stop();
  }, 60_000);

  /** Starts a session in a folder of its own and returns the limit for subagents Claude was given. */
  async function startAndReadSubagentLimit(name: string, settingsVersion: number): Promise<string | undefined> {
    const directory = join(testDir, name);
    await mkdir(directory);
    await claude.startSession({ directory, accountSettingsVersionHint: settingsVersion });
    const { argv } = await waitForFakeClaudeInvocation(claude.claudeLog, (invocation) => (
      invocation.mode === 'local' && invocation.cwd === directory
    ));
    const settings = JSON.parse(argv[argv.indexOf('--settings') + 1] ?? '{}') as { env?: Record<string, string> };
    return settings.env?.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS;
  }

  it('follows a change made in the app from the very next session on', async () => {
    expect(await startAndReadSubagentLimit('before', 0)).toBeUndefined();

    const settingsVersion = await upsertEncryptedAccountSettingsV2({
      baseUrl: relay!.baseUrl,
      token: claude.token,
      secret: claude.secret,
      settings: { sessionSubagentLimit: 2 },
    });

    expect(await startAndReadSubagentLimit('after', settingsVersion)).toBe('2');
  }, 180_000);

  it('starts with the settings it has when the relay does not have the version the app names', async () => {
    await expect(startAndReadSubagentLimit('unknown-version', 1_000_000)).resolves.toBe('2');
  }, 180_000);
});
