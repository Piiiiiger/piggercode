import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ExecutionRunActionResponseSchema,
  ExecutionRunEnsureOrStartResponseSchema,
  ExecutionRunEnsureResponseSchema,
  ExecutionRunStopResponseSchema,
  ExecutionRunTurnStreamCancelResponseSchema,
  ExecutionRunTurnStreamReadResponseSchema,
  ExecutionRunTurnStreamStartResponseSchema,
  type ExecutionRunTurnStreamEvent,
} from '@piggercode/protocol';
import { SESSION_RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllMessages } from '../../src/testkit/sessions';
import { callLegacyEncryptedSessionRpc } from '../../src/testkit/sessionRpc';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

/** The agent a person talks to while a session works: a background run that goes on from one question to the next. */
describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: voice agent of a session', () => {
  let relay: StartedServer | null = null;
  let claude: ClaudeDaemon;
  let ui: SocketCollector | null = null;
  let workspace: string;

  beforeAll(async () => {
    const testDir = run.testDir('voice-agent');
    workspace = join(testDir, 'workspace');
    await mkdir(workspace);
    relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    claude = await startClaudeDaemon({ testDir, relayUrl: relay.baseUrl });
    ui = createUserScopedSocketCollector(relay.baseUrl, claude.token);
    ui.connect();
    await waitFor(() => ui!.isConnected(), { timeoutMs: 20_000, context: 'the app is connected' });
  }, 240_000);

  afterAll(async () => {
    ui?.close();
    await claude?.stop();
    await relay?.stop();
  }, 60_000);

  const ask = async <T>(sessionId: string, method: string, req: object, schema: Parameters<typeof callLegacyEncryptedSessionRpc<object, T>>[0]['schema']) =>
    await callLegacyEncryptedSessionRpc({ ui: ui!, sessionId, method, req, secret: claude.secret, schema, timeoutMs: 45_000 });

  async function startVoiceAgent(sessionId: string): Promise<string> {
    const started = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE_OR_START, {
      runId: null,
      resume: true,
      start: {
        intent: 'voice_agent',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        connectedServices: claude.connectedServices,
        permissionMode: 'read_only',
        retentionPolicy: 'resumable',
        runClass: 'long_lived',
        ioMode: 'streaming',
        chatModelId: 'voice-chat-model',
        commitModelId: 'voice-commit-model',
        idleTtlSeconds: 300,
        initialContext: 'What the session is about.',
        verbosity: 'short',
      },
    }, ExecutionRunEnsureOrStartResponseSchema);
    if (!started.ok) throw new Error(started.error);
    expect(started.created).toBe(true);
    return started.runId;
  }

  /** Says something to the agent and reads the whole answer. */
  async function say(sessionId: string, runId: string, message: string, options: Readonly<{ resume?: boolean }> = {}) {
    const { streamId } = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START, { runId, message, ...options }, ExecutionRunTurnStreamStartResponseSchema);
    const events: ExecutionRunTurnStreamEvent[] = [];
    let cursor = 0;
    await waitFor(async () => {
      const read = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_READ, { runId, streamId, cursor, maxEvents: 64 }, ExecutionRunTurnStreamReadResponseSchema);
      cursor = read.nextCursor;
      events.push(...read.events);
      return read.done;
    }, { timeoutMs: 45_000, intervalMs: 50, context: `the answer to "${message}" is complete` });
    const done = events.find((event) => event.t === 'done');
    if (!done) throw new Error(`No answer to "${message}": ${JSON.stringify(events)}`);
    return done;
  }

  const stopRun = async (sessionId: string, runId: string) =>
    expect((await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, ExecutionRunStopResponseSchema)).ok).toBe(true);

  it('answers, sums up and goes on after a stop without writing into the session', async () => {
    const sessionId = await claude.startSession({ directory: workspace });
    const before = await fetchAllMessages(relay!.baseUrl, claude.token, sessionId);
    const runId = await startVoiceAgent(sessionId);

    expect((await say(sessionId, runId, 'first')).assistantText).toContain('FAKE_CLAUDE_OK_1');
    expect((await say(sessionId, runId, 'second')).assistantText).toContain('FAKE_CLAUDE_OK_2');

    const { streamId } = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_START, { runId, message: 'never mind' }, ExecutionRunTurnStreamStartResponseSchema);
    expect((await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STREAM_CANCEL, { runId, streamId }, ExecutionRunTurnStreamCancelResponseSchema)).ok).toBe(true);

    const summary = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, { runId, actionId: 'voice_agent.commit', input: { maxChars: 1200 } }, ExecutionRunActionResponseSchema);
    expect(summary).toMatchObject({ ok: true, result: { commitText: expect.stringContaining('FAKE_CLAUDE_OK_1') } });

    await stopRun(sessionId, runId);
    expect((await say(sessionId, runId, 'one more thing', { resume: true })).assistantText).toContain('FAKE_CLAUDE_OK_');
    await stopRun(sessionId, runId);
    expect((await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE, { runId, resume: true }, ExecutionRunEnsureResponseSchema)).ok).toBe(true);

    // The talk and its summary each have a model of their own.
    for (const model of ['voice-chat-model', 'voice-commit-model']) {
      await waitForFakeClaudeInvocation(claude.claudeLog, (start) => start.mode === 'sdk' && start.argv.includes(model));
    }
    expect(await fetchAllMessages(relay!.baseUrl, claude.token, sessionId)).toHaveLength(before.length);
  }, 300_000);

  it('gives what the agent wants done apart from what it says', async () => {
    const sessionId = await claude.startSession({
      directory: workspace,
      environmentVariables: { PIGGERCODE_E2E_FAKE_CLAUDE_SCENARIO: 'voice-actions-send-session-message' },
    });
    const runId = await startVoiceAgent(sessionId);

    const answer = await say(sessionId, runId, 'Send a quick hello to the session');

    expect(answer.assistantText.trim()).not.toBe('');
    expect(answer.assistantText).not.toMatch(/voice_actions|hello from fake voice action/);
    expect(answer.actions).toEqual([{ t: 'sendSessionMessage', args: { message: 'hello from fake voice action' } }]);
    await stopRun(sessionId, runId);
  }, 180_000);
});
