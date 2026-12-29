import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

import {
  ExecutionRunActionResponseSchema,
  ExecutionRunGetResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunStopResponseSchema,
  type ExecutionRunGetResponse,
} from '@piggercode/protocol';
import { SESSION_RPC_METHODS } from '@piggercode/protocol/rpc';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { hasCommand, skipWithout } from '@/testkit/machineNeeds';

import { storeApiKeyAccount } from '../../src/testkit/connectedAccounts';
import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { decryptLegacyBase64Normalized } from '../../src/testkit/decryptLegacyBase64Normalized';
import { FAKE_CODEX_REVIEW, writeFakeCodexAppServer } from '../../src/testkit/fakeCodexAppServer';
import { decryptLegacyBase64, encryptLegacyBase64 } from '../../src/testkit/messageCrypto';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchAllSidechainMessages } from '../../src/testkit/sessions';
import { callLegacyEncryptedSessionRpc } from '../../src/testkit/sessionRpc';
import { createUserScopedSocketCollector, type SocketCollector } from '../../src/testkit/socketClient';
import { waitFor } from '../../src/testkit/timing';
import { unwrapSerializedJsonValue } from '../../src/testkit/unwrapSerializedJsonValue';

const run = createRunDirs({ runLabel: 'core' });

/** A run of a background agent, asked for and read through the session that carries it. */
describe.skipIf(skipWithout({ tmux: hasCommand('tmux') }))('core e2e: background runs of a session', () => {
  let relay: StartedServer | null = null;
  let claude: ClaudeDaemon;
  let codex: Awaited<ReturnType<typeof writeFakeCodexAppServer>>;
  let ui: SocketCollector | null = null;
  let workspace: string;

  beforeAll(async () => {
    const testDir = run.testDir('execution-runs');
    workspace = join(testDir, 'workspace');
    await mkdir(workspace);
    relay = await startServerLight({ testDir, dbProvider: 'sqlite' });
    codex = await writeFakeCodexAppServer(testDir);
    claude = await startClaudeDaemon({
      testDir,
      relayUrl: relay.baseUrl,
      env: { PIGGERCODE_CODEX_APP_SERVER_BIN: codex.path },
    });
    ui = createUserScopedSocketCollector(relay.baseUrl, claude.token);
    ui.connect();
    await waitFor(() => ui!.isConnected(), { timeoutMs: 20_000, context: 'the app is connected' });
  }, 240_000);

  afterAll(async () => {
    ui?.close();
    await claude?.stop();
    await relay?.stop();
  }, 60_000);

  /** Claude's answers follow the scenario, a session has one. */
  const startSession = async (scenario?: string) => await claude.startSession({
    directory: workspace,
    ...(scenario ? { environmentVariables: { PIGGERCODE_E2E_FAKE_CLAUDE_SCENARIO: scenario } } : {}),
  });

  const ask = async <T>(sessionId: string, method: string, req: object, schema: Parameters<typeof callLegacyEncryptedSessionRpc<object, T>>[0]['schema']) =>
    await callLegacyEncryptedSessionRpc({ ui: ui!, sessionId, method, req, secret: claude.secret, schema, timeoutMs: 40_000 });

  const readRun = async (sessionId: string, runId: string) =>
    await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_GET, { runId, includeStructured: true }, ExecutionRunGetResponseSchema);

  async function startAndWait(sessionId: string, request: object): Promise<ExecutionRunGetResponse> {
    const { runId } = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      connectedServices: claude.connectedServices,
      permissionMode: 'read_only',
      retentionPolicy: 'ephemeral',
      runClass: 'bounded',
      ioMode: 'request_response',
      ...request,
    }, ExecutionRunStartResponseSchema);
    await waitFor(async () => (await readRun(sessionId, runId)).run.status !== 'running', {
      timeoutMs: 60_000,
      intervalMs: 250,
      context: 'the run ended',
    });
    return await readRun(sessionId, runId);
  }

  it.each([
    ['plan', 'plan-json', 'plan_output.v1'],
    ['delegate', 'delegate-json', 'delegate_output.v1'],
  ])('gives the result of a %s run in its own form', async (intent, scenario, kind) => {
    const sessionId = await startSession(scenario);

    const ended = await startAndWait(sessionId, { intent, instructions: `Run ${intent}.` });

    expect(ended.run.status).toBe('succeeded');
    expect(ended.structuredMeta?.kind).toBe(kind);
  }, 180_000);

  it('gives the findings of a review and keeps what was decided about them', async () => {
    const sessionId = await startSession('review-json');
    const instructions = 'Review this repository.';

    const ended = await startAndWait(sessionId, {
      intent: 'review',
      instructions,
      intentInput: { engineId: 'claude', engineIds: ['claude'], instructions, changeType: 'committed', base: { kind: 'none' } },
    });

    expect(ended.run.status).toBe('succeeded');
    expect(ended.structuredMeta?.kind).toBe('review_findings.v2');
    const { findings } = ended.structuredMeta?.payload as { findings: Array<{ id: string }> };
    expect(findings.length).toBeGreaterThan(0);

    const decision = { id: findings[0]!.id, status: 'accept', comment: 'Looks good' };
    await expect(ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_ACTION, {
      runId: ended.run.runId,
      actionId: 'review.triage',
      input: { findings: [decision] },
    }, ExecutionRunActionResponseSchema)).resolves.toMatchObject({ ok: true });

    expect((await readRun(sessionId, ended.run.runId)).structuredMeta).toMatchObject({
      kind: 'review_findings.v2',
      payload: { triage: { findings: [expect.objectContaining({ id: decision.id, status: 'accept' })] } },
    });
  }, 180_000);

  it('has Codex review with its own command, and keeps the text that it tells twice only once', async () => {
    const connectedServices = await storeApiKeyAccount({
      serverBaseUrl: relay!.baseUrl,
      token: claude.token,
      material: { type: 'legacy', secret: claude.secret },
      serviceId: 'openai',
    });
    const sessionId = await startSession();
    const instructions = 'Look at the counter.';

    const ended = await startAndWait(sessionId, {
      intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'codex' },
      connectedServices,
      instructions,
      intentInput: { engineId: 'codex', engineIds: ['codex'], instructions, changeType: 'committed', base: { kind: 'none' } },
    });

    expect(ended.run.status).toBe('succeeded');
    expect(ended.structuredMeta).toMatchObject({
      kind: 'review_findings.v2',
      payload: { findings: [expect.objectContaining({ title: FAKE_CODEX_REVIEW.findings[0]!.title })] },
    });
    const asked = await codex.requests();
    expect(asked.filter((request) => request.method === 'review/start').map((request) => request.params)).toEqual([
      expect.objectContaining({
        delivery: 'inline',
        target: { type: 'custom', instructions: expect.stringContaining(instructions) },
      }),
    ]);
    expect(asked.map((request) => request.method)).not.toContain('turn/start');
    const kept = await fetchAllSidechainMessages({
      baseUrl: relay!.baseUrl,
      token: claude.token,
      sessionId,
      sidechainId: ended.run.sidechainId,
    });
    expect(kept
      .map((message) => JSON.stringify(decryptLegacyBase64Normalized(message.content.c, claude.secret)))
      .filter((message) => message.includes(FAKE_CODEX_REVIEW.summary))).toHaveLength(1);
  }, 180_000);

  it('does not continue a stopped run with an agent that cannot take it up again', async () => {
    const sessionId = await startSession();
    const { runId } = await ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_START, {
      intent: 'delegate',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      connectedServices: claude.connectedServices,
      instructions: 'Start a long-lived resumable run.',
      permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
      ioMode: 'request_response',
    }, ExecutionRunStartResponseSchema);
    await expect(ask(sessionId, SESSION_RPC_METHODS.EXECUTION_RUN_STOP, { runId }, ExecutionRunStopResponseSchema))
      .resolves.toMatchObject({ ok: true });

    for (const resume of [undefined, true]) {
      const answer = await ui!.rpcCall<{ result: string }>(
        `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_SEND}`,
        encryptLegacyBase64({ runId, message: 'hello again', resume }, claude.secret),
      );
      expect(unwrapSerializedJsonValue(decryptLegacyBase64(answer.result, claude.secret)))
        .toMatchObject({ ok: false, errorCode: 'execution_run_not_allowed' });
    }

    expect((await readRun(sessionId, runId)).run).toMatchObject({
      status: 'cancelled',
      retentionPolicy: 'resumable',
      runClass: 'long_lived',
    });
  }, 180_000);
});
