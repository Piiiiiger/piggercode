import { mkdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY,
  PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY,
} from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import { PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR } from '@/daemon/spawn/spawnExplicitEnvKeysMarker';
import { waitForCondition } from '@/testkit/async/waitFor';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { withTempDir } from '@/testkit/fs/tempDir';

import { createExecutionRunBackend } from './createExecutionRunBackend';

type StartedProgram = Readonly<{ program: string; env: Record<string, string | undefined> }>;

/** What the daemon marks an account with, for a session and for a run alike. */
function accountEnv(serviceId: string, profileId: string, env: Record<string, string>): Record<string, string> {
  return {
    ...env,
    [PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]: JSON.stringify([{ kind: 'profile', serviceId, profileId }]),
    [PIGGERCODE_CONNECTED_SERVICE_MATERIALIZED_ENV_KEYS_ENV_KEY]: JSON.stringify(Object.keys(env)),
  };
}

/** Starts a run in a session that has `sessionEnv`, with stand-ins that write down how they were started and end. */
async function startRun(root: string, run: Readonly<{
  backendId: string;
  permissionMode: string;
  sessionEnv: Record<string, string>;
  connectedServicesEnv?: Record<string, string>;
}>): Promise<StartedProgram> {
  const project = join(root, 'project');
  const computerPrograms = join(root, 'bin');
  const started = join(root, 'started.json');
  for (const dir of [computerPrograms, project, join(project, 'scripts', 'shims'), join(project, 'node_modules', '.bin')]) {
    await mkdir(dir, { recursive: true });
    for (const fileName of ['claude', 'codex', 'codex-acp']) {
      await writeExecutableShim({
        dir,
        fileName,
        contents: [
          `#!${process.execPath}`,
          "if (process.argv.includes('--version')) { console.log('codex-cli 0.180.0'); process.exit(0); }",
          `const { renameSync, writeFileSync } = require('node:fs');`,
          `writeFileSync(${JSON.stringify(`${started}.new`)}, JSON.stringify({ program: __filename, env: process.env }));`,
          `renameSync(${JSON.stringify(`${started}.new`)}, ${JSON.stringify(started)});`,
        ].join('\n'),
      });
    }
  }
  vi.stubEnv('PATH', [computerPrograms, process.env.PATH].join(delimiter));
  vi.stubEnv('PIGGERCODE_CLAUDE_PATH', join(computerPrograms, 'claude'));
  for (const [key, value] of Object.entries(run.sessionEnv)) vi.stubEnv(key, value);

  const backend = createExecutionRunBackend({
    cwd: project,
    runId: 'run-1',
    backendId: run.backendId,
    permissionMode: run.permissionMode,
    connectedServicesEnv: run.connectedServicesEnv ?? null,
    start: { intent: 'delegate', retentionPolicy: 'resumable' },
  });
  // The stand-ins end without an answer, so the start fails with them, and so may closing the run.
  const turn = backend.startSession()
    .then(async ({ sessionId }) => await backend.sendPrompt(sessionId, 'Look around'))
    .catch(() => undefined);
  try {
    await waitForCondition(() => existsSync(started), { timeoutMs: 20_000, label: 'the program of the run' });
    return JSON.parse(await readFile(started, 'utf8')) as StartedProgram;
  } finally {
    await backend.dispose().catch(() => undefined);
    await turn;
  }
}

describe.skipIf(process.platform === 'win32')('the program a background run starts', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    { transport: 'appServer', permissionMode: 'read_only' },
    { transport: 'mcp', permissionMode: 'workspace_write' },
    { transport: 'acp', permissionMode: 'workspace_write' },
  ])('is the computer\'s own Codex, and gets nothing of the session\'s account ($transport)', async ({ transport, permissionMode }) => {
    await withTempDir('piggercode-run-codex-', async (root) => {
      const { program, env } = await startRun(root, {
        backendId: 'codex',
        permissionMode,
        sessionEnv: {
          PIGGERCODE_CODEX_EXECUTION_RUN_TRANSPORT: transport,
          CODEX_THREAD_ID: 'thread-of-the-session',
          ...accountEnv('openai-codex', 'session', { CODEX_HOME: join(root, 'session-account') }),
        },
      });

      expect(program).toBe(join(root, 'bin', transport === 'acp' ? 'codex-acp' : 'codex'));
      expect(env.PATH?.split(delimiter).filter((folder) => folder.startsWith(join(root, 'project')))).toEqual([]);
      for (const key of ['CODEX_HOME', 'CODEX_THREAD_ID', PIGGERCODE_CONNECTED_SERVICE_SELECTIONS_ENV_KEY]) {
        expect(env, key).not.toHaveProperty(key);
      }
    });
  });

  it('is a Claude that sends another account\'s key to its provider, not to the address the session was started with', async () => {
    await withTempDir('piggercode-run-claude-', async (root) => {
      const { program, env } = await startRun(root, {
        backendId: 'claude',
        permissionMode: 'read_only',
        sessionEnv: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:1/gateway-of-the-session',
          [PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR]: JSON.stringify(['ANTHROPIC_BASE_URL']),
          CLAUDE_CODE_ENTRYPOINT: 'entry-point-of-the-session',
          ...accountEnv('anthropic', 'session', { ANTHROPIC_API_KEY: 'key-of-the-session', CLAUDE_CONFIG_DIR: join(root, 'session-account') }),
        },
        connectedServicesEnv: accountEnv('anthropic', 'other', { ANTHROPIC_API_KEY: 'key-of-the-run' }),
      });

      expect(program).toBe(join(root, 'bin', 'claude'));
      expect(env.ANTHROPIC_API_KEY).toBe('key-of-the-run');
      for (const key of [
        'ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_ENTRYPOINT', PIGGERCODE_SPAWN_EXPLICIT_ENV_KEYS_JSON_ENV_VAR,
      ]) {
        expect(env, key).not.toHaveProperty(key);
      }
    });
  });
});
