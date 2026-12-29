import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  DaemonTerminalEnsureResponseSchema,
  DaemonTerminalInputResponseSchema,
  DaemonTerminalStreamReadResponseSchema,
  openEncryptedDataKeyEnvelopeV1,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { createTestAuth } from '../../src/testkit/auth';
import { seedCliDataKeyAuthForServer } from '../../src/testkit/cliAuth';
import { storeApiKeyAccount } from '../../src/testkit/connectedAccounts';
import { askDaemon as ask, listDaemonSessions } from '../../src/testkit/daemon/controlServerClient';
import {
  replaceTestDaemonWithoutStoppingSessions,
  resolveDaemonCliSnapshotDir,
  startTestDaemon,
  type DaemonState,
} from '../../src/testkit/daemon/daemon';
import { createSessionHome } from '../../src/testkit/daemon/sessionHome';
import { fakeClaudeFixturePath, readFakeClaudeLogEvents, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { runCliCommand } from '../../src/testkit/process/cliCommand';
import { isProcessAlive } from '../../src/testkit/process/processTree';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { decryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionsV2, fetchSessionV2 } from '../../src/testkit/sessions';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { createDataKeyRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';

const run = createRunDirs({ runLabel: 'core' });

describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: a session in the terminal', () => {
  const cleanups: Array<() => unknown> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) {
      await Promise.resolve(cleanup()).catch(() => {});
    }
  }, 60_000);

  it('keeps the app and the agent together through a new daemon, a new relay, /clear and a restart of its own program', async () => {
    const testDir = run.testDir('session-terminal');
    const workspace = join(testDir, 'workspace');
    await mkdir(workspace);

    let relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    cleanups.push(() => relay.stop());
    const relayUrl = relay.baseUrl;
    const { token } = await createTestAuth(relayUrl);
    const machineKey = Uint8Array.from(randomBytes(32));
    const connectedServices = await storeApiKeyAccount({
      serverBaseUrl: relayUrl,
      token,
      material: { type: 'dataKey', machineKey },
      serviceId: 'anthropic',
    });

    const home = await createSessionHome(testDir);
    cleanups.push(home.remove);
    const { machineId } = await seedCliDataKeyAuthForServer({ cliHome: home.dir, serverUrl: relayUrl, token, machineKey });
    const agentLog = join(testDir, 'fake-claude.jsonl');
    // The agent works as long as this file is there.
    const workingFile = join(testDir, 'agent-is-working');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PIGGERCODE_VARIANT: 'dev',
      PIGGERCODE_SERVER_URL: relayUrl,
      PIGGERCODE_WEBAPP_URL: relayUrl,
      PIGGERCODE_CLAUDE_PATH: fakeClaudeFixturePath(),
      PIGGERCODE_E2E_FAKE_CLAUDE_LOG: agentLog,
      PIGGERCODE_E2E_FAKE_CLAUDE_WORKING_FILE: workingFile,
    };
    const firstDaemon = await startTestDaemon({
      testDir,
      happyHomeDir: home.dir,
      env,
      cleanupDescendantsOnExit: false,
    });
    let daemon: DaemonState = firstDaemon.state;
    const askDaemon = async <T>(path: string, body?: object): Promise<T> => await ask<T>(daemon, path, body);
    const listSessions = async () => await listDaemonSessions(daemon);

    const app = createUserScopedSocketCollector(relayUrl, token);
    cleanups.push(() => app.close());
    app.connect();
    const machine = createDataKeyRpcClient(app, machineKey);
    const callTerminal = async <T>(method: string, request: object, schema: { parse: (answer: unknown) => T }): Promise<T> =>
      schema.parse(unwrapDataKeyRpcResult(await machine.call(`${machineId}:${method}`, request, 30_000), method));

    // What the app does: it opens the session's terminal and types, once the agent is on the screen or before.
    const typeInApp = async (sessionId: string, text: string, opts: Readonly<{ atOnce?: boolean }> = {}): Promise<void> => {
      let terminalId = '';
      await waitFor(async () => {
        const opened = await callTerminal(RPC_METHODS.DAEMON_TERMINAL_ENSURE, {
          cols: 120,
          rows: 40,
          launch: { kind: 'session_attach', sessionId, viewerId: 'e2e' },
        }, DaemonTerminalEnsureResponseSchema);
        if (!opened.ok) throw new Error(opened.error);
        terminalId = opened.terminalId;
        return true;
      }, { timeoutMs: 60_000, intervalMs: 500, context: 'the session\'s terminal opened' });

      let cursor = 0;
      let screen = '';
      const waitForOutput = async (expected: string): Promise<void> => {
        await waitFor(async () => {
          const read = await callTerminal(RPC_METHODS.DAEMON_TERMINAL_STREAM_READ, {
            terminalId,
            cursor,
            waitMs: 1_000,
          }, DaemonTerminalStreamReadResponseSchema);
          if (!read.ok) throw new Error(read.error);
          cursor = read.nextCursor;
          for (const event of read.events) if (event.t === 'data') screen += event.data;
          return screen.includes(expected);
        }, { timeoutMs: 60_000, context: `${JSON.stringify(expected)} on the screen` });
      };
      if (!opts.atOnce) await waitForOutput('❯');
      const typed = await callTerminal(RPC_METHODS.DAEMON_TERMINAL_INPUT, { terminalId, data: `${text}\r` }, DaemonTerminalInputResponseSchema);
      expect(typed).toMatchObject({ ok: true });
      await waitForOutput(text);
    };
    const promptInApp = async (sessionId: string, text: string, opts: Readonly<{ atOnce?: boolean }> = {}): Promise<void> => {
      await typeInApp(sessionId, text, opts);
      const timesReceived = async () => (await readFakeClaudeLogEvents(agentLog))
        .filter((event) => event.type === 'local_stdin_turn_completed' && event.userTextPreview === text).length;
      await waitFor(async () => await timesReceived() > 0, { timeoutMs: 30_000, context: `${text} reached the agent` });
      expect(await timesReceived()).toBe(1);
    };

    // What the relay, and with it every app, knows about the session.
    const waitForTurn = (sessionId: string, status: 'in_progress' | 'completed') => waitFor(async () => (
      (await fetchSessionV2(relayUrl, token, sessionId)).latestTurnStatus === status
    ), { timeoutMs: 30_000, context: `the relay calls the turn ${status}` });
    const readRecordedConversation = async (sessionId: string): Promise<unknown> => {
      const row = (await fetchSessionsV2(relayUrl, token)).sessions.find((session) => session.id === sessionId);
      const dataKey = row?.dataEncryptionKey && openEncryptedDataKeyEnvelopeV1({
        envelope: Uint8Array.from(Buffer.from(row.dataEncryptionKey, 'base64')),
        recipientSecretKeyOrSeed: machineKey,
      });
      if (!row || !dataKey) throw new Error('The relay has no session with a key of its own');
      const metadata = unwrapSerializedJsonValue(decryptDataKeyBase64(row.metadata, dataKey));
      return (metadata as { claudeSessionId?: string }).claudeSessionId;
    };
    const askForRestart = (sessionId: string, options: object = {}) => askDaemon<{ ok: boolean }>('/session-runners/restart', {
      sessionId,
      mode: 'force_current_cli',
      reason: 'daemon_restart_session_runners_command',
      ...options,
    });

    const { sessionId } = await askDaemon<{ sessionId: string }>('/spawn-session', {
      directory: workspace,
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      connectedServices,
      spawnNonce: randomUUID(),
    });
    const firstStart = await waitForFakeClaudeInvocation(agentLog, (invocation) => invocation.argv.includes('--session-id'));
    const conversationId = firstStart.argv[firstStart.argv.indexOf('--session-id') + 1];
    expect(firstStart.mode).toBe('local');
    const [started] = await listSessions();
    expect(started).toMatchObject({ happySessionId: sessionId, startedBy: 'daemon' });
    await promptInApp(sessionId, 'typed after the start');

    daemon = await replaceTestDaemonWithoutStoppingSessions({
      testDir,
      happyHomeDir: home.dir,
      env,
      originalDaemon: firstDaemon,
      whileNoneRuns: async () => {
        await writeFile(workingFile, '');
        await waitForTurn(sessionId, 'in_progress');
      },
    });
    await waitFor(async () => (await listSessions()).some((session) => session.happySessionId === sessionId && session.pid === started!.pid), {
      timeoutMs: 60_000,
      context: 'the new daemon knows the running session',
    });
    // The new daemon did not see the turn begin, and leaves the session alone all the same.
    await expect(askForRestart(sessionId)).resolves.toMatchObject({ ok: false, status: 'busy' });
    await rm(workingFile);
    await waitForTurn(sessionId, 'completed');
    // The new daemon attaches afresh, which takes a moment: what is typed meanwhile is not lost.
    await promptInApp(sessionId, 'typed after the new daemon', { atOnce: true });

    await relay.stop();
    const relayRestartedAt = Date.now();
    relay = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      preserveExistingDataDir: true,
      __portAllocator: async () => Number(new URL(relayUrl).port),
    });
    await waitFor(async () => {
      const session = await fetchSessionV2(relayUrl, token, sessionId);
      return session.active && session.activeAt > relayRestartedAt;
    }, { timeoutMs: 60_000, context: 'the session reported to the new relay' });
    await promptInApp(sessionId, 'typed after the new relay');

    expect(await readRecordedConversation(sessionId)).toBe(conversationId);
    await typeInApp(sessionId, '/clear');
    await waitFor(async () => (await readRecordedConversation(sessionId)) !== conversationId, {
      timeoutMs: 30_000,
      context: 'the relay knows the conversation the agent shows now',
    });
    const clearedConversationId = await readRecordedConversation(sessionId);
    expect(await readFakeClaudeLogEvents(agentLog)).toContainEqual(
      expect.objectContaining({ type: 'local_conversation_cleared', sessionId: clearedConversationId }),
    );

    await writeFile(workingFile, '');
    await waitForTurn(sessionId, 'in_progress');
    await expect(askForRestart(sessionId)).resolves.toMatchObject({ ok: false, status: 'busy' });
    await rm(workingFile);
    await waitFor(async () => (await askForRestart(sessionId, { dryRun: true })).ok, {
      timeoutMs: 30_000,
      context: 'the daemon would restart the idle session',
    });

    // Until here the agent itself was never started again.
    expect(isProcessAlive(firstStart.pid)).toBe(true);

    const restarted: unknown = JSON.parse(await runCliCommand({
      testDir,
      cliHomeDir: home.dir,
      serverUrl: relayUrl,
      webappUrl: relayUrl,
      env,
      label: 'restart-session',
      args: ['daemon', 'restart-session-runners', '--session-id', sessionId, '--force-current-cli', '--json'],
      launchOptions: { snapshotDir: resolveDaemonCliSnapshotDir({ testDir, env }), skipSourceFreshnessCheck: true },
    }));
    expect(restarted).toMatchObject({ ok: true, status: 'restarted', sessionId });
    const secondStart = await waitForFakeClaudeInvocation(agentLog, (invocation) => invocation.argv.includes('--resume'));
    expect(secondStart.argv[secondStart.argv.indexOf('--resume') + 1]).toBe(clearedConversationId);
    expect(isProcessAlive(firstStart.pid)).toBe(false);
    const [afterRestart] = await listSessions();
    expect(afterRestart).toMatchObject({ happySessionId: sessionId });
    expect(afterRestart!.pid).not.toBe(started!.pid);
    await promptInApp(sessionId, 'typed after the restart');

    await expect(askDaemon('/stop-session', { sessionId })).resolves.toMatchObject({ status: 'stopped' });
    await waitFor(() => !isProcessAlive(secondStart.pid) && !isProcessAlive(afterRestart!.pid), { timeoutMs: 30_000, context: 'the session\'s programs ended' });
    await waitFor(async () => (await fetchSessionV2(relayUrl, token, sessionId)).active === false, {
      timeoutMs: 30_000,
      context: 'the relay knows that the session ended',
    });
    expect(await listSessions()).toEqual([]);
  }, 420_000);
});
