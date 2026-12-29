import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import {
  MemorySearchResultV1Schema,
  MemorySettingsV1Schema,
  MemoryWindowV1Schema,
} from '@piggercode/protocol';
import { RPC_METHODS } from '@piggercode/protocol/rpc';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createUserScopedSocketCollector } from '../../src/testkit/socketClient';
import { startClaudeDaemon, type ClaudeDaemon } from '../../src/testkit/daemon/claudeDaemon';
import { storeClaudeSubscription } from '../../src/testkit/connectedAccounts';
import { createSession } from '../../src/testkit/sessions';
import {
  callEncryptedMachineRpc,
  MemoryEnsureUpToDateAckSchema,
  postEncryptedSessionMessage,
} from '../../src/testkit/memoryRpc';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: memory hints search + window roundtrip', () => {
  let server: StartedServer | null = null;
  let daemon: ClaudeDaemon | null = null;

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop().catch(() => {});
    daemon = null;
    server = null;
  });

  it('generates a summary shard and can search + fetch a decrypted window', async () => {
    const testDir = run.testDir('memory-hints-roundtrip');
    server = await startServerLight({ testDir });
    const claude = daemon = await startClaudeDaemon({
      testDir,
      relayUrl: server.baseUrl,
      env: { PIGGERCODE_E2E_FAKE_CLAUDE_SCENARIO: 'memory-hints-json' },
    });
    // A background run writes the summaries, and it takes a login of the account by itself.
    await storeClaudeSubscription({
      serverBaseUrl: server.baseUrl,
      token: claude.token,
      material: { type: 'legacy', secret: claude.secret },
      machineId: claude.machineId,
    });
    const { token, secret, machineId } = claude;

    const created = await createSession(server.baseUrl, token);
    const sessionId = created.sessionId;

    const sentinel = `OPENCLAW_MEMORY_SENTINEL_${randomUUID()}`;

    await postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token,
      sessionId,
      secret,
      payload: { role: 'user', content: { type: 'text', text: `We talked about ${sentinel} and Openclaw.` } },
    });
    await postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token,
      sessionId,
      secret,
      payload: { role: 'agent', content: { type: 'text', text: `Yep, ${sentinel} is important for memory search.` } },
    });
    await postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token,
      sessionId,
      secret,
      payload: { role: 'user', content: { type: 'text', text: `Please remember ${sentinel}.` } },
    });
    await postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token,
      sessionId,
      secret,
      payload: { role: 'agent', content: { type: 'text', text: `Noted: ${sentinel} should be searchable later.` } },
    });
    await postEncryptedSessionMessage({
      baseUrl: server.baseUrl,
      token,
      sessionId,
      secret,
      payload: { role: 'user', content: { type: 'text', text: `Ok great. ${sentinel}.` } },
    });

    const ui = createUserScopedSocketCollector(server.baseUrl, token);
    ui.connect();

    const settings = await callEncryptedMachineRpc({
      ui,
      machineId,
      method: RPC_METHODS.DAEMON_MEMORY_SETTINGS_SET,
      req: {
        v: 1,
        enabled: true,
        indexMode: 'hints',
        backfillPolicy: 'all_history',
        hints: { updateMode: 'continuous', idleDelayMs: 0, windowSizeMessages: 5 },
      },
      secret,
      schema: MemorySettingsV1Schema,
      timeoutMs: 60_000,
    });
    expect(settings.enabled).toBe(true);

    await callEncryptedMachineRpc({
      ui,
      machineId,
      method: RPC_METHODS.DAEMON_MEMORY_ENSURE_UP_TO_DATE,
      req: { sessionId },
      secret,
      schema: MemoryEnsureUpToDateAckSchema,
      timeoutMs: 90_000,
    });

    const searchRes = await callEncryptedMachineRpc({
      ui,
      machineId,
      method: RPC_METHODS.DAEMON_MEMORY_SEARCH,
      req: { v: 1, query: sentinel, scope: { type: 'global' }, mode: 'auto', maxResults: 5 },
      secret,
      schema: MemorySearchResultV1Schema,
      timeoutMs: 90_000,
    });

    expect(searchRes.ok).toBe(true);
    if (!searchRes.ok) return;
    const hit = searchRes.hits[0];
    expect(hit?.sessionId).toBe(sessionId);

    const windowRes = await callEncryptedMachineRpc({
      ui,
      machineId,
      method: RPC_METHODS.DAEMON_MEMORY_GET_WINDOW,
      req: { v: 1, sessionId, seqFrom: hit!.seqFrom, seqTo: hit!.seqTo },
      secret,
      schema: MemoryWindowV1Schema,
      timeoutMs: 90_000,
    });

    const combined = windowRes.snippets.map((s) => s.text).join('\n');
    expect(combined).toContain(sentinel);

    ui.disconnect();
  }, 240_000);
});
