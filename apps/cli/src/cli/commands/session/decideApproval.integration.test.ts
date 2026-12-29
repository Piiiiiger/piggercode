import { createServer, type Server } from 'node:http';

import type { ApprovalRequestV1 } from '@piggercode/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createCliApprovalsArtifactStore } from '@/approvals/cliApprovalsArtifactStore';
import { reloadConfiguration } from '@/configuration';
import type { Credentials } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleJsonOutput, captureConsoleText } from '@/testkit/logger/captureOutput';

import { handleSessionCommand } from './index';

const SESSION = 'sess_to_archive';
const credentials: Credentials = {
  token: 'token_test',
  encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
};
const deps = { readCredentialsFn: async () => credentials };

describe('piggercode session approve and reject (integration)', () => {
  const envScope = createEnvKeyScope([
    'PIGGERCODE_SERVER_URL', 'PIGGERCODE_WEBAPP_URL', 'PIGGERCODE_HOME_DIR', 'PIGGERCODE_ACTIONS_SETTINGS_V1',
  ]);
  let relay: Server;
  let homeDir = '';
  let archived: string[] = [];
  let previousExitCode: typeof process.exitCode;

  beforeEach(async () => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    archived = [];
    const artifacts = new Map<string, Record<string, unknown>>();
    relay = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const path = new URL(req.url ?? '/', 'http://relay').pathname;
      const reply = (status: number, value: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      const artifactId = path.startsWith('/v1/artifacts/') ? decodeURIComponent(path.slice('/v1/artifacts/'.length)) : null;
      if (req.method === 'POST' && path === '/v1/artifacts') {
        artifacts.set(body.id, { ...body, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return reply(200, artifacts.get(body.id));
      }
      const artifact = artifactId ? artifacts.get(artifactId) : undefined;
      if (artifact && req.method === 'GET') return reply(200, artifact);
      if (artifact && req.method === 'POST') {
        artifacts.set(artifactId!, {
          ...artifact, header: body.header, body: body.body,
          headerVersion: body.expectedHeaderVersion + 1, bodyVersion: body.expectedBodyVersion + 1,
        });
        return reply(200, { success: true });
      }
      if (req.method === 'POST' && path === `/v2/sessions/${SESSION}/archive`) {
        archived.push(SESSION);
        return reply(200, { success: true, archivedAt: 123 });
      }
      if (req.method === 'GET' && path === `/v2/sessions/${SESSION}`) {
        return reply(200, { session: {
          id: SESSION, seq: 1, createdAt: 1, updatedAt: 2, active: false, activeAt: 0, metadata: 'metadata_ciphertext',
          metadataVersion: 0, agentState: null, agentStateVersion: 0, pendingCount: 0, pendingVersion: 0,
          dataEncryptionKey: null, share: null, archivedAt: null,
        } });
      }
      return reply(404, {});
    });
    await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', () => resolve()));
    const address = relay.address();
    if (!address || typeof address === 'string') throw new Error('The relay has no port');
    homeDir = await createTempDir('piggercode-session-approve-');
    envScope.patch({
      PIGGERCODE_SERVER_URL: `http://127.0.0.1:${address.port}`,
      PIGGERCODE_WEBAPP_URL: 'http://127.0.0.1:3000',
      PIGGERCODE_HOME_DIR: homeDir,
      PIGGERCODE_ACTIONS_SETTINGS_V1: undefined,
    });
    reloadConfiguration();
  });

  afterEach(async () => {
    process.exitCode = previousExitCode;
    await new Promise<void>((resolve) => { relay.close(() => resolve()); relay.closeAllConnections(); });
    await removeTempDir(homeDir);
    envScope.restore();
    reloadConfiguration();
  });

  /** An agent asked to archive a session, and nobody has decided yet. */
  async function requestArchive(sessionId = SESSION) {
    const store = createCliApprovalsArtifactStore({ credentials });
    const request: ApprovalRequestV1 = {
      v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'mcp' }, requestedSurface: 'mcp',
      actionId: 'session.archive', actionArgs: { sessionId }, summary: 'Archive session',
    };
    const { artifactId } = await store.approvalsCreate({ request, serverId: null });
    return { id: artifactId, read: async () => await store.approvalsGet({ artifactId, serverId: null }) as ApprovalRequestV1 };
  }

  async function runJson(args: string[]) {
    const output = captureConsoleJsonOutput();
    try {
      await handleSessionCommand([...args, '--json'], deps);
      return output.json();
    } finally {
      output.restore();
    }
  }

  async function runText(args: string[]): Promise<string> {
    const output = captureConsoleText();
    try {
      await handleSessionCommand(args, deps);
      return output.text();
    } finally {
      output.restore();
    }
  }

  it('carries out the action a request asks for once it is approved', async () => {
    const request = await requestArchive();
    expect(await runJson(['approve', request.id])).toEqual({
      v: 1, ok: true, kind: 'session_approve', data: { approvalId: request.id, status: 'executed' },
    });
    expect(archived).toEqual([SESSION]);
    expect(await request.read()).toMatchObject({ status: 'executed', decision: { kind: 'approve' }, execution: { ok: true } });

    // Asked twice, it is done once.
    await runText(['approve', request.id]);
    expect(archived).toEqual([SESSION]);
  });

  it('records a rejection and leaves the action undone', async () => {
    const request = await requestArchive();
    await runText(['reject', request.id]);
    expect(await request.read()).toMatchObject({ status: 'rejected', decision: { kind: 'reject' } });
    expect(archived).toEqual([]);
    expect(await runJson(['approve', request.id])).toMatchObject({ ok: false, error: { code: 'approval_not_open' } });
  });

  it('says when the approved action itself failed', async () => {
    const request = await requestArchive('no-such-session');
    expect(await runJson(['approve', request.id])).toMatchObject({
      ok: true, data: { status: 'failed', error: { code: expect.any(String) } },
    });
    const again = await requestArchive('no-such-session');
    await expect(runText(['approve', again.id])).rejects.toThrow(/approved/i);
  });

  it('says that there is no such request', async () => {
    expect(await runJson(['approve', 'nothing-here'])).toMatchObject({
      ok: false, kind: 'session_approve', error: { code: 'approval_not_found' },
    });
    await expect(runText(['reject', 'nothing-here'])).rejects.toThrow(/nothing-here/);
    expect(process.exitCode).toBe(1);
  });

  it.each([
    { turnedOff: 'for the command line', setting: { disabledSurfaces: ['cli'] } },
    { turnedOff: 'altogether', setting: { enabled: false } },
  ])('decides nothing while deciding is turned off $turnedOff, and says where that is set', async ({ setting }) => {
    const request = await requestArchive();
    envScope.patch({
      PIGGERCODE_ACTIONS_SETTINGS_V1: JSON.stringify({ v: 1, actions: { 'approval.request.decide': setting } }),
    });
    expect(await runJson(['approve', request.id])).toMatchObject({ ok: false, error: { code: 'action_disabled' } });
    expect(process.exitCode).toBe(1);
    await expect(runText(['reject', request.id])).rejects.toThrow(/Settings/);
    expect(await request.read()).toMatchObject({ status: 'open' });
    expect(archived).toEqual([]);
  });
});
