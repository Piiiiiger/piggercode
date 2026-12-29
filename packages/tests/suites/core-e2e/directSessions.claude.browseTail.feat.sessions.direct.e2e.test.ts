import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliDataKeyAuthForServer } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { createDataKeyRpcClient, unwrapDataKeyRpcResult } from '../../src/testkit/syntheticAgent/rpcClient';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const daemonStartupTimeoutMs = 90_000;

function jsonlLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

describe('core e2e: direct Claude sessions browse/link/tail', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
  });

  it('lists provider-backed Claude sessions, links one idempotently, and tails appended log lines', async () => {
    const testDir = run.testDir('direct-sessions-claude-browse-tail');
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const claudeConfigDir = resolve(join(testDir, '.claude'));
    const claudeSessionFile = resolve(join(claudeConfigDir, 'projects', 'proj-direct-core', 'sess-direct-core.jsonl'));

    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(join(claudeConfigDir, 'projects', 'proj-direct-core'), { recursive: true });
    await writeFile(
      claudeSessionFile,
      [
        jsonlLine({ type: 'user', uuid: 'core-u1', cwd: '/tmp/direct-core-project', message: { content: 'first direct core message' } }),
        jsonlLine({ type: 'assistant', uuid: 'core-a1', cwd: '/tmp/direct-core-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'first direct core reply' }] } }),
        jsonlLine({ type: 'user', uuid: 'core-u2', cwd: '/tmp/direct-core-project', message: { content: 'latest direct core message' } }),
        jsonlLine({ type: 'assistant', uuid: 'core-a2', cwd: '/tmp/direct-core-project', message: { model: 'claude-test', content: [{ type: 'text', text: 'latest direct core reply' }] } }),
      ].join(''),
      'utf8',
    );

    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        PIGGERCODE_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
      },
    });
    const auth = await createTestAuth(server.baseUrl);

    const machineKey = Uint8Array.from(randomBytes(32));
    const seeded = await seedCliDataKeyAuthForServer({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      token: auth.token,
      machineKey,
    });

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      startupTimeoutMs: daemonStartupTimeoutMs,
      env: {
        ...process.env,
        CI: '1',
        // This path is already covered by cliDist coverage; using the source entrypoint
        // keeps the direct-session flow stable under lane load.
        PIGGERCODE_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
        PIGGERCODE_HOME_DIR: daemonHomeDir,
        PIGGERCODE_SERVER_URL: server.baseUrl,
        PIGGERCODE_CLAUDE_CONFIG_DIR: claudeConfigDir,
        PIGGERCODE_DIRECT_SESSIONS_PAGE_MAX_ITEMS: '2',
      },
    });

    const ui = createUserScopedSocketCollector(server.baseUrl, auth.token);
    ui.connect();

    try {
      await waitFor(() => ui.isConnected(), { timeoutMs: 20_000, context: 'socket connected for direct sessions e2e' });

      const machineRpc = createDataKeyRpcClient(ui, machineKey);

      let candidatesResult: any = null;
      await waitFor(
        async () => {
          const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSIONS_CANDIDATES_LIST}`, {
            machineId: seeded.machineId,
            providerId: 'claude',
            source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
            limit: 20,
          });
          if (!res.ok) return false;
          candidatesResult = res.result;
          if ((candidatesResult as { ok?: unknown })?.ok === false) {
            throw new Error(`direct candidates rpc returned ${JSON.stringify(candidatesResult)}`);
          }
          return Array.isArray((candidatesResult as any)?.candidates) && (candidatesResult as any).candidates.length > 0;
        },
        { timeoutMs: 30_000, context: 'direct Claude candidates available' },
      );

      expect(candidatesResult).toEqual(expect.objectContaining({
        ok: true,
        candidates: expect.arrayContaining([
          expect.objectContaining({
            remoteSessionId: 'sess-direct-core',
          }),
        ]),
      }));

      const status = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_STATUS_GET}`, {
        machineId: seeded.machineId,
        sessionId: 'sess_placeholder',
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
      });
      const statusResult = unwrapDataKeyRpcResult(status, 'direct Claude session status');
      expect(statusResult).toEqual(expect.objectContaining({
        ok: true,
        machineOnline: true,
        runnerActive: false,
        canTakeOverDirect: true,
        canTakeOverPersist: false,
      }));

      const firstLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
      });
      const firstLinkResult = unwrapDataKeyRpcResult(firstLink, 'direct Claude first link');
      expect(firstLinkResult).toEqual(expect.objectContaining({
        ok: true,
        created: true,
      }));

      const secondLink = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_LINK_ENSURE}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
      });
      const secondLinkResult = unwrapDataKeyRpcResult(secondLink, 'direct Claude second link');
      expect((secondLinkResult as any)?.sessionId).toBe((firstLinkResult as any)?.sessionId);
      expect(secondLinkResult).toEqual(expect.objectContaining({
        ok: true,
        created: false,
      }));

      const page = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_PAGE}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
        direction: 'older',
      });
      const pageResult = unwrapDataKeyRpcResult(page, 'direct Claude transcript page');
      expect(pageResult).toEqual(expect.objectContaining({
        ok: true,
        hasMore: true,
        items: expect.arrayContaining([
          expect.objectContaining({
            raw: expect.objectContaining({
              role: 'user',
            }),
          }),
        ]),
      }));
      expect(((pageResult as any).items as any[]).some((item) => item?.raw?.content?.text === 'latest direct core message')).toBe(true);

      const tailStart = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER}`, {
        machineId: seeded.machineId,
        providerId: 'claude',
        remoteSessionId: 'sess-direct-core',
        source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
        cursor: 'tail',
      });
      const tailStartResult = unwrapDataKeyRpcResult(tailStart, 'direct Claude transcript tail start');
      expect(tailStartResult).toEqual(expect.objectContaining({
        ok: true,
        items: [],
      }));

      await appendFile(
        claudeSessionFile,
        jsonlLine({ type: 'user', uuid: 'core-u3', cwd: '/tmp/direct-core-project', message: { content: 'appended direct core message' } }),
        'utf8',
      );

      let tailResult: any = null;
      await waitFor(
        async () => {
          const res = await machineRpc.call(`${seeded.machineId}:${RPC_METHODS.DAEMON_DIRECT_SESSION_TRANSCRIPT_READ_AFTER}`, {
            machineId: seeded.machineId,
            providerId: 'claude',
            remoteSessionId: 'sess-direct-core',
            source: { kind: 'claudeConfig', configDir: claudeConfigDir, projectId: 'proj-direct-core' },
            cursor: (tailStartResult as any)?.nextCursor ?? 'tail',
          });
          if (!res.ok) return false;
          tailResult = unwrapDataKeyRpcResult(res, 'direct Claude transcript tail read_after');
          return Array.isArray((tailResult as any)?.items) && (tailResult as any).items.some((item: any) => item?.raw?.content?.text === 'appended direct core message');
        },
        { timeoutMs: 20_000, context: 'direct Claude tail catches appended line' },
      );

      expect(tailResult).toEqual(expect.objectContaining({
        ok: true,
        items: expect.arrayContaining([
          expect.objectContaining({
            raw: expect.objectContaining({
              role: 'user',
              content: expect.objectContaining({
                text: 'appended direct core message',
              }),
            }),
          }),
        ]),
      }));
    } finally {
      ui.close();
    }
  }, 240_000);
});
