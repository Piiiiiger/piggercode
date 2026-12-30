import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { AGENT_IDS } from '@piggercode/agents';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initializeBackendRunSession } from '@/agent/runtime/initializeBackendRunSession';
import type { AgentState, Metadata, Session } from '@/api/types';
import { requireCatalogEntry } from '@/backends/catalog';
import { reloadConfiguration } from '@/configuration';
import { startDaemonControlServer } from '@/daemon/controlServer';
import { acquireSessionRunnerLock, readSessionRunnerLockStatus, withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock';
import { writeDaemonState } from '@/persistence';
import { SPAWN_SESSION_ERROR_CODES } from '@/rpc/handlers/registerSessionHandlers';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { runBackendSessionCliCommand } from './runBackendSessionCliCommand';

let home = '';
let output: ReturnType<typeof captureConsoleText>;

beforeEach(async () => {
  home = await createTempDir('piggercode-agent-command-');
  vi.stubEnv('PIGGERCODE_HOME_DIR', home);
  reloadConfiguration();
  vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`process.exit(${code ?? 0})`); });
  output = captureConsoleText();
});

afterEach(async () => {
  output.restore();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  reloadConfiguration();
  await removeTempDir(home);
});

describe('the runner of a session', () => {
  /** The runner as the service starts it for a session it reopens; `loadTerminal` is the first thing of the agent. */
  const runnerOf = (sessionId: string, loadTerminal: () => Promise<never>) => runBackendSessionCliCommand({
    context: {
      args: ['codex', '--started-by', 'daemon', '--native-terminal', '--existing-session', sessionId],
      rawArgv: [],
      terminalRuntime: null,
    },
    agentId: 'codex',
    loadTerminal,
  });

  it('stays out of a session that another runner has, and leaves it that one\'s', async () => {
    const lock = await acquireSessionRunnerLock({ sessionId: 'session-1' });
    if (!lock.ok) throw new Error('The session could not be taken for the test');
    const loadTerminal = vi.fn(async () => { throw new Error('a second runner started'); });
    try {
      await expect(runnerOf('session-1', loadTerminal)).rejects.toThrow('process.exit(1)');

      expect(loadTerminal).not.toHaveBeenCalled();
      expect(output.text()).toContain('already running');
      await expect(readSessionRunnerLockStatus({ sessionId: 'session-1' })).resolves.toMatchObject({
        ok: true, lock: { pid: process.pid, acquiredAtMs: lock.acquiredAtMs },
      });
    } finally {
      await lock.release();
    }
  });

  it.each([
    ['its words', new Error('The agent is not there'), 'The agent is not there'],
    // What a host that refuses on each of its addresses fails with.
    ['a code without words', Object.assign(new AggregateError([], ''), { code: 'ECONNREFUSED' }), 'ECONNREFUSED'],
  ])('tells the service why it does not come up: %s', async (_case, failure, errorMessage) => {
    const onSessionStartFailed = vi.fn();
    const service = await startDaemonControlServer({
      getChildren: () => [],
      machineId: 'machine-1',
      stopSession: async () => ({ status: 'not_found' }),
      spawnSession: async () => ({ type: 'error', errorCode: SPAWN_SESSION_ERROR_CODES.UNEXPECTED, errorMessage: 'unused' }),
      requestShutdown: () => {},
      onHappySessionWebhook: () => {},
      onSessionStartFailed,
      controlToken: 'control-token',
    });
    writeDaemonState({
      pid: process.pid, httpPort: service.port, startedAt: Date.now(), startedWithCliVersion: 'test', controlToken: 'control-token',
    });
    try {
      await expect(runnerOf('session-1', () => { throw failure; })).rejects.toThrow('process.exit(1)');

      expect(onSessionStartFailed.mock.calls).toEqual([[{ pid: process.pid, errorMessage }]]);
      expect(output.text()).toContain(errorMessage);
    } finally {
      await service.stop();
    }
  });

  it('has a new session before its client exists, and gives it back when it does not come up', async () => {
    const sessionId = 'session-just-created';
    const metadata = { path: '/workspace', host: 'test' } as Metadata;
    const state: AgentState = { controlledByUser: false };
    const created: Session = {
      id: sessionId, seq: 0, encryptionMode: 'plain', metadata, metadataVersion: 0, agentState: state, agentStateVersion: 0,
    };
    let taken: unknown;

    await expect(withSessionRunnerOwnership(async () => {
      try {
        await initializeBackendRunSession({
          api: {
            getOrCreateSession: async () => created,
            sessionSyncClient: () => { throw new Error('the relay is gone'); },
          },
          sessionTag: 'tag', metadata, state, logPrefix: '[Test]',
        });
      } finally {
        taken = await readSessionRunnerLockStatus({ sessionId });
        await expect(runnerOf(sessionId, async () => { throw new Error('a second runner started'); })).rejects.toThrow();
        expect(output.text()).toContain('already running');
      }
    })).rejects.toThrow('the relay is gone');

    expect(taken).toMatchObject({ ok: true, lock: { sessionId, pid: process.pid } });
    await expect(readSessionRunnerLockStatus({ sessionId })).resolves.toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('what an agent command says about itself', () => {
  const run = async (agentId: (typeof AGENT_IDS)[number], ...args: string[]) => {
    const handle = await requireCatalogEntry(agentId).getCliCommandHandler!();
    await handle({ args: [agentId, ...args], rawArgv: ['piggercode', agentId, ...args], terminalRuntime: null });
  };

  it.each(AGENT_IDS)('names the options that %s takes here, to someone who is not signed in', async (agentId) => {
    await run(agentId, '--help');

    expect(output.text()).toContain(`Options of piggercode ${agentId}`);
    for (const option of ['--model', '--permission-mode', '--resume', '--auth', '--cd']) {
      expect(output.text()).toContain(option);
    }
    expect(output.text()).not.toMatch(/launch-profile|profiles/u);
    expect(output.text()).toContain(`piggercode session create --backend ${agentId}`);
  });

  it.each([
    ['claude', 'PIGGERCODE_CLAUDE_PATH'],
    ['codex', 'PIGGERCODE_CODEX_PATH'],
    ['agy', 'PIGGERCODE_AGY_PATH'],
  ] as const)('has %s itself say its version', async (agentId, pathVariable) => {
    const asked = join(home, 'asked.txt');
    vi.stubEnv(pathVariable, await writeExecutableShim({
      dir: home, fileName: agentId, contents: `#!/bin/sh\nprintf '%s' "$*" > '${asked}'\n`,
    }));

    await run(agentId, '-v');

    await expect(readFile(asked, 'utf8')).resolves.toBe('--version');
  });
});
